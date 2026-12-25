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

# The history of main, oldest first: Q, P, A, B, C.
Q=1111111111111111111111111111111111111111 # an older commit
P=2222222222222222222222222222222222222222 # the commit before A
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # the commit under test
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # a newer commit on main
C=cccccccccccccccccccccccccccccccccccccccc # newer still
X=9999999999999999999999999999999999999999 # not in A's history (main was force-pushed past it)

mkdir -p "$tmp/bin"
# gh api [--paginate] <path> [--jq <expr>]. The head of main, the push runs on main, the check
# runs and the commit status: answer N for the Nth call of each kind, or the last answer there
# is. The workflows list: one answer. compare/<base>...<head>: from the file `history` (ahead,
# behind, identical or diverged), a 404 for a commit in the file `gone`, and a 500 for every
# compare while the file `compare.error` exists. A runs query by head_sha gets only that commit's
# runs, as the real API does. Every call is logged.
cat > "$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
set -euo pipefail
dir="${FAKE_GH:?}"
path="" expr="" paginate=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    api) ;;
    --paginate) paginate=" --paginate" ;;
    --jq) shift; expr="$1" ;;
    *) path="$1" ;;
  esac
  shift
done
echo "$path$paginate" >> "$dir/calls"
reply() { if [ -n "$expr" ]; then jq -r "$expr" <<< "$1"; else printf '%s\n' "$1"; fi; }
case "$path" in
  */commits/main) kind=head ;;
  */actions/runs\?*) kind=runs ;;
  */actions/workflows\?*) kind=workflows ;;
  */check-runs\?*) kind=checks ;;
  */status) kind=status ;;
  */compare/*)
    # Reads its input, as a program may: the gate must not hand it the list it is looping over.
    cat > /dev/null
    range="${path##*/compare/}" && range="${range%%\?*}"
    base="${range%%...*}" head="${range#*...}"
    if [ -f "$dir/compare.error" ]; then echo "gh: Server Error (HTTP 500)" >&2; exit 1; fi
    if grep -qxF -e "$base" -e "$head" "$dir/gone" 2> /dev/null; then
      echo '{"message":"Not Found","status":"404"}'
      echo "gh: Not Found (HTTP 404)" >&2
      exit 1
    fi
    if [ "$base" = "$head" ]; then state=identical
    elif grep -qxF "$head $base" "$dir/history"; then state=ahead
    elif grep -qxF "$base $head" "$dir/history"; then state=behind
    else state=diverged; fi
    reply "{\"status\":\"$state\"}"
    exit 0 ;;
  *) echo "fake gh: unexpected call: $path" >&2; exit 2 ;;
