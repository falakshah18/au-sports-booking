#!/usr/bin/env bash
# Regression tests for deploy-gate.sh, the gate and head checks of deploy.yml. A fake `gh` serves
# canned GitHub API answers, and a fake `sleep` counts the polls. Needs jq. Run by the actionlint
# job in security.yml; locally: bash .github/scripts/test-deploy-gate.sh
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# KEEP_GOING=1 reports every failing case instead of stopping at the first.
failures=0
fail() {
  echo "FAIL: $*" >&2
  [ -n "${KEEP_GOING-}" ] || exit 1
  failures=$((failures + 1))
}

A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # the commit under test
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # a newer commit on main

mkdir -p "$tmp/bin"
# gh api <path> [--paginate] [--jq <expr>]: answer N for the Nth call of each kind (head, runs,
# checks, status), or the last answer there is. Every call is logged.
cat > "$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
set -euo pipefail
dir="${FAKE_GH:?}"
path="" expr=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    api | --paginate) ;;
    --jq) shift; expr="$1" ;;
    *) path="$1" ;;
  esac
  shift
done
echo "$path" >> "$dir/calls"
case "$path" in
  */commits/main) kind=head ;;
  */actions/runs\?*) kind=runs ;;
  */check-runs\?*) kind=checks ;;
  */status) kind=status ;;
  *) echo "fake gh: unexpected call: $path" >&2; exit 2 ;;
