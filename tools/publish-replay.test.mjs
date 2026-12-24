// publish-replay.sh against a stub control room and a local origin: replays accumulate on gh-pages,
// parallel runs do not lose each other's, and the checkout is left alone.  node --test tools/publish-replay.test.mjs
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "publish-replay-"));
const work = join(dir, "work");
const id = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
const git = (...args) => execFileSync("git", [...id, "-C", work, ...args], { encoding: "utf8" }).trim();
const pages = () => git("ls-tree", "-r", "--name-only", execFileSync("git", ["-C", join(dir, "origin.git"), "rev-parse", "gh-pages"], { encoding: "utf8" }).trim());
let server, url;

const publish = (run, env = {}) => new Promise((resolve, reject) => {
  const { GITHUB_ACTIONS, ...rest } = process.env; // no call to the GitHub API from the test
  execFile("bash", ["tools/pipeline/publish-replay.sh", run], { cwd: work, encoding: "utf8", env: { ...rest, GITHUB_REPOSITORY: "Acme/lab", QA_EVENTS_URL: url, ...env } },
    (e, out) => (e ? reject(e) : resolve(out.trim())));
});

before(async () => {
  execFileSync("git", ["init", "-q", "--bare", join(dir, "origin.git")]);
  for (const p of ["tools/pipeline/publish-replay.sh", "apps/control-room/export.mjs", "apps/control-room/src/shared"]) cpSync(join(ROOT, p), join(work, p), { recursive: true });
  mkdirSync(join(work, "apps/control-room/dist/assets"), { recursive: true });
  writeFileSync(join(work, "apps/control-room/dist/index.html"), "<head></head>");
  writeFileSync(join(work, "apps/control-room/dist/assets/app.js"), "");
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(dir, "origin.git"));
  git("add", "tools");
  git("commit", "-q", "-m", "init");
  server = createServer((req, res) => {
    const run = req.url.match(/^\/api\/runs\/([^/?]+)/)?.[1];
    if (/\/files\//.test(req.url)) return res.end(`video of ${run}`);
    res.end(JSON.stringify(/\/events$/.test(req.url) || !run ? [] : { id: run, info: {}, summary: { files: { "screen.mp4": { url: `/api/runs/${run}/files/screen.mp4` } } } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

test("without a gh-pages branch it does nothing", async () => {
  assert.equal(await publish("ci_0"), "");
});

test("replays accumulate, also from parallel runs", async () => {
  git("push", "-q", "origin", `${git("commit-tree", git("write-tree"), "-m", "pages")}:refs/heads/gh-pages`);
  assert.equal(await publish("ci/1"), "https://acme.github.io/lab/replays/ci_1/");
  await Promise.all(["ci_2", "ci_3"].map((r) => publish(r)));
  const files = pages().split("\n");
  for (const run of ["ci_1", "ci_2", "ci_3"]) for (const f of ["index.html", "events.json", "files/screen.mp4", "assets/app.js"]) assert.ok(files.includes(`replays/${run}/${f}`), `${run}/${f}`);
  assert.ok(files.includes("tools/pipeline/publish-replay.sh"), "what was on the branch stays");
  assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
  assert.equal(git("branch", "--show-current"), "main");
});

test("no URL when the control room does not have the run", async () => {
  assert.equal(await publish("ci_4", { QA_EVENTS_URL: "http://127.0.0.1:1" }), "");
});
