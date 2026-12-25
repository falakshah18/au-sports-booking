#!/usr/bin/env bash
# The deploy gate of .github/workflows/deploy.yml. Docs: docs/07-operations/ci-cd.md.
# Tests: test-deploy-gate.sh (a fake gh and sleep; needs jq).
#
#   deploy-gate.sh wait     The gate job. Waits until every push workflow on main has passed for
#                           the commit, then says whether to deploy it.
#                           - For each workflow, the newest push run on main whose commit is this
#                             one or an earlier commit in its history counts: backend, Frontend,
#                             backend-soak and deploy-tools have `paths` filters, so a commit
#                             outside their paths ships code they last tested on an earlier commit,
#                             and a failure there blocks it. Such an earlier run cannot vouch for
#                             the commit if GitHub skipped a push after it ([skip ci] and the
#                             like). Runs of a workflow whose file is not in the commit (deleted,
#                             or renamed) do not count.
#                           - E2E and security run on every push, so only their runs on the commit
#                             itself count. Security's secrets job scans only the commits of its
#                             own push, so an earlier push whose secrets scan did not pass, or that
#                             GitHub skipped, blocks until a full-history scan passes after it.
#                           - A workflow that is turned off counts with every run it has; if it did
#                             not run on the commit, the gate fails and names it.
#                           - Check runs count when they belong to the commit's own push runs or
#                             come from an app other than GitHub Actions; scheduled and manual runs
#                             on the commit (backend-nightly, the weekly security scan) do not.
#                           Only the head of main is ever deployed. If main has moved on, a failed
#                           run or check still fails the gate (exit 1); otherwise, including a run
#                           that a newer push cancelled (E2E, backend, Frontend, backend-soak and
#                           deploy-tools cancel the older commit's runs on main; security's push
#                           runs are never cancelled), it stands down quietly (deploy=false,
#                           exit 0), because the newer commit has its own run.
#     Environment: REPO, EVENT, REF, TESTED_SHA, SKIP_GATE ("true" only after
#     check-skip-gate.sh allowed it), GITHUB_OUTPUT; GATE_POLL_SECONDS (30) and
#     GATE_TIMEOUT_SECONDS (2400) for the tests. Outputs: deploy, and with deploy=true also sha
#     and (for a skipped gate) gate_skipped.
#
#   deploy-gate.sh current  The deploy job, first thing once it holds the deploy-production
#                           group: is SHA still the head of main? It may have waited there behind
#                           another deploy or for approval, or be a late "Re-run failed jobs". If
#                           main moved on, it deploys nothing and fails (current=false, exit 1):
#                           a green job in the production environment would make GitHub record a
#                           successful deployment of a commit that was never deployed. Nothing
#                           needs doing then: the newest commit's own run deploys main. It never
#                           deploys a commit other than the one its gate checked, so a reviewer's
#                           approval always covers the commit the run shows.
#     Environment: REPO, SHA, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY (optional). Output: current.
#
# Exit 1 means a check failed or could not vouch for the commit, the 40 minutes ran out, the run
# was started from another branch, or (current) main moved on and nothing was deployed.
set -euo pipefail

main_head() { gh api "repos/$REPO/commits/main" --jq .sha; }

# Prints the notice for a commit that is no longer the head of main.
superseded() {
  echo "::notice::$1 is no longer the head of main ($2). Not deploying it: the newer commit's own deploy run does."
}

mode="${1:-}"