esac
n=$(( $(cat "$dir/count.$kind" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$dir/count.$kind"
while [ ! -f "$dir/$kind.$n" ] && [ "$n" -gt 1 ]; do n=$((n - 1)); done
[ -f "$dir/$kind.$n" ] || { echo "fake gh: no answer for $kind" >&2; exit 2; }
if [ -n "$expr" ]; then jq -r "$expr" < "$dir/$kind.$n"; else cat "$dir/$kind.$n"; fi
GH
# sleep: counts the polls; a gate that would wait forever is stopped after 5.
cat > "$tmp/bin/sleep" <<'SLEEP'
#!/usr/bin/env bash
n=$(( $(cat "$FAKE_GH/sleeps" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_GH/sleeps"
if [ "$n" -gt 5 ]; then echo "fake sleep: still polling after 5 waits" >&2; exit 99; fi
SLEEP
chmod +x "$tmp/bin/gh" "$tmp/bin/sleep"

# main_at N SHA: the Nth answer for the head of main.
main_at() { printf '{"sha":"%s"}\n' "$2" > "$tmp/gh/head.$1"; }
# runs N name:status:conclusion[:path] ...: the Nth answer for the commit's workflow runs.
runs() {
  local n="$1" spec name status conclusion path items=()
  shift
  for spec in "$@"; do
    IFS=: read -r name status conclusion path <<< "$spec"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    items+=("{\"name\":\"$name\",\"path\":\"${path:-.github/workflows/$name.yml}\",\"status\":\"$status\",\"conclusion\":$conclusion,\"created_at\":\"2026-12-25T10:00:00Z\"}")
  done
  local IFS=,
  printf '{"total_count":%s,"workflow_runs":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/runs.$n"
}
# checks N name:status:conclusion ...: the Nth answer for the commit's check runs.
checks() {
  local n="$1" spec name status conclusion items=()
  shift
  for spec in "$@"; do
    IFS=: read -r name status conclusion <<< "$spec"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    items+=("{\"name\":\"$name\",\"status\":\"$status\",\"conclusion\":$conclusion}")
  done
  local IFS=,
  printf '{"total_count":%s,"check_runs":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/checks.$n"
}
# status N state total_count: the Nth answer for the combined commit status.
status() { printf '{"state":"%s","total_count":%s}\n' "$2" "$3" > "$tmp/gh/status.$1"; }

# A fresh scenario: A is the head of main and every check on it has passed.
scenario() {
  rm -rf "$tmp/gh" && mkdir -p "$tmp/gh"
  main_at 1 "$A"
  runs 1 E2E:completed:success security:completed:success backend:completed:success
  checks 1 Playwright:completed:success test:completed:success lint:completed:skipped
  status 1 pending 0
}

# gate [VAR=value ...]: runs `deploy-gate.sh wait` as the gate job of a workflow_run would.
gate() {
  : > "$tmp/output" && : > "$tmp/summary"
  set +e
  env -i PATH="$tmp/bin:$PATH" FAKE_GH="$tmp/gh" \
    REPO=owner/repo EVENT=workflow_run REF=refs/heads/main SKIP_GATE=false TESTED_SHA="$A" \
    GATE_POLL_SECONDS=30 GITHUB_OUTPUT="$tmp/output" GITHUB_STEP_SUMMARY="$tmp/summary" \
    "$@" bash "$script_dir/deploy-gate.sh" wait > "$tmp/out" 2> "$tmp/err"
  code=$?
  set -e
}

# current [VAR=value ...]: runs `deploy-gate.sh current` as the deploy job does.
current() {
  : > "$tmp/output" && : > "$tmp/summary"
  set +e
  env -i PATH="$tmp/bin:$PATH" FAKE_GH="$tmp/gh" REPO=owner/repo SHA="$A" \
    GITHUB_OUTPUT="$tmp/output" GITHUB_STEP_SUMMARY="$tmp/summary" \
    "$@" bash "$script_dir/deploy-gate.sh" current > "$tmp/out" 2> "$tmp/err"
  code=$?
  set -e
}

show() { echo "--- stdout" >&2; cat "$tmp/out" >&2; echo "--- stderr" >&2; cat "$tmp/err" >&2; }
expect_exit() {
  if [ "$code" != "$2" ]; then
    show
    fail "$1: exit $code, expected $2"
  fi
}
expect_output() { grep -qxF "$2" "$tmp/output" || { show; fail "$1: no '$2' in the step outputs"; }; }
expect_no_output() {
  if grep -q "^$2=" "$tmp/output"; then fail "$1: unexpected output $(grep "^$2=" "$tmp/output")"; fi
}
expect_in_stdout() { grep -qF -- "$2" "$tmp/out" || { show; fail "$1: '$2' not printed"; }; }
expect_no_error() { if grep -q '^::error' "$tmp/out"; then show; fail "$1: printed an error"; fi; }
calls_to() { grep -c -- "$1" "$tmp/gh/calls" || true; }
polls() { cat "$tmp/gh/sleeps" 2>/dev/null || echo 0; }

# --- gate: deploys ---------------------------------------------------------------------------
scenario
gate
expect_exit "all passed" 0
expect_output "all passed" "deploy=true"
expect_output "all passed" "sha=$A"
expect_no_error "all passed"
[ "$(calls_to "head_sha=$A")" -ge 1 ] || fail "all passed: the runs of $A were not read"

scenario
runs 1 E2E:completed:success security:in_progress:null
runs 2 E2E:completed:success security:completed:success
gate
expect_exit "waits for a running workflow" 0
expect_output "waits for a running workflow" "deploy=true"
[ "$(polls)" = 1 ] || fail "waits for a running workflow: polled $(polls) times, expected 1"

scenario
runs 1 E2E:completed:success
runs 2 E2E:completed:success security:queued:null
runs 3 E2E:completed:success security:completed:success
gate
expect_exit "waits for security to start" 0
expect_output "waits for security to start" "deploy=true"

scenario
status 1 pending 2
status 2 success 2
gate
expect_exit "waits for a pending commit status" 0
expect_output "waits for a pending commit status" "deploy=true"

scenario
runs 1 E2E:completed:success security:completed:success deploy:in_progress:null:.github/workflows/deploy.yml
checks 1 Playwright:completed:success gate:in_progress:null deploy:queued:null
gate
expect_exit "ignores its own runs and checks" 0
expect_output "ignores its own runs and checks" "deploy=true"

scenario
checks 1 Playwright:completed:success optional:completed:neutral
gate
expect_exit "neutral and skipped count as passed" 0
expect_output "neutral and skipped count as passed" "deploy=true"

# --- gate: skip ------------------------------------------------------------------------------
scenario
gate EVENT=workflow_dispatch SKIP_GATE=true
expect_exit "skip_gate" 0
expect_output "skip_gate" "deploy=true"
expect_output "skip_gate" "gate_skipped=true"
expect_output "skip_gate" "sha=$A"
[ "$(calls_to "actions/runs")" = 0 ] || fail "skip_gate: read the checks"

scenario
main_at 1 "$B"
gate EVENT=workflow_dispatch SKIP_GATE=true
expect_exit "skip_gate when main moved" 0
expect_output "skip_gate when main moved" "deploy=false"
expect_no_output "skip_gate when main moved" "gate_skipped"

# --- gate: does not deploy -------------------------------------------------------------------
scenario
gate EVENT=workflow_dispatch REF=refs/heads/feature
expect_exit "manual run from a branch" 1
expect_in_stdout "manual run from a branch" "::error::Run this workflow from main"
expect_no_output "manual run from a branch" "deploy"

scenario
main_at 1 "$B"
gate
expect_exit "not the head at the start" 0
expect_output "not the head at the start" "deploy=false"
expect_no_error "not the head at the start"
[ "$(calls_to "actions/runs")" = 0 ] || fail "not the head at the start: read the checks"

scenario
checks 1 Playwright:completed:success test:completed:failure
gate
expect_exit "a failed check" 1
expect_in_stdout "a failed check" "::error::A check failed, so $A is not deployed"
expect_in_stdout "a failed check" "check test: failure"
expect_no_output "a failed check" "deploy"

scenario
runs 1 E2E:completed:success security:completed:failure
gate
expect_exit "a failed workflow" 1
expect_in_stdout "a failed workflow" "workflow security: failure"

scenario
runs 1 E2E:completed:success security:completed:success backend:completed:cancelled
gate
expect_exit "a cancelled run while still the head" 1
expect_in_stdout "a cancelled run while still the head" "workflow backend: cancelled"

scenario
status 1 failure 1
gate
expect_exit "a failed commit status" 1

scenario
main_at 2 "$B"
gate
expect_exit "passed, but main moved while it waited" 0
expect_output "passed, but main moved while it waited" "deploy=false"
expect_no_error "passed, but main moved while it waited"

scenario
runs 1 E2E:completed:success security:in_progress:null
gate GATE_TIMEOUT_SECONDS=0
expect_exit "time limit while still the head" 1
expect_in_stdout "time limit while still the head" "::error::Gave up"

# --- gate: a newer commit on main (CI-8) -----------------------------------------------------
# backend, Frontend, security and deploy-tools cancel the older commit's runs when a newer
# commit is pushed. That commit was superseded, not broken: no red run, no "check failed".
scenario
runs 1 E2E:completed:success security:completed:success backend:completed:cancelled
main_at 2 "$B"
gate
expect_exit "a run cancelled by a newer push" 0
expect_output "a run cancelled by a newer push" "deploy=false"
expect_no_error "a run cancelled by a newer push"
expect_no_output "a run cancelled by a newer push" "sha"

scenario
runs 1 E2E:completed:success security:completed:success backend:in_progress:null
runs 2 E2E:completed:success security:completed:success backend:completed:cancelled
main_at 3 "$B"
gate
expect_exit "a run cancelled by a newer push, after a wait" 0
expect_output "a run cancelled by a newer push, after a wait" "deploy=false"
expect_no_error "a run cancelled by a newer push, after a wait"

scenario
runs 1 E2E:completed:success security:in_progress:null
main_at 2 "$B"
gate GATE_TIMEOUT_SECONDS=0
expect_exit "time limit after main moved" 0
expect_output "time limit after main moved" "deploy=false"
expect_no_error "time limit after main moved"

# A superseded gate stops waiting at once instead of polling for up to 40 minutes.
scenario
runs 1 E2E:completed:success security:in_progress:null
main_at 2 "$B"
gate
expect_exit "stops waiting when main moves" 0
expect_output "stops waiting when main moves" "deploy=false"
[ "$(polls)" = 0 ] || fail "stops waiting when main moves: polled $(polls) times, expected 0"

# --- gate: the API fails ---------------------------------------------------------------------
# A failed API call fails the step; it never counts as passed or as "main moved on".
scenario
rm "$tmp/gh/checks.1"
gate
[ "$code" != 0 ] || fail "check runs cannot be read: exit 0"
expect_no_output "check runs cannot be read" "deploy"

scenario
rm "$tmp/gh/head.1"
gate
[ "$code" != 0 ] || fail "the head of main cannot be read: exit 0"
expect_no_output "the head of main cannot be read" "deploy"

scenario
rm "$tmp/gh/head.1"
current
[ "$code" != 0 ] || fail "deploy job, the head of main cannot be read: exit 0"
expect_no_output "deploy job, the head of main cannot be read" "current"

scenario
gate_mode_missing() {
  set +e
  env -i PATH="$tmp/bin:$PATH" FAKE_GH="$tmp/gh" bash "$script_dir/deploy-gate.sh" > "$tmp/out" 2>&1
  code=$?
  set -e
}
gate_mode_missing
[ "$code" = 2 ] || fail "no mode: exit $code, expected 2"

# --- deploy job: is the commit still the head? -----------------------------------------------
scenario
current
expect_exit "deploy job, still the head" 0
expect_output "deploy job, still the head" "current=true"
expect_no_error "deploy job, still the head"

# Since the deploy job waits in the deploy-production group, main moving on meanwhile is normal:
# the newer commit's own run deploys it. Nothing is deployed and the run is not red.
scenario
main_at 1 "$B"
current
expect_exit "deploy job, main moved" 0
expect_output "deploy job, main moved" "current=false"
expect_no_error "deploy job, main moved"
grep -q "Nothing deployed" "$tmp/summary" || fail "deploy job, main moved: no summary"
expect_in_stdout "deploy job, main moved" "Run workflow"

[ "$failures" -eq 0 ] || { echo "deploy gate: $failures failure(s)" >&2; exit 1; }
echo "deploy gate: all cases passed"
