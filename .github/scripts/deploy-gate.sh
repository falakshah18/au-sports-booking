#!/usr/bin/env bash
# The deploy gate of .github/workflows/deploy.yml. Docs: docs/07-operations/ci-cd.md.
# Tests: test-deploy-gate.sh (a fake gh and sleep; needs jq).
#
#   deploy-gate.sh wait     The gate job. Waits until every push workflow on main has passed for
#                           the commit, then says whether to deploy it. For each workflow, the
#                           newest push run on main whose commit is this one or an earlier commit
#                           in its history counts: backend, Frontend, backend-soak and deploy-tools
#                           have `paths` filters, so a commit outside their paths ships code they
#                           last tested on an earlier commit, and a failure there blocks it. E2E
#                           and security run on every push, so only their runs on the commit
#                           itself count. Check runs count when they belong to the commit's own
#                           push runs or come from an app other than GitHub Actions; scheduled and
#                           manual runs on the commit (backend-nightly, the weekly security scan)
#                           do not. Only the head of main is ever deployed. If main has moved on,
#                           a real failure still fails the gate (exit 1); otherwise, including a
#                           run that a newer push cancelled (backend, Frontend, security and
#                           deploy-tools cancel the older commit's runs on main), it stands down
#                           quietly (deploy=false, exit 0), because the newer commit has its own run.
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
#                           successful deployment of a commit that was never deployed. It never
#                           deploys a commit other than the one its gate checked, so a reviewer's
#                           approval always covers the commit the run shows.
#     Environment: REPO, SHA, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY (optional). Output: current.
#
# Exit 1 means a check failed, the 40 minutes ran out, the run was started from another branch,
# or (current) main moved on and nothing was deployed.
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
      echo "This job fails on purpose, so that GitHub does not record a successful deployment of a commit that was not deployed. The newer commit's own deploy run deploys main. If that run shows cancelled or failed, or the newest commit on main is not live, start a manual run (Actions > deploy > Run workflow, branch main). Re-running this job deploys nothing."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  echo "::error::Nothing deployed: $SHA is no longer the head of main ($head). The newer commit's own deploy run deploys main; if that run shows cancelled or failed, or the newest commit is not live, start a manual run: Actions > deploy > Run workflow, branch main."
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
errors="$(mktemp)"
trap 'rm -f "$errors"' EXIT

# Read once. Runs of a workflow that was deleted or turned off never block; a workflow missing
# from the list still counts.
workflows="$(gh api --paginate "repos/$REPO/actions/workflows?per_page=100" |
  jq -s '[.[].workflows[]? | {id, name, path, state}]')"
inactive="$(jq '[.[] | select(.state != "active") | .id]' <<< "$workflows")"

# in_history SHA: is SHA the tested commit or an earlier commit in its history? Asked once per
# SHA, with the compare API (the tested commit is "ahead" of each of its ancestors). A commit
# that no longer exists (404, after a force push) is not. Any other error fails the gate. gh reads
# /dev/null: it is called inside a loop that reads its own list from stdin.
declare -A ancestry=()
in_history() {
  local base="$1" state
  if [ -z "${ancestry[$base]-}" ]; then
    if [ "$base" = "$sha" ]; then
      ancestry[$base]=yes
    elif state="$(gh api "repos/$REPO/compare/$base...$sha" --jq .status < /dev/null 2> "$errors")"; then
      case "$state" in
        ahead | identical) ancestry[$base]=yes ;;
        *) ancestry[$base]=no ;;
      esac
    elif grep -qF '(HTTP 404)' "$errors"; then
      ancestry[$base]=no
    else
      cat "$errors" >&2
      echo "::error::Could not compare $base with $sha, so $sha is not deployed."
      exit 1
    fi
  fi
  [ "${ancestry[$base]}" = yes ]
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
  # Newest first: workflow, run id, commit, and whether only a run on the commit itself counts.
  # The API's filters are checked again; deploy.yml is this workflow.
  candidates="$(jq -r --argjson inactive "$inactive" --argjson own "$always_run" '
    .workflow_runs // error("no workflow_runs in the answer")
    | map(select(.event == "push" and .head_branch == "main"
                 and .path != ".github/workflows/deploy.yml"
                 and (.id | type) == "number" and (.head_sha | type) == "string"
                 and (((.workflow_id // null) as $w | $inactive | index($w)) == null)))
    | sort_by(.created_at, .id) | reverse | .[]
    | [(.workflow_id // .path // .name | tostring), (.id | tostring), .head_sha,
       (if (.name as $n | $own | index($n)) == null then "any" else "own" end)]
    | @tsv' <<< "$window_runs")"
  # The newest run of each workflow on the commit or, unless it must run on the commit itself,
  # on an earlier commit in its history. Runs on other commits (newer ones, or ones a force push
  # left behind) are skipped.
  picked=()
  while IFS=$'\t' read -r key id run_sha own; do
    if [ -z "$key" ] || [ -n "${picked[$key]-}" ]; then continue; fi
    if [ "$run_sha" = "$sha" ] || { [ "$own" = any ] && in_history "$run_sha"; }; then
      picked[$key]="$id"
    fi
  done <<< "$candidates"
  ids="$(jq -n '$ARGS.positional | map(tonumber)' --args "${picked[@]}")"
  runs="$(jq --argjson ids "$ids" --arg sha "$sha" '
    [.workflow_runs[] | select(.id as $i | ($ids | index($i)) != null)
     | {name, status, conclusion: (.conclusion // "none"), head_sha, check_suite_id,
        earlier: (.head_sha != $sha)}]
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

  failed="$(problems "$ok")"
  if [ -n "$failed" ]; then
    echo "::error::A check failed, so $sha is not deployed: $(join "$failed")"
    exit 1
  fi
  waiting="$(
    jq -r "$describe"' .[] | select(.status != "completed") | describe("workflow"; .status)' <<< "$runs"
    jq -r "$describe"' .[] | select(.status != "completed") | describe("check"; .status)' <<< "$checks"
    jq -r --argjson need "$always_run" \
      '($need - [.[] | select(.earlier | not) | .name])[] | "workflow \(.): not started"' <<< "$runs"
    if [ "$status_state" = "pending" ]; then echo "commit status: pending"; fi
  )"
  if [ -z "$waiting" ]; then
    echo "Every workflow and check for $sha passed:"
    jq -r "$describe"' .[] | "  " + describe("workflow"; .conclusion)' <<< "$runs"
    unchecked="$(jq -r --args '
      [.[] | select(.state == "active" and ((.path // "") | startswith(".github/workflows/"))
                    and .path != ".github/workflows/deploy.yml")
       | select((.id | tostring) as $i | ($ARGS.positional | index($i)) == null) | .name]
      | join(", ")' "${!picked[@]}" <<< "$workflows")"
    if [ -n "$unchecked" ]; then
      echo "Not checked (no push run on $sha or an earlier commit among the newest $window push runs on main): $unchecked"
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