if [ "$mode" = "current" ]; then
  head="$(main_head)"
  if [ "$head" = "$SHA" ]; then
    echo "current=true" >> "$GITHUB_OUTPUT"
    exit 0
  fi
  echo "current=false" >> "$GITHUB_OUTPUT"
  if [ -n "${GITHUB_STEP_SUMMARY-}" ]; then
    {
      echo "Nothing deployed: $SHA is no longer the head of main ($head)."
      echo
      echo "This job fails on purpose: a green job would make GitHub record a successful deployment of a commit that was not deployed."
      echo
      echo "Nothing needs doing here. The newest commit's own deploy run deploys main once its tests pass (its gate can wait up to 40 minutes, then the approval). Do not start a manual run while that run is still going: two deploy runs replace each other in deploy-production, and one of them shows cancelled. Start a manual run (Actions > deploy > Run workflow, branch main) only if the newest commit's deploy run ended cancelled. If its gate failed, fix what it names instead. Re-running this job deploys nothing."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  echo "::error::Nothing deployed: $SHA is no longer the head of main ($head). Nothing to do here: the newest commit's own deploy run deploys main after its tests pass. Start a manual run only if that run ends cancelled."
  exit 1
fi

if [ "$mode" != "wait" ]; then
  echo "usage: deploy-gate.sh wait|current" >&2
  exit 2
fi

sha="$TESTED_SHA"

if [ "$EVENT" = "workflow_dispatch" ] && [ "$REF" != "refs/heads/main" ]; then
  echo "::error::Run this workflow from main, not from $REF."
  exit 1
fi

head="$(main_head)"
if [ "$head" != "$sha" ]; then
  superseded "$sha" "$head"
  echo "deploy=false" >> "$GITHUB_OUTPUT"
  exit 0
fi

# Reached only after check-skip-gate.sh allowed the skip (a failed step ends the job).
if [ "${SKIP_GATE-}" = "true" ]; then
  echo "Not waiting for the tests of $sha: the gate was skipped (see the warning above)."
  {
    echo "sha=$sha"
    echo "gate_skipped=true"
    echo "deploy=true"
  } >> "$GITHUB_OUTPUT"
  exit 0
fi

# Workflows that run on every push to main: only their runs on the commit itself count. A missing
# one is not "nothing to check": it means the commit has not been tested, so the gate keeps
# waiting and then fails.
always_run='["E2E","security"]'
ok='["success","skipped","neutral"]'
# Once main has moved on, a cancelled run is not a failure: a newer push cancels older runs.
ok_superseded='["success","skipped","neutral","cancelled"]'
# The newest push runs on main that are searched: one page, so a poll costs the same 4 API calls
# however long main's history is (GITHUB_TOKEN allows 1,000 an hour per repository, for every
# job together). A workflow with no run on the commit or an earlier one in it is not checked,
# and the gate says so when it passes.
window=100
# GitHub starts no push workflow for a push with one of these in a commit message.
skip_re='\[(skip ci|ci skip|no ci|skip actions|actions skip)\]|(^|\n)skip-checks: ?true'
errors="$(mktemp)"
trap 'rm -f "$errors"' EXIT

# Read once: the workflows (their state and names) and the workflow files in the commit. A
# workflow whose file is not in the commit (deleted, or renamed, which makes it a new workflow)
# can never run on it or after it, so its earlier runs do not count. GitHub keeps listing such a
# workflow as active, so its state cannot tell.
workflows="$(gh api --paginate "repos/$REPO/actions/workflows?per_page=100" |
  jq -s '[.[].workflows[]? | {id: (.id | tostring), name, path, state}]')"
files="$(gh api "repos/$REPO/contents/.github/workflows?ref=$sha" \
  --jq '[.[] | select(.type == "file" and (.path | test("\\.ya?ml$"))) | .path]')"

