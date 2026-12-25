#!/usr/bin/env bash
# The deploy gate of .github/workflows/deploy.yml. Docs: docs/07-operations/ci-cd.md.
# Tests: test-deploy-gate.sh (a fake gh and sleep; needs jq).
#
#   deploy-gate.sh wait     The gate job. Waits until every workflow run and check on the commit
#                           has passed, then says whether to deploy it. Only the head of main is
#                           ever deployed: whenever main has moved on, the gate stands down
#                           quietly (deploy=false, exit 0), because the newer commit has its own
#                           run. That includes a check that a newer push cancelled (backend,
#                           Frontend, security and deploy-tools cancel the older commit's runs on
#                           main), which is not a test failure.
#     Environment: REPO, EVENT, REF, TESTED_SHA, SKIP_GATE ("true" only after
#     check-skip-gate.sh allowed it), GITHUB_OUTPUT; GATE_POLL_SECONDS (30) and
#     GATE_TIMEOUT_SECONDS (2400) for the tests. Outputs: deploy, and with deploy=true also sha
#     and (for a skipped gate) gate_skipped.
#
#   deploy-gate.sh current  The deploy job, first thing once it holds the deploy-production
#                           group: is SHA still the head of main? It may have waited there behind
#                           another deploy, or be a late "Re-run failed jobs". If main moved on,
#                           it deploys nothing (current=false, exit 0): it never deploys a commit
#                           other than the one its gate checked, so a reviewer's approval always
#                           covers the commit the run shows.
#     Environment: REPO, SHA, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY (optional). Output: current.
#
# Exit 1 means a check failed, the 40 minutes ran out, or the run was started from another branch.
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
  superseded "$SHA" "$head"
  echo "If that run shows cancelled, or to deploy now: Actions > deploy > Run workflow, branch main."
  echo "current=false" >> "$GITHUB_OUTPUT"
  if [ -n "${GITHUB_STEP_SUMMARY-}" ]; then
    {
      echo "Nothing deployed: $SHA is no longer the head of main ($head)."
      echo
      echo "The newer commit's own deploy run deploys it. If that run shows cancelled, start a manual run (Actions > deploy > Run workflow, branch main)."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 0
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

# Workflows that run on every push to main. A missing one is not "nothing to check": it means
# the commit has not been tested, so the gate keeps waiting and then fails.
always_run='["E2E","security"]'
ok='["success","skipped","neutral"]'
deadline=$((SECONDS + ${GATE_TIMEOUT_SECONDS:-2400}))
while true; do
  runs="$(gh api --paginate "repos/$REPO/actions/runs?head_sha=$sha&event=push&per_page=100" |
    jq -s '[.[].workflow_runs[] | select(.path != ".github/workflows/deploy.yml")]
           | group_by(.name) | map(sort_by(.created_at) | last
           | {name, status, conclusion: (.conclusion // "none")})')"
  checks="$(gh api --paginate "repos/$REPO/commits/$sha/check-runs?per_page=100" |
    jq -s '[.[].check_runs[] | select(.name != "gate" and .name != "deploy")
           | {name, status, conclusion: (.conclusion // "none")}]')"
  status_state="$(gh api "repos/$REPO/commits/$sha/status" \
    --jq 'if .total_count == 0 then "none" else .state end')"

  # Read after the checks: a newer push moves main before it cancels this commit's runs, so a
  # cancellation seen above always comes with the new head here.
  head="$(main_head)"
  if [ "$head" != "$sha" ]; then
    superseded "$sha" "$head"
    echo "deploy=false" >> "$GITHUB_OUTPUT"
    exit 0
  fi

  missing="$(jq -r --argjson need "$always_run" '($need - map(.name))[]' <<< "$runs")"
  failed="$(
    {
      jq -r --argjson ok "$ok" '.[] | select(.status == "completed" and ((.conclusion as $c | $ok | index($c)) == null)) | "workflow \(.name): \(.conclusion)"' <<< "$runs"
      jq -r --argjson ok "$ok" '.[] | select(.status == "completed" and ((.conclusion as $c | $ok | index($c)) == null)) | "check \(.name): \(.conclusion)"' <<< "$checks"
    }
  )"
  pending="$(
    {
      jq -r '.[] | select(.status != "completed") | "workflow \(.name): \(.status)"' <<< "$runs"
      jq -r '.[] | select(.status != "completed") | "check \(.name): \(.status)"' <<< "$checks"
    }
  )"

  if [ -n "$failed" ] || [ "$status_state" = "failure" ] || [ "$status_state" = "error" ]; then
    echo "::error::A check failed, so $sha is not deployed:"
    echo "$failed"
    echo "commit status: $status_state"
    exit 1
  fi
  if [ -z "$pending" ] && [ -z "$missing" ] && [ "$status_state" != "pending" ]; then
    echo "Every workflow and check for $sha passed:"
    jq -r '.[] | "  \(.name): \(.conclusion)"' <<< "$runs"
    {
      echo "sha=$sha"
      echo "deploy=true"
    } >> "$GITHUB_OUTPUT"
    exit 0
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::Gave up after $(( ${GATE_TIMEOUT_SECONDS:-2400} / 60 )) minutes. Still waiting for: $pending $missing (commit status: $status_state)"
    exit 1
  fi
  echo "Waiting ($(( (deadline - SECONDS) / 60 )) min left). Pending: ${pending:-none}. Not started: ${missing:-none}."
  sleep "${GATE_POLL_SECONDS:-30}"
done
