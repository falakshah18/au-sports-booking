#!/usr/bin/env bash
# shellcheck disable=SC2016 # the ${{ }} in the patterns is GitHub's expression syntax, not the shell's
# Structure checks for .github/workflows/deploy.yml that the script tests cannot see: where the
# concurrency groups are, and that no step of the deploy job runs once it found its commit is no
# longer the head of main. Also security.yml's concurrency, which the gate depends on. Run by the
# actionlint job in security.yml; locally: bash .github/scripts/test-deploy-workflow.sh
# [path/to/deploy.yml] (security.yml is read from the same directory).
set -euo pipefail

workflow="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../workflows" && pwd)/deploy.yml}"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

text="$(tr -d '\r' < "$workflow")"
# The lines of one job (two-space key) up to the next job.
job() { awk -v job="  $1:" '$0 == job { on = 1; next } on && /^  [A-Za-z_-]+:$/ { exit } on' <<< "$text"; }
gate="$(job gate)"
deploy="$(job deploy)"
[ -n "$gate" ] || fail "no gate job"
[ -n "$deploy" ] || fail "no deploy job"

# A workflow-level group would put every run, a refused skip or a run for an old commit included,
# in deploy-production from the moment it is queued, where it cancels the waiting deploy (CI-10),
# and a skip run would wait behind another run's 40-minute gate (CI-9).
if grep -q '^concurrency:' <<< "$text"; then
  fail "workflow-level concurrency: every run, refused or stale, would join the deploy group"
fi
grep -qxF '      group: deploy-gate-${{ github.run_id }}' <<< "$gate" ||
  fail "the gate job has no group of its own per run"
grep -qxF "      group: \${{ needs.gate.outputs.deploy == 'true' && 'deploy-production' || format('deploy-not-run-{0}', github.run_id) }}" <<< "$deploy" ||
  fail "the deploy job is not in deploy-production (with a group of its own when it is skipped)"
grep -qxF '      cancel-in-progress: false' <<< "$deploy" || fail "the deploy job may cancel a running deploy"
if grep -q 'cancel-in-progress: true' <<< "$text"; then fail "a group cancels a running job"; fi
# Only the deploy job names the group.
uses="$(grep -v '^ *#' <<< "$text" | grep -c 'deploy-production' || true)"
[ "$uses" = 1 ] || fail "deploy-production is named $uses times outside comments, expected 1 (the deploy job)"

# Every step after the head check runs only when it said current=true.
steps_after_head="$(awk '
  /^      - / { if (step != "") print step "\x1e"; step = "" }
  /^      - / || step != "" { step = step $0 "\n" }
  END { if (step != "") print step "\x1e" }' <<< "$deploy" |
  awk 'BEGIN { RS = "\x1e" } found && NF { print; printf "\x1e" } /id: head/ { found = 1 }')"
[ -n "$steps_after_head" ] || fail "no head check (id: head) in the deploy job, or no steps after it"
count=0
while IFS= read -r -d $'\x1e' step; do
  [ -n "${step//[$'\n ']/}" ] || continue
  count=$((count + 1))
  grep -qE "^      (- |  )if: steps\.head\.outputs\.current == 'true'" <<< "$step" ||
    fail "a deploy step runs even when its commit is no longer the head: $(head -n 2 <<< "$step" | tr '\n' ' ')"
done <<< "$steps_after_head"
[ "$count" -ge 8 ] || fail "only $count deploy steps after the head check, expected at least 8"

# The deploy job deploys exactly the commit its gate checked.
grep -qxF '          ref: ${{ needs.gate.outputs.sha }}' <<< "$deploy" || fail "the deploy job checks out another ref"
grep -q 'run: bash .github/scripts/deploy-gate.sh current' <<< "$deploy" || fail "no head check script in the deploy job"
grep -q 'run: bash .github/scripts/deploy-gate.sh wait' <<< "$gate" || fail "no gate script in the gate job"
# The skip list is the committed file, not a repository variable anyone with write access can set.
if grep -q 'DEPLOY_SKIP_GATE_USERS\|SKIP_GATE_USERS:' <<< "$text"; then
  fail "the workflow still passes a skip list from a repository variable"
fi

# security.yml feeds the gate: on a push, its secrets job scans only that push's commits, so the
# gate needs every push run's scan (deploy-gate.sh, secrets_gaps). A push run must never be
# cancelled by a newer one, nor replaced while it waits (GitHub keeps one waiting run per group),
# so each push run gets a group of its own; only pull request runs cancel older ones. The
# workflows with paths filters keep cancelling: a newer run tests the whole tree, older code too.
security_file="$(dirname "$workflow")/security.yml"
if [ -f "$security_file" ]; then
  security="$(tr -d '\r' < "$security_file" | awk '/^concurrency:$/ { on = 1; next } on && /^[^ ]/ { exit } on')"
  grep -qxF "  group: security-\${{ github.event_name }}-\${{ github.event_name == 'push' && github.run_id || github.ref }}" <<< "$security" ||
    fail "security.yml: a push run shares a concurrency group, so a newer push can cancel or replace it"
  grep -qxF "  cancel-in-progress: \${{ github.event_name == 'pull_request' }}" <<< "$security" ||
    fail "security.yml: runs other than pull requests cancel each other"
else
  fail "no security.yml next to $workflow"
fi

[ "$failures" -eq 0 ] || { echo "deploy.yml structure: $failures failure(s)" >&2; exit 1; }
echo "deploy.yml structure: all checks passed ($count guarded deploy steps)"