# compare BASE HEAD: how BASE relates to HEAD (cmp_state: ahead or identical when BASE is HEAD or
# earlier in its history), the commits after BASE up to HEAD (cmp_commits) and those whose message
# made GitHub skip their push (cmp_skips). Asked once per pair, every page. A commit that no
# longer exists (404, after a force push) is "gone". Any other error fails the gate. gh reads
# /dev/null: it is called inside loops that read their own lists from stdin.
declare -A cmp_state=() cmp_commits=() cmp_skips=()
compare() {
  local key="$1...$2" pages
  [ -z "${cmp_state[$key]-}" ] || return 0
  if [ "$1" = "$2" ]; then
    cmp_state[$key]=identical cmp_commits[$key]='[]' cmp_skips[$key]='[]'
  elif pages="$(gh api --paginate "repos/$REPO/compare/$key?per_page=100" \
    --jq '{status, commits: [.commits[]? | {sha, message: (.commit.message // "")}]}' < /dev/null 2> "$errors")"; then
    cmp_state[$key]="$(jq -rs '.[0].status // "unknown"' <<< "$pages")"
    cmp_commits[$key]="$(jq -cs '[.[].commits[].sha]' <<< "$pages")"
    cmp_skips[$key]="$(jq -cs --arg re "$skip_re" '[.[].commits[] | select(.message | test($re; "i")) | .sha]' <<< "$pages")"
  elif grep -qF '(HTTP 404)' "$errors"; then
    cmp_state[$key]=gone cmp_commits[$key]='[]' cmp_skips[$key]='[]'
  else
    cat "$errors" >&2
    echo "::error::Could not compare $1 with $2, so $sha is not deployed."
    exit 1
  fi
}
# in_history SHA [HEAD]: is SHA the same as HEAD (default: the tested commit) or earlier in its
# history?
in_history() {
  local head="${2:-$sha}"
  compare "$1" "$head"
  case "${cmp_state[$1...$head]}" in ahead | identical) return 0 ;; *) return 1 ;; esac
}
# skipped BASE: the commits after BASE up to the tested commit whose push GitHub skipped: a skip
# instruction in the message, and no E2E or security run of their own (a push that ran was not
# skipped).
skipped() {
  jq -r --argjson ran "$ran" '.[] | select((. as $c | $ran | index($c)) == null)' <<< "${cmp_skips[$1...$sha]}"
}