esac
n=$(( $(cat "$dir/count.$kind" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$dir/count.$kind"
while [ ! -f "$dir/$kind.$n" ] && [ "$n" -gt 1 ]; do n=$((n - 1)); done
[ -f "$dir/$kind.$n" ] || { echo "fake gh: no answer for $kind" >&2; exit 2; }
body="$(cat "$dir/$kind.$n")"
if [ "$kind" = runs ] && [[ "$path" == *head_sha=* ]]; then
  want="${path#*head_sha=}" && want="${want%%&*}"
  body="$(jq -c --arg sha "$want" '.workflow_runs |= map(select(.head_sha == $sha))' <<< "$body")"
fi
reply "$body"
GH
# sleep: counts the polls; a gate that would wait forever is stopped after 5.
cat > "$tmp/bin/sleep" <<'SLEEP'
#!/usr/bin/env bash
n=$(( $(cat "$FAKE_GH/sleeps" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_GH/sleeps"
if [ "$n" -gt 5 ]; then echo "fake sleep: still polling after 5 waits" >&2; exit 99; fi
SLEEP
chmod +x "$tmp/bin/gh" "$tmp/bin/sleep"

# num VAR TEXT: sets VAR to a stable number for TEXT (workflow and check suite ids). Plain bash,
# no subprocess: the helpers below call it for every run and check.
num() {
  local text="$2" hash=7 i code
  for ((i = 0; i < ${#text}; i++)); do
    printf -v code '%d' "'${text:i:1}"
    hash=$(((hash * 31 + code) % 1000000007))
  done
  printf -v "$1" '%s' "$hash"
}
# history SHA ...: the commits of main, oldest first; each is an ancestor of every later one.
history() {
  local i j list=("$@")
  : > "$tmp/gh/history"
  for ((i = 0; i < ${#list[@]}; i++)); do
    for ((j = i + 1; j < ${#list[@]}; j++)); do echo "${list[j]} ${list[i]}" >> "$tmp/gh/history"; done
  done
}
# main_at N SHA: the Nth answer for the head of main.
main_at() { printf '{"sha":"%s"}\n' "$2" > "$tmp/gh/head.$1"; }
# runs N spec ...: the Nth answer for the newest push runs on main, newest first. A spec is
# workflow:status:conclusion[:sha[:path[:event[:workflow id key]]]]; the sha defaults to A, the
# event to push and the workflow id to one of the workflow's name.
runs() {
  local n="$1" spec name status conclusion sha path event key wid suite item i=0 items=()
  shift
  for spec in "$@"; do
    IFS=: read -r name status conclusion sha path event key <<< "$spec"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    sha="${sha:-$A}"
    i=$((i + 1))
    num wid "${key:-$name}"
    num suite "$name@$sha"
    printf -v item '{"id":%s,"name":"%s","workflow_id":%s,"path":"%s","head_sha":"%s","head_branch":"main","event":"%s","status":"%s","conclusion":%s,"check_suite_id":%s,"created_at":"2026-12-25T10:%02d:00Z"}' \
      $((9000 - i)) "$name" "$wid" "${path:-.github/workflows/$name.yml}" "$sha" \
      "${event:-push}" "$status" "$conclusion" "$suite" $((59 - i))
    items+=("$item")
  done
  local IFS=,
  printf '{"total_count":%s,"workflow_runs":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/runs.$n"
}
# checks N spec ...: the Nth answer for the check runs on A. A spec is
# name:status:conclusion[:suite[:app]]. The suite is workflow@sha for a job of that push run
# (default E2E@A), or any other label for a check suite of its own (a scheduled or manual run,
# another app). The app defaults to github-actions; "null" sends none.
checks() {
  local n="$1" spec name status conclusion suite app suite_id item items=()
  shift
  for spec in "$@"; do
    IFS=: read -r name status conclusion suite app <<< "$spec"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    app="${app:-github-actions}"
    [ "$app" = null ] || app="{\"slug\":\"$app\"}"
    num suite_id "${suite:-E2E@$A}"
    printf -v item '{"name":"%s","status":"%s","conclusion":%s,"check_suite":{"id":%s},"app":%s}' \
      "$name" "$status" "$conclusion" "$suite_id" "$app"
    items+=("$item")
  done
  local IFS=,
  printf '{"total_count":%s,"check_runs":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/checks.$n"
}
# workflows spec ...: the repository's workflows, name[:state] (the state defaults to active).
workflows() {
  local spec name state wid item items=()
  for spec in "$@"; do
    IFS=: read -r name state <<< "$spec"
    num wid "$name"
    printf -v item '{"id":%s,"name":"%s","path":".github/workflows/%s.yml","state":"%s"}' \
      "$wid" "$name" "$name" "${state:-active}"
    items+=("$item")
  done
  local IFS=,
  printf '{"total_count":%s,"workflows":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/workflows.1"
}
# status N state total_count: the Nth answer for the combined commit status.
status() { printf '{"state":"%s","total_count":%s}\n' "$2" "$3" > "$tmp/gh/status.$1"; }

# A fresh scenario: A is the head of main and every check on it has passed.
scenario() {
  rm -rf "$tmp/gh" && mkdir -p "$tmp/gh"
  history "$Q" "$P" "$A" "$B" "$C"
  workflows E2E security backend Frontend backend-soak deploy-tools backend-nightly deploy
  main_at 1 "$A"
  runs 1 E2E:completed:success security:completed:success backend:completed:success
  checks 1 Playwright:completed:success "test:completed:success:backend@$A" "lint:completed:skipped:backend@$A"
  status 1 pending 0
}

# gate [VAR=value ...]: runs `deploy-gate.sh wait` as the gate job of a workflow_run would.
gate() {
  : > "$tmp/output" && : > "$tmp/summary"
  set +e
  env -i PATH="$tmp/bin:$PATH" FAKE_GH="$tmp/gh" \
    REPO=owner/repo EVENT=workflow_run REF=refs/heads/main SKIP_GATE=false TESTED_SHA="$A" \
    GATE_POLL_SECONDS=30 GITHUB_OUTPUT="$tmp/output" GITHUB_STEP_SUMMARY="$tmp/summary" \
    "$@" bash "$script_dir/deploy-gate.sh" wait < /dev/null > "$tmp/out" 2> "$tmp/err"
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
calls_to() { grep -cF -- "$1" "$tmp/gh/calls" || true; }
polls() { cat "$tmp/gh/sleeps" 2>/dev/null || echo 0; }

# --- gate: deploys ---------------------------------------------------------------------------
scenario
gate
expect_exit "all passed" 0
expect_output "all passed" "deploy=true"
expect_output "all passed" "sha=$A"
expect_no_error "all passed"
[ "$(calls_to "actions/runs?branch=main&event=push")" -ge 1 ] || fail "all passed: the push runs on main were not read"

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
runs 1 E2E:completed:success security:completed:success "deploy:in_progress:null:$A:.github/workflows/deploy.yml"
checks 1 Playwright:completed:success "gate:in_progress:null:deploy@$A" "deploy:queued:null:deploy@$A"
gate
expect_exit "ignores its own runs and checks" 0
expect_output "ignores its own runs and checks" "deploy=true"

scenario
checks 1 Playwright:completed:success optional:completed:neutral
gate
expect_exit "neutral and skipped count as passed" 0
expect_output "neutral and skipped count as passed" "deploy=true"

# --- gate: workflows that skipped the commit (ci-1a) -----------------------------------------
# backend, Frontend (with its mock backend jobs), backend-soak and deploy-tools have `paths`
# filters, so a docs-only commit starts none of them. For such a workflow, its newest push run on
# A or on an earlier commit of A's history counts: A contains that commit's code.
scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "an earlier commit's failed run" 1
expect_in_stdout "an earlier commit's failed run" "::error::A check failed, so $A is not deployed"
expect_in_stdout "an earlier commit's failed run" "workflow backend: failure on the earlier commit $P"
expect_no_output "an earlier commit's failed run" "deploy"

scenario
runs 1 E2E:completed:success security:completed:success "Frontend:completed:failure:$P" "backend:completed:success:$Q"
gate
expect_exit "an earlier commit's failed Frontend run (mock backend jobs)" 1
expect_in_stdout "an earlier commit's failed Frontend run (mock backend jobs)" "workflow Frontend: failure on the earlier commit $P"

scenario
runs 1 E2E:completed:success security:completed:success "backend:in_progress:null:$P"
runs 2 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "waits for an earlier commit's run, which fails" 1
expect_in_stdout "waits for an earlier commit's run, which fails" "workflow backend: failure on the earlier commit $P"
[ "$(polls)" = 1 ] || fail "waits for an earlier commit's run, which fails: polled $(polls) times, expected 1"

scenario
runs 1 E2E:completed:success security:completed:success "backend:in_progress:null:$P"
runs 2 E2E:completed:success security:completed:success "backend:completed:success:$P"
gate
expect_exit "waits for an earlier commit's run, which passes" 0
expect_output "waits for an earlier commit's run, which passes" "deploy=true"
[ "$(polls)" = 1 ] || fail "waits for an earlier commit's run, which passes: polled $(polls) times, expected 1"

scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P"
gate
expect_exit "an earlier commit's passed run" 0
expect_output "an earlier commit's passed run" "deploy=true"
expect_in_stdout "an earlier commit's passed run" "backend: success on the earlier commit $P"

# A newer commit that fixes it runs the workflow itself, and its own run counts.
scenario
runs 1 E2E:completed:success security:completed:success backend:completed:success "backend:completed:failure:$P"
gate
expect_exit "its own run replaces an earlier failure" 0
expect_output "its own run replaces an earlier failure" "deploy=true"

# Each workflow is looked up, however many compares the ones before it needed.
scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P" "Frontend:completed:failure:$Q"
gate
expect_exit "a failure after a compare" 1
expect_in_stdout "a failure after a compare" "workflow Frontend: failure on the earlier commit $Q"

# Only the newest earlier run counts, and older ones are not even compared.
scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P" "backend:completed:failure:$Q"
gate
expect_exit "an older failure under a newer pass" 0
expect_output "an older failure under a newer pass" "deploy=true"
[ "$(calls_to "compare/$Q")" = 0 ] || fail "an older failure under a newer pass: compared $Q after finding $P"

scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P" "backend:completed:success:$Q"
gate
expect_exit "a newer failure over an older pass" 1
expect_in_stdout "a newer failure over an older pass" "workflow backend: failure on the earlier commit $P"

scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:cancelled:$P"
gate
expect_exit "a cancelled earlier run is not a pass" 1
expect_in_stdout "a cancelled earlier run is not a pass" "workflow backend: cancelled on the earlier commit $P"

# E2E and security run on every push: a run on an earlier commit never stands in for A's own.
scenario
runs 1 E2E:completed:success "security:completed:success:$P"
gate GATE_TIMEOUT_SECONDS=0
expect_exit "security ran only on an earlier commit" 1
expect_in_stdout "security ran only on an earlier commit" "::error::Gave up"
expect_in_stdout "security ran only on an earlier commit" "security"
expect_no_output "security ran only on an earlier commit" "deploy"

# A workflow with no push run on A or before it among the newest runs is not checked: it says so.
scenario
gate
expect_exit "lists what it did not check" 0
expect_in_stdout "lists what it did not check" "Not checked"
expect_in_stdout "lists what it did not check" "deploy-tools"

# The review's scenario, run after run. P (which A builds on here) changed backend/; A is
# docs-only. P's gate stands down when A lands while P's backend run still runs; that run then
# fails. A's gate must not deploy P's failed code, and a later commit C that fixes backend must.
scenario
runs 1 "E2E:completed:success:$P" "security:completed:success:$P" "backend:in_progress:null:$P"
main_at 1 "$P"
main_at 2 "$A"
gate TESTED_SHA="$P"
expect_exit "review scenario: P's gate when A lands" 0
expect_output "review scenario: P's gate when A lands" "deploy=false"
expect_no_error "review scenario: P's gate when A lands"
rm -f "$tmp/gh"/count.* "$tmp/gh"/head.* "$tmp/gh"/runs.*
main_at 1 "$A"
runs 1 E2E:completed:success security:completed:success \
  "E2E:cancelled:cancelled:$P" "security:completed:success:$P" "backend:completed:failure:$P"
gate
expect_exit "review scenario: A's gate" 1
expect_in_stdout "review scenario: A's gate" "workflow backend: failure on the earlier commit $P"
expect_no_output "review scenario: A's gate" "deploy"
rm -f "$tmp/gh"/count.* "$tmp/gh"/head.* "$tmp/gh"/runs.*
main_at 1 "$C"
runs 1 "E2E:completed:success:$C" "security:completed:success:$C" "backend:completed:success:$C" \
  E2E:completed:success security:completed:success \
  "E2E:cancelled:cancelled:$P" "security:completed:success:$P" "backend:completed:failure:$P"
gate TESTED_SHA="$C"
expect_exit "review scenario: C fixes backend" 0
expect_output "review scenario: C fixes backend" "deploy=true"
expect_output "review scenario: C fixes backend" "sha=$C"

# --- gate: skip ------------------------------------------------------------------------------
scenario
gate EVENT=workflow_dispatch SKIP_GATE=true
expect_exit "skip_gate" 0
expect_output "skip_gate" "deploy=true"
expect_output "skip_gate" "gate_skipped=true"
expect_output "skip_gate" "sha=$A"
[ "$(calls_to "actions/")" = 0 ] || fail "skip_gate: read the checks"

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
[ "$(calls_to "actions/")" = 0 ] || fail "not the head at the start: read the checks"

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

# --- gate: a newer commit on main (CI-8, ci-1b) ----------------------------------------------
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

# But a real failure is not hidden because main moved on: the run is red and says both (ci-1b).
scenario
runs 1 E2E:completed:success security:completed:success backend:completed:failure
main_at 2 "$B"
gate
expect_exit "a failure, and main moved on" 1
expect_in_stdout "a failure, and main moved on" "::error::A check failed, so $A is not deployed"
expect_in_stdout "a failure, and main moved on" "main has moved on to $B"
expect_in_stdout "a failure, and main moved on" "workflow backend: failure"
expect_no_output "a failure, and main moved on" "deploy"

scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
main_at 2 "$B"
gate
expect_exit "an earlier commit's failure, and main moved on" 1
expect_in_stdout "an earlier commit's failure, and main moved on" "workflow backend: failure on the earlier commit $P"

scenario
checks 1 Playwright:completed:success "test:completed:failure:backend@$A"
main_at 2 "$B"
gate
expect_exit "a failed check, and main moved on" 1
expect_in_stdout "a failed check, and main moved on" "check test: failure"

scenario
status 1 failure 1
main_at 2 "$B"
gate
expect_exit "a failed commit status, and main moved on" 1
expect_in_stdout "a failed commit status, and main moved on" "commit status: failure"

scenario
runs 1 E2E:completed:success security:completed:success backend:completed:timed_out
main_at 2 "$B"
gate
expect_exit "a timed-out run, and main moved on" 1
expect_in_stdout "a timed-out run, and main moved on" "workflow backend: timed_out"

# A newer commit's failure is that commit's own: its runs are not in A's history.
scenario
runs 1 "backend:completed:failure:$B" "E2E:in_progress:null:$B" "security:completed:success:$B" \
  E2E:completed:success security:completed:success backend:completed:success
main_at 2 "$B"
gate
expect_exit "a newer commit's failure" 0
expect_output "a newer commit's failure" "deploy=false"
expect_no_error "a newer commit's failure"

# --- gate: check runs that are not the commit's push runs (ci-3) -----------------------------
# Only the check runs of A's own push runs count, and those of other apps. The nightly
# concurrency suite, the weekly security run and Dependabot also run on the head of main.
scenario
checks 1 Playwright:completed:success "test:completed:success:backend@$A" "concurrency (full):completed:failure:backend-nightly@$A"
gate
expect_exit "a failed nightly run on the commit" 0
expect_output "a failed nightly run on the commit" "deploy=true"

scenario
checks 1 Playwright:completed:success "secrets:completed:failure:security-schedule@$A" "actionlint:in_progress:null:security-schedule@$A"
gate
expect_exit "a failed and a running weekly security job on the commit" 0
expect_output "a failed and a running weekly security job on the commit" "deploy=true"
[ "$(polls)" = 0 ] || fail "a failed and a running weekly security job on the commit: polled $(polls) times, expected 0"

scenario
checks 1 Playwright:completed:success "Dependabot:completed:failure:dependabot-updates@$A"
gate
expect_exit "a failed Dependabot run on the commit" 0
expect_output "a failed Dependabot run on the commit" "deploy=true"

scenario
checks 1 Playwright:completed:success "secrets:completed:failure:security@$A"
gate
expect_exit "a failed job of the commit's own push run" 1
expect_in_stdout "a failed job of the commit's own push run" "check secrets: failure"

scenario
checks 1 Playwright:completed:success "external-ci:completed:failure:external@$A:some-ci-app"
gate
expect_exit "another app's failed check" 1
expect_in_stdout "another app's failed check" "check external-ci: failure"

scenario
checks 1 Playwright:completed:success "external-ci:in_progress:null:external@$A:some-ci-app"
checks 2 Playwright:completed:success "external-ci:completed:success:external@$A:some-ci-app"
gate
expect_exit "waits for another app's check" 0
expect_output "waits for another app's check" "deploy=true"
[ "$(polls)" = 1 ] || fail "waits for another app's check: polled $(polls) times, expected 1"

scenario
checks 1 Playwright:completed:success "mystery:completed:failure:mystery@$A:null"
gate
expect_exit "a failed check without an app" 1

# --- gate: API budget ------------------------------------------------------------------------
# GITHUB_TOKEN allows 1,000 API requests an hour per repository, for every job together, and a
# gate polls up to 80 times in 40 minutes. A poll is 4 requests (the push runs on main, the check
# runs, the commit status, the head of main); the workflows list and each compare are read once.
scenario
runs 1 E2E:completed:success security:completed:success "backend:in_progress:null:$P" "Frontend:completed:success:$P"
runs 4 E2E:completed:success security:completed:success "backend:completed:success:$P" "Frontend:completed:success:$P"
gate
expect_exit "API budget" 0
expect_output "API budget" "deploy=true"
[ "$(polls)" = 3 ] || fail "API budget: polled $(polls) times, expected 3"
calls="$(wc -l < "$tmp/gh/calls" | tr -d ' ')"
[ "$calls" = 19 ] || { cat "$tmp/gh/calls" >&2; fail "API budget: $calls API calls, expected 19 (head, workflows, one compare, then 4 polls of 4)"; }
[ "$(calls_to "compare/")" = 1 ] || fail "API budget: $(calls_to "compare/") compares, expected 1 ($P, once)"
[ "$(calls_to "compare/$A")" = 0 ] || fail "API budget: compared the commit with itself"
[ "$(calls_to "actions/workflows")" = 1 ] || fail "API budget: read the workflows list $(calls_to "actions/workflows") times"
# --paginate on the push runs would read every run main ever had.
[ "$(grep -F "actions/runs" "$tmp/gh/calls" | grep -cF -- "--paginate" || true)" = 0 ] ||
  fail "API budget: the push runs on main are paginated"
# filter=all would bring back the failed first attempt of a re-run job (same check suite).
[ "$(grep -F "check-runs" "$tmp/gh/calls" | grep -cF "filter=all" || true)" = 0 ] ||
  fail "API budget: check runs with filter=all"

# --- gate: odd API answers -------------------------------------------------------------------
scenario
runs 1
gate GATE_TIMEOUT_SECONDS=0
expect_exit "no push runs at all" 1
expect_no_output "no push runs at all" "deploy"

scenario
echo '{"message":"odd"}' > "$tmp/gh/runs.1"
gate
[ "$code" != 0 ] || fail "an answer without workflow_runs: exit 0"
expect_no_output "an answer without workflow_runs" "deploy"

scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:null:$P"
gate
expect_exit "a finished earlier run without a conclusion" 1

scenario
runs 1 E2E:completed:null security:completed:success
gate
expect_exit "a finished run without a conclusion" 1

scenario
rm "$tmp/gh/runs.1"
gate
[ "$code" != 0 ] || fail "the push runs cannot be read: exit 0"
expect_no_output "the push runs cannot be read" "deploy"

scenario
echo '{"message":"odd"}' > "$tmp/gh/checks.1"
gate
[ "$code" != 0 ] || fail "a check runs answer without check_runs: exit 0"
expect_no_output "a check runs answer without check_runs" "deploy"

scenario
echo '{"message":"odd"}' > "$tmp/gh/workflows.1"
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "a workflows answer without workflows drops nothing" 1

# A run without a commit cannot be placed in A's history: not counted, and no crash.
scenario
jq -c '.workflow_runs += [{"id":1,"name":"backend","workflow_id":1,"path":".github/workflows/backend.yml","head_sha":null,"head_branch":"main","event":"push","status":"completed","conclusion":"failure","check_suite_id":1,"created_at":"2026-12-25T11:00:00Z"}]' \
  "$tmp/gh/runs.1" > "$tmp/gh/runs.tmp" && mv "$tmp/gh/runs.tmp" "$tmp/gh/runs.1"
gate
expect_exit "a run without a commit" 0
expect_output "a run without a commit" "deploy=true"

# Runs on a commit that is not in A's history (main was force-pushed past it) do not count.
scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$X" "backend:completed:failure:$P"
gate
expect_exit "a newer pass on a commit outside the history" 1
expect_in_stdout "a newer pass on a commit outside the history" "workflow backend: failure on the earlier commit $P"

scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$X" "backend:completed:success:$P"
gate
expect_exit "a newer failure on a commit outside the history" 0
expect_output "a newer failure on a commit outside the history" "deploy=true"

# A commit that no longer exists (compare answers 404) is not in A's history either.
scenario
echo "$X" > "$tmp/gh/gone"
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$X"
gate
expect_exit "a failure on a commit that is gone" 0
expect_output "a failure on a commit that is gone" "deploy=true"
grep -qF "backend" <<< "$(grep "^Not checked" "$tmp/out" || true)" ||
  { show; fail "a failure on a commit that is gone: backend not listed as not checked"; }

# Any other compare error fails the gate: it never counts as "not in the history".
scenario
touch "$tmp/gh/compare.error"
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
[ "$code" != 0 ] || fail "compare fails: exit 0"
expect_no_output "compare fails" "deploy"

# Runs of a workflow that was deleted or turned off never block; one missing from the list does.
scenario
workflows E2E security backend Frontend "old-checks:deleted" "backend-soak:disabled_manually"
runs 1 E2E:completed:success security:completed:success "old-checks:completed:failure:$P" "backend-soak:completed:failure:$P"
gate
expect_exit "a deleted and a turned-off workflow" 0
expect_output "a deleted and a turned-off workflow" "deploy=true"

scenario
workflows E2E security
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "a workflow missing from the list" 1

scenario
workflows
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "an empty workflows list" 1

scenario
rm "$tmp/gh/workflows.1"
gate
[ "$code" != 0 ] || fail "the workflows list cannot be read: exit 0"
expect_no_output "the workflows list cannot be read" "deploy"

# The API's event filter is checked again: a scheduled run in the answer does not count.
scenario
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$A::schedule"
gate
expect_exit "a scheduled run in the push runs" 0
expect_output "a scheduled run in the push runs" "deploy=true"

# A workflow whose name changed keeps its id: its newest run counts, under either name.
scenario
runs 1 E2E:completed:success security:completed:success \
  "backend-renamed:completed:success:$A:.github/workflows/backend.yml:push:backend" "backend:completed:failure:$P"
gate
expect_exit "a renamed workflow" 0
expect_output "a renamed workflow" "deploy=true"

# Two push runs of one workflow on the commit (pushed twice): the newest counts.
scenario
runs 1 E2E:completed:success security:completed:success backend:completed:success backend:completed:failure
gate
expect_exit "two runs on the commit" 0
expect_output "two runs on the commit" "deploy=true"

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

# Main moved on while the job waited in the deploy-production group (or it is a late re-run):
# nothing is deployed, and the job fails. A green job in the production environment would make
# GitHub record a successful deployment of a commit that was never deployed (ci-2).
scenario
main_at 1 "$B"
current
expect_exit "deploy job, main moved" 1
expect_output "deploy job, main moved" "current=false"
expect_in_stdout "deploy job, main moved" "::error::Nothing deployed: $A is no longer the head of main ($B)"
grep -q "Nothing deployed" "$tmp/summary" || fail "deploy job, main moved: no summary"
expect_in_stdout "deploy job, main moved" "Run workflow"

scenario
main_at 1 "$B"
current GITHUB_STEP_SUMMARY=
expect_exit "deploy job, main moved, no step summary" 1
expect_output "deploy job, main moved, no step summary" "current=false"

[ "$failures" -eq 0 ] || { echo "deploy gate: $failures failure(s)" >&2; exit 1; }
echo "deploy gate: all cases passed"
