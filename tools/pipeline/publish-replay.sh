#!/usr/bin/env bash
# Publish one run's replay (screen recording + agent narration + stages) as a static page on GitHub
# Pages and print its public URL. Uses the control room at QA_EVENTS_URL and the gh-pages branch of
# origin, which keeps every replay under replays/<run>/. Prints nothing and exits 0 if either is
# missing or the push fails: a replay is a nice-to-have, never a reason to fail a pipeline.
#   tools/pipeline/publish-replay.sh [run-id]
set -uo pipefail
cd "$(dirname "$0")/../.."
RUN=${1:-${RUN_ID:-}}
[[ -n $RUN && -n ${QA_EVENTS_URL:-} ]] || exit 0
git ls-remote --exit-code --heads origin gh-pages >/dev/null 2>&1 || exit 0
dist=apps/control-room/dist
[[ -f $dist/index.html ]] || docker cp "${CONTROL_CONTAINER:-qa-lab-control-1}:/app/dist" "$dist" >/dev/null 2>&1 \
  || (cd apps/control-room && npm ci --silent && npm run build) >/dev/null 2>&1 || exit 0
page=replays/${RUN//[^a-zA-Z0-9_-]/_}
site=$(mktemp -d)
trap 'rm -rf "$site"' EXIT
CONTROL_URL=$QA_EVENTS_URL node apps/control-room/export.mjs "$RUN" "$site/$page" >&2 || exit 0
: > "$site/.nojekyll"   # serve the files as they are

# Commit on top of gh-pages through a separate index, so this checkout stays as it is. Parallel runs
# push to the same branch: if another one got there first, start again from its commit.
git_dir=$(git rev-parse --absolute-git-dir)
commit() {
  local parent tree
  git fetch -q origin gh-pages && parent=$(git rev-parse FETCH_HEAD) || return
  (
    export GIT_DIR=$git_dir GIT_WORK_TREE=$site GIT_INDEX_FILE=$site/.index
    cd "$site" && git read-tree "$parent" && git -c core.autocrlf=false add -f -A -- .nojekyll "$page" && tree=$(git write-tree) || exit
    git -c user.name="qa-agent" -c user.email="qa-agent@users.noreply.github.com" \
      commit-tree "$tree" -p "$parent" -m "docs(replays): $RUN"
  )
}
pushed=0
for _ in 1 2 3 4 5; do
  sha=$(commit) && git push -q origin "$sha:refs/heads/gh-pages" >&2 && { pushed=1; break; }
  sleep $((RANDOM % 3 + 1))
done
((pushed)) || exit 0

repo=${GITHUB_REPOSITORY:-$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')}
# GitHub does not build Pages for a push made with a workflow's own token: ask for the build.
[[ -z ${GITHUB_ACTIONS:-} ]] || gh api -X POST "repos/$repo/pages/builds" >/dev/null || true
echo "https://$(tr '[:upper:]' '[:lower:]' <<< "${repo%%/*}").github.io/${repo#*/}/$page/"