# secrets_job RUN_ID ATTEMPT: sets job_result to the conclusion of that run's secrets job
# ("missing" if it has none). Asked once per run attempt.
declare -A secrets_jobs=()
secrets_job() {
  local key="$1/$2" answer
  if [ -z "${secrets_jobs[$key]-}" ]; then
    if ! answer="$(gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" \
      --jq '[.jobs[]? | select(.name == "secrets")] | if length == 0 then "missing" else (.[0].conclusion // .[0].status) end' < /dev/null)"; then
      echo "::error::Could not read the jobs of run $1, so $sha is not deployed."
      exit 1
    fi
    secrets_jobs[$key]="$answer"
  fi
  job_result="${secrets_jobs[$key]}"
}
# find_full_scan WORKFLOW_ID: sets full_scan to the commit of the newest weekly or manual security
# run (they scan the whole history) that is on the tested commit or earlier in its history and
# whose secrets job passed, or to "none". Looked up once, and only when an earlier push was not
# covered.
full_scan=""
find_full_scan() {
  local scheduled manual listing id attempt commit result
  [ -z "$full_scan" ] || return 0
  full_scan=none
  scheduled="$(gh api "repos/$REPO/actions/workflows/$1/runs?branch=main&event=schedule&per_page=20")"
  manual="$(gh api "repos/$REPO/actions/workflows/$1/runs?branch=main&event=workflow_dispatch&per_page=20")"
  listing="$(jq -rs '[.[].workflow_runs[]?
      | select(.status == "completed" and (.event == "schedule" or .event == "workflow_dispatch")
               and (.id | type) == "number" and (.head_sha | type) == "string")]
    | sort_by(.created_at, .id) | reverse | .[]
    | [(.id | tostring), (.run_attempt // 1 | tostring), .head_sha, (.conclusion // "none")] | @tsv' \
    <<< "$scheduled"$'\n'"$manual")"
  while IFS=$'\t' read -r id attempt commit result; do
    [ -n "$id" ] || continue
    in_history "$commit" || continue
    if [ "$result" != success ]; then
      secrets_job "$id" "$attempt"
      [ "$job_result" = success ] || continue
    fi
    full_scan="$commit"
    return 0
  done <<< "$listing"
}
# secrets_gaps: on a push, security's secrets job scans only that push's commits, so a secret it
# found on an earlier commit is not found again later. Sets secrets_problems to a line for each
# earlier push (back to the oldest security push run in the window) that no passed secrets scan
# covers: its run's secrets job did not pass (failed, or cancelled or stopped before it scanned),
# or GitHub skipped the push. A full-history scan that passed covers what is in its
# history. Sets secrets_waiting for earlier security runs still going.
secrets_gaps() {
  local earlier base="" commit key id attempt status result gaps="" line
  secrets_problems="" secrets_waiting=""
  earlier="$(jq -c --arg sha "$sha" '[.workflow_runs[]
      | select(.name == "security" and .event == "push" and .head_branch == "main" and .head_sha != $sha
               and (.id | type) == "number" and (.head_sha | type) == "string")]
    | sort_by(.created_at, .id)' <<< "$window_runs")"
  for commit in $(jq -r '.[].head_sha' <<< "$earlier"); do
    if in_history "$commit"; then base="$commit" && break; fi
  done
  [ -n "$base" ] || return 0
  key="$base...$sha"
  for commit in $(skipped "$base"); do
    gaps+="$commit"$'\t'"security: GitHub skipped the push of $commit ([skip ci] or the like), so no secrets scan covered it"$'\n'
  done
  while IFS=$'\t' read -r id attempt commit status result; do
    [ -n "$id" ] || continue
    if [ "$status" != completed ]; then
      secrets_waiting+="workflow security: $status on the earlier commit $commit (its secrets scan covers that push)"$'\n'
      continue
    fi
    [ "$result" != success ] || continue
    secrets_job "$id" "$attempt"
    [ "$job_result" != success ] || continue
    gaps+="$commit"$'\t'"security: the secrets scan of the earlier commit $commit ended $job_result, and later pushes scan only their own commits"$'\n'
  done <<< "$(jq -r --argjson range "${cmp_commits[$key]}" --arg base "$base" '.[]
    | select(.head_sha == $base or (.head_sha as $c | $range | index($c)) != null)
    | [(.id | tostring), (.run_attempt // 1 | tostring), .head_sha, .status, (.conclusion // "none")] | @tsv' <<< "$earlier")"
  [ -n "$gaps" ] || return 0
  find_full_scan "$(jq -r '.[0].workflow_id' <<< "$earlier")"
  while IFS=$'\t' read -r commit line; do
    [ -n "$commit" ] || continue
    if [ "$full_scan" != none ] && { [ "$full_scan" = "$sha" ] || in_history "$commit" "$full_scan"; }; then
      continue
    fi
    secrets_problems+="$line"$'\n'
  done <<< "$gaps"
}

# describe(kind; state): one line for a run or check; a run on an earlier commit says which.
# shellcheck disable=SC2016 # jq's own $variables and \( ), not the shell's
describe='def describe($kind; $state): "\($kind) \(.name): \($state)"
  + if .earlier == true then " on the earlier commit \(.head_sha) (this commit did not start \(.name), so that run counts)" else "" end;'
# problems OK: a line for each finished run or check whose result is not in OK, and a failed
# commit status.
problems() {
  jq -r --argjson ok "$1" "$describe"' .[]
    | select(.status == "completed" and ((.conclusion as $c | $ok | index($c)) == null))
    | describe("workflow"; .conclusion)' <<< "$runs"
  jq -r --argjson ok "$1" "$describe"' .[]
    | select(.status == "completed" and ((.conclusion as $c | $ok | index($c)) == null))
    | describe("check"; .conclusion)' <<< "$checks"
  case "$status_state" in failure | error) echo "commit status: $status_state" ;; esac
}
# One line from many: "a; b; c".
join() { awk 'NF { printf "%s%s", sep, $0; sep = "; " }' <<< "$1"; }

deadline=$((SECONDS + ${GATE_TIMEOUT_SECONDS:-2400}))
declare -A picked=()
while true; do
  # Not --paginate: that would read every push run main ever had.
  window_runs="$(gh api "repos/$REPO/actions/runs?branch=main&event=push&per_page=$window")"
  # Newest first. The API's filters are checked again; deploy.yml is this workflow. "here": the
  # run is on the commit, or its workflow file is in the commit.
  cands="$(jq -c --argjson own "$always_run" --argjson files "$files" --arg sha "$sha" '
    .workflow_runs // error("no workflow_runs in the answer")
    | map(select(.event == "push" and .head_branch == "main"
                 and .path != ".github/workflows/deploy.yml"
                 and (.id | type) == "number" and (.head_sha | type) == "string"))
    | sort_by(.created_at, .id) | reverse
    | map({key: (.workflow_id // .path // .name | tostring), id, head_sha, name,
           own: ((.name as $n | $own | index($n)) != null),
           here: (.head_sha == $sha or ((.path as $p | $files | index($p)) != null))})' <<< "$window_runs")"
  # Commits with an E2E or security push run of their own: GitHub did not skip their push.
  ran="$(jq -c '[.[] | select(.own) | .head_sha] | unique' <<< "$cands")"
  # The newest run of each workflow on the commit or, unless it must run on the commit itself or
  # its file is gone, on an earlier commit in its history. Runs on other commits (newer ones, or
  # ones a force push left behind) are skipped. A workflow's state never hides a run.
  picked=()
  while IFS=$'\t' read -r key id run_sha own here; do
    if [ -z "$key" ] || [ -n "${picked[$key]-}" ]; then continue; fi
    if [ "$run_sha" = "$sha" ] || { [ "$own" = any ] && [ "$here" = here ] && in_history "$run_sha"; }; then
      picked[$key]="$id"
    fi
  done <<< "$(jq -r '.[] | [.key, (.id | tostring), .head_sha, (if .own then "own" else "any" end),
                          (if .here then "here" else "gone" end)] | @tsv' <<< "$cands")"
  ids="$(jq -n '$ARGS.positional | map(tonumber)' --args "${picked[@]}")"
  runs="$(jq --argjson ids "$ids" --arg sha "$sha" '
    [.workflow_runs[] | select(.id as $i | ($ids | index($i)) != null)
     | {key: (.workflow_id // .path // .name | tostring), name, path, status,
        conclusion: (.conclusion // "none"), head_sha, check_suite_id, earlier: (.head_sha != $sha)}]
    | sort_by(.name)' <<< "$window_runs")"

  # Check runs of the commit's own push runs, and of other apps. Not filter=all: a re-run job
  # keeps its check suite, and its failed first attempt would come back.
  suites="$(jq '[.[] | select(.earlier | not) | .check_suite_id]' <<< "$runs")"
  checks="$(gh api --paginate "repos/$REPO/commits/$sha/check-runs?per_page=100" |
    jq -s --argjson suites "$suites" '
      [.[].check_runs[]
       | select(((.app.slug // "") != "github-actions")
                or ((((.check_suite.id // null) as $s | $suites | index($s))) != null))
       | {name, status, conclusion: (.conclusion // "none")}]')"
  status_state="$(gh api "repos/$REPO/commits/$sha/status" \
    --jq 'if .total_count == 0 then "none" else .state end')"

  # Read after the checks: a newer push moves main before it cancels this commit's runs, so a
  # cancellation seen above always comes with the new head here.
  head="$(main_head)"
  if [ "$head" != "$sha" ]; then
    failed="$(problems "$ok_superseded")"
    if [ -n "$failed" ]; then
      echo "::error::A check failed, so $sha is not deployed (main has moved on to $head as well): $(join "$failed")"
      exit 1
    fi
    superseded "$sha" "$head"
    echo "deploy=false" >> "$GITHUB_OUTPUT"
    exit 0
  fi

  # A workflow in the commit that is turned off and did not run on it cannot vouch for it.
  off="$(jq -r --argjson runs "$runs" --argjson workflows "$workflows" '
    (reduce $workflows[] as $w ({}; .[$w.id] = $w.state)) as $state
    | [.[] | select(.here)] | group_by(.key) | map(.[0]) | .[]
    | select(($state[.key] // "active") != "active")
    | .key as $k | select(any($runs[]; .key == $k and (.earlier | not)) | not)
    | "workflow \(.name): turned off (\($state[.key])), and it did not run on this commit"' <<< "$cands")"
  # An earlier run cannot vouch for code from a push GitHub skipped after it.
  untested=""
  while IFS=$'\t' read -r name commit; do
    [ -n "$name" ] || continue
    gap="$(skipped "$commit" | paste -sd ' ' -)"
    [ -z "$gap" ] || untested+="workflow $name: its newest run is on the earlier commit $commit, but GitHub skipped the push of $gap after it ([skip ci] or the like), so $name never checked that code"$'\n'
  done <<< "$(jq -r '.[] | select(.earlier) | [.name, .head_sha] | @tsv' <<< "$runs")"
  secrets_gaps

  failed="$(problems "$ok")"
  blocked="$(printf '%s\n%s\n%s\n' "$off" "$untested" "$secrets_problems" | sed '/^$/d')"
  if [ -n "$failed" ] || [ -n "$blocked" ]; then
    if [ -n "$failed" ]; then
      echo "::error::A check failed, so $sha is not deployed: $(join "$failed"$'\n'"$blocked")"
    else
      echo "::error::$sha is not deployed: $(join "$blocked")"
    fi
    if [ -n "$off" ]; then
      echo "A workflow that is turned off: turn it back on (Actions > the workflow > Enable workflow) and push again, or deploy with skip_gate."
    fi
    if [ -n "$untested" ]; then
      echo "A push GitHub skipped: push a commit that starts that workflow (one that changes its paths), or deploy with skip_gate. Do not use [skip ci] on main."
    fi
    if [ -n "$secrets_problems" ]; then
      echo "Secrets scan: re-run a cancelled security run (Re-run all jobs); for a failed scan or a skipped push, run security by hand (Actions > security > Run workflow, branch main), whose full-history scan covers every earlier commit. Then start a manual deploy run."
    fi
    exit 1
  fi
  waiting="$(
    jq -r "$describe"' .[] | select(.status != "completed") | describe("workflow"; .status)' <<< "$runs"
    jq -r "$describe"' .[] | select(.status != "completed") | describe("check"; .status)' <<< "$checks"
    jq -r --argjson need "$always_run" \
      '($need - [.[] | select(.earlier | not) | .name])[] | "workflow \(.): not started"' <<< "$runs"
    if [ "$status_state" = "pending" ]; then echo "commit status: pending"; fi
    printf '%s' "$secrets_waiting"
  )"
  if [ -z "$waiting" ]; then
    echo "Every workflow and check for $sha passed:"
    jq -r "$describe"' .[] | "  " + describe("workflow"; .conclusion)' <<< "$runs"
    unchecked="$(jq -r --argjson runs "$runs" --argjson workflows "$workflows" '
      [.[] | select(. != ".github/workflows/deploy.yml") | . as $p
       | select(any($runs[]; .path == $p) | not)
       | ([$workflows[] | select(.path == $p)][0]) as $w
       | ($w.name // ($p | sub(".*/"; "")))
         + (if ($w.state // "active") != "active" then " (turned off: \($w.state))" else "" end)]
      | join(", ")' <<< "$files")"
    if [ -n "$unchecked" ]; then
      echo "Not checked (no push run on $sha or an earlier commit among the newest $window push runs on main): $unchecked"
    fi
    gone="$(jq -r --argjson files "$files" --arg sha "$sha" '
      [.workflow_runs[] | select(.event == "push" and .head_sha != $sha and .path != ".github/workflows/deploy.yml"
                                 and ((.path as $p | $files | index($p)) == null))
       | "\(.name) (\(.path))"] | unique | join(", ")' <<< "$window_runs")"
    if [ -n "$gone" ]; then
      echo "Earlier runs not counted, because their workflow file is not in $sha (deleted, or renamed): $gone"
    fi
    {
      echo "sha=$sha"
      echo "deploy=true"
    } >> "$GITHUB_OUTPUT"
    exit 0
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::Gave up after $(( ${GATE_TIMEOUT_SECONDS:-2400} / 60 )) minutes. Still waiting for: $(join "$waiting")"
    exit 1
  fi
  echo "Waiting ($(( (deadline - SECONDS) / 60 )) min left) for: $(join "$waiting")"
  sleep "${GATE_POLL_SECONDS:-30}"
done
