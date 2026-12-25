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
# runs, the commit status, the workflows list, the workflow files in the commit (contents) and a
# workflow's full-history scans: answer N for the Nth call of each kind, or the last answer there
# is. A run's jobs: the file jobs.<run id>. compare/<base>...<head>: the state from the file
# `history` (ahead, behind, identical or diverged) and, for ahead, the commits after base up to
# head from the file `order` with their messages (msg.<sha>), 2 to a page with --paginate; a 404
# for a commit in the file `gone`, and a 500 for every compare while `compare.error` exists. A
# runs query by head_sha or event gets only those runs, as the real API does. Every call is logged.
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
  */actions/runs/*/jobs*)
    id="${path#*/actions/runs/}" && id="${id%%/*}"
    [ -f "$dir/jobs.$id" ] || { echo "fake gh: no jobs for run $id" >&2; exit 2; }
    reply "$(cat "$dir/jobs.$id")"
    exit 0 ;;
  */actions/runs\?*) kind=runs ;;
  */actions/workflows/*/runs\?*) kind=scans ;;
  */actions/workflows\?*) kind=workflows ;;
  */contents/.github/workflows\?ref=*) kind=contents ;;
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
    commits='[]'
    if [ "$state" = ahead ]; then
      args=()
      while IFS= read -r c; do
        args+=("$c" "$(cat "$dir/msg.$c" 2> /dev/null || echo "Change things")")
      done < <(awk -v b="$base" -v h="$head" '$0 == b { on = 1; next } on { print } $0 == h { exit }' "$dir/order")
      commits="$(jq -cn '$ARGS.positional as $a | [range(0; $a | length; 2) | {sha: $a[.], commit: {message: $a[. + 1]}}]' \
        --args ${args[@]+"${args[@]}"})"
    fi
    size=0
    [ -z "$paginate" ] || size=2
    pages="$(jq -c --arg s "$state" --argjson size "$size" '. as $c
      | if $size == 0 then {status: $s, commits: $c}
        else range(0; ([($c | length), 1] | max); $size) as $i | {status: $s, commits: $c[$i:$i + $size]} end' <<< "$commits")"
    while IFS= read -r page; do reply "$page"; done <<< "$pages"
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
if [ "$kind" = scans ] && [[ "$path" == *event=* ]]; then
  want="${path#*event=}" && want="${want%%&*}"
  body="$(jq -c --arg event "$want" '.workflow_runs |= map(select(.event == $event))' <<< "$body")"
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
  printf '%s\n' "$@" > "$tmp/gh/order"
  : > "$tmp/gh/history"
  for ((i = 0; i < ${#list[@]}; i++)); do
    for ((j = i + 1; j < ${#list[@]}; j++)); do echo "${list[j]} ${list[i]}" >> "$tmp/gh/history"; done
  done
}
# message SHA TEXT: the commit message of SHA (default "Change things").
message() { printf '%s' "$2" > "$tmp/gh/msg.$1"; }
# jobs_of SPEC FILE: writes the jobs answer for a run; SPEC is job=conclusion,... ("null" for none).
jobs_of() {
  local spec="$1" job name conclusion items=() parts=()
  IFS=, read -r -a parts <<< "$spec"
  for job in "${parts[@]}"; do
    name="${job%%=*}" conclusion="${job#*=}"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    items+=("{\"name\":\"$name\",\"status\":\"completed\",\"conclusion\":$conclusion}")
  done
  local IFS=,
  printf '{"total_count":%s,"jobs":[%s]}\n' "${#items[@]}" "${items[*]}" > "$2"
}
# main_at N SHA: the Nth answer for the head of main.
main_at() { printf '{"sha":"%s"}\n' "$2" > "$tmp/gh/head.$1"; }
# runs N spec ...: the Nth answer for the newest push runs on main, newest first. A spec is
# workflow:status:conclusion[:sha[:path[:event[:workflow id key[:jobs]]]]]; the sha defaults to A,
# the event to push, the workflow id to one of the workflow's name, and the jobs (job=conclusion,
# ...) to a secrets job with the run's own result. A run keeps its id from one answer to the next.
runs() {
  local n="$1" spec name status conclusion sha path event key jobs result wid suite id item i=0 items=()
  local -A seen=()
  shift
  for spec in "$@"; do
    IFS=: read -r name status conclusion sha path event key jobs <<< "$spec"
    sha="${sha:-$A}"
    i=$((i + 1))
    seen[$name@$sha]=$((${seen[$name@$sha]:-0} + 1))
    num id "run:$name@$sha:${seen[$name@$sha]}"
    result="$conclusion"
    [ "$status" = completed ] || result=null
    jobs_of "${jobs:-secrets=$result}" "$tmp/gh/jobs.$id"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    num wid "${key:-$name}"
    num suite "$name@$sha"
    printf -v item '{"id":%s,"run_attempt":1,"name":"%s","workflow_id":%s,"path":"%s","head_sha":"%s","head_branch":"main","event":"%s","status":"%s","conclusion":%s,"check_suite_id":%s,"created_at":"2026-12-25T10:%02d:00Z"}' \
      "$id" "$name" "$wid" "${path:-.github/workflows/$name.yml}" "$sha" \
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
# workflows spec ...: the repository's workflows, name[:state] (the state defaults to active), and
# their files, all in the commit under test (files_at changes that).
workflows() {
  local spec name state wid item items=() names=()
  for spec in "$@"; do
    IFS=: read -r name state <<< "$spec"
    num wid "$name"
    printf -v item '{"id":%s,"name":"%s","path":".github/workflows/%s.yml","state":"%s"}' \
      "$wid" "$name" "$name" "${state:-active}"
    items+=("$item")
    names+=("$name")
  done
  local IFS=,
  printf '{"total_count":%s,"workflows":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/workflows.1"
  files_at ${names[@]+"${names[@]}"}
}
# files_at name ...: the workflow files in the commit under test (.github/workflows/<name>.yml).
files_at() {
  local name item items=()
  for name in "$@"; do
    printf -v item '{"name":"%s.yml","path":".github/workflows/%s.yml","type":"file"}' "$name" "$name"
    items+=("$item")
  done
  local IFS=,
  printf '[%s]\n' "${items[*]}" > "$tmp/gh/contents.1"
}
# scans spec ...: the full-history security runs (weekly and manual), newest first. A spec is
# event:status:conclusion:sha[:jobs]; the jobs default to a secrets job with the run's result.
scans() {
  local spec event status conclusion sha jobs wid id item i=0 items=()
  num wid security
  for spec in "$@"; do
    IFS=: read -r event status conclusion sha jobs <<< "$spec"
    i=$((i + 1))
    num id "scan:$event@$sha:$i"
    jobs_of "${jobs:-secrets=$conclusion}" "$tmp/gh/jobs.$id"
    [ "$conclusion" = null ] || conclusion="\"$conclusion\""
    printf -v item '{"id":%s,"run_attempt":1,"name":"security","workflow_id":%s,"path":".github/workflows/security.yml","head_sha":"%s","head_branch":"main","event":"%s","status":"%s","conclusion":%s,"created_at":"2026-12-25T11:%02d:00Z"}' \
      "$id" "$wid" "$sha" "$event" "$status" "$conclusion" $((59 - i))
    items+=("$item")
  done
  local IFS=,
  printf '{"total_count":%s,"workflow_runs":[%s]}\n' "${#items[@]}" "${items[*]}" > "$tmp/gh/scans.1"
}
# status N state total_count: the Nth answer for the combined commit status.
status() { printf '{"state":"%s","total_count":%s}\n' "$2" "$3" > "$tmp/gh/status.$1"; }

# A fresh scenario: A is the head of main and every check on it has passed.
scenario() {
  rm -rf "$tmp/gh" && mkdir -p "$tmp/gh"
  history "$Q" "$P" "$A" "$B" "$C"
  workflows E2E security backend Frontend backend-soak deploy-tools backend-nightly deploy
  scans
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

# --- gate: a workflow that is turned off (round 3) -------------------------------------------
# Turning a workflow off (Actions UI or API, no commit) never hides its runs: a failed run on the
# commit, or on the earlier commit the gate would take, still blocks. One that did not run on the
# commit cannot vouch for it, so the gate fails at once and names it.
scenario
workflows E2E security backend:disabled_manually Frontend backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success backend:completed:failure
checks 1 Playwright:completed:success "test:completed:failure:backend@$A"
gate
expect_exit "a turned-off workflow's failed run on the commit" 1
expect_in_stdout "a turned-off workflow's failed run on the commit" "workflow backend: failure"
expect_in_stdout "a turned-off workflow's failed run on the commit" "check test: failure"
expect_no_output "a turned-off workflow's failed run on the commit" "deploy"

scenario
workflows E2E security backend:disabled_manually Frontend backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "a turned-off workflow's failed earlier run" 1
expect_in_stdout "a turned-off workflow's failed earlier run" "workflow backend: failure on the earlier commit $P"

scenario
workflows E2E security backend:disabled_manually Frontend backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P"
gate
expect_exit "a turned-off workflow that did not run on the commit" 1
expect_in_stdout "a turned-off workflow that did not run on the commit" "workflow backend: turned off (disabled_manually)"
expect_no_output "a turned-off workflow that did not run on the commit" "deploy"

scenario
workflows E2E security backend:disabled_manually Frontend backend-soak deploy-tools backend-nightly deploy
gate
expect_exit "a turned-off workflow whose run on the commit passed" 0
expect_output "a turned-off workflow whose run on the commit passed" "deploy=true"

scenario
workflows E2E security:disabled_manually backend Frontend backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success "security:completed:success:$P" backend:completed:success
gate
expect_exit "security turned off" 1
expect_in_stdout "security turned off" "workflow security: turned off (disabled_manually)"
[ "$(polls)" = 0 ] || fail "security turned off: polled $(polls) times, expected 0 (it will never run)"

# One with no push run in the window is not checked, and the log says it is turned off.
scenario
workflows E2E security backend Frontend backend-soak deploy-tools:disabled_manually backend-nightly deploy
gate
expect_exit "a turned-off workflow without runs" 0
grep -qF "deploy-tools (turned off: disabled_manually)" <<< "$(grep "^Not checked" "$tmp/out" || true)" ||
  { show; fail "a turned-off workflow without runs: not listed as turned off"; }

# --- gate: a workflow file that is gone (round 3) --------------------------------------------
# GitHub keeps listing a workflow as "active" after its file is deleted, and a renamed file is a
# new workflow. What counts is whether the file is in the commit: if not, the workflow can never
# run again, and its earlier runs do not count.
scenario
files_at E2E security backend Frontend deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success "backend-soak:completed:failure:$P"
gate
expect_exit "a deleted workflow file, still listed as active" 0
expect_output "a deleted workflow file, still listed as active" "deploy=true"
expect_in_stdout "a deleted workflow file, still listed as active" "backend-soak (.github/workflows/backend-soak.yml)"

scenario
files_at E2E security backend Frontend-ci backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success \
  "Frontend:completed:success:$A:.github/workflows/Frontend-ci.yml:push:Frontend-ci" \
  "Frontend:completed:failure:$P"
gate
expect_exit "a renamed workflow file" 0
expect_output "a renamed workflow file" "deploy=true"

# The file being there is what counts: an earlier failure of a workflow that still exists blocks.
scenario
files_at E2E security backend Frontend-ci backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success \
  "Frontend:completed:failure:$P:.github/workflows/Frontend-ci.yml:push:Frontend-ci"
gate
expect_exit "an earlier failure under the new file name" 1

scenario
rm "$tmp/gh/contents.1"
gate
[ "$code" != 0 ] || fail "the workflow files cannot be read: exit 0"
expect_no_output "the workflow files cannot be read" "deploy"

# --- gate: a push GitHub skipped ([skip ci], round 3) ----------------------------------------
# A push with [skip ci] (or [ci skip], [no ci], [skip actions], [actions skip], a skip-checks:
# true trailer) starts no workflow. An earlier run before it never saw its code, so it cannot
# vouch for the commit.
history "$Q" "$P" "$X" "$A" "$B" "$C"
for skip in "[skip ci]" "[ci skip]" "[no ci]" "[skip actions]" "[actions skip]" "[SKIP CI]" \
  $'Tidy up\n\nskip-checks: true' $'Tidy up\n\nskip-checks:true'; do
  scenario
  history "$Q" "$P" "$X" "$A" "$B" "$C"
  message "$X" "Change the booking rules $skip"
  runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P"
  gate
  expect_exit "a skipped push after the earlier run ($skip)" 1
  expect_in_stdout "a skipped push after the earlier run ($skip)" "workflow backend: its newest run is on the earlier commit $P, but GitHub skipped the push of $X"
  expect_no_output "a skipped push after the earlier run ($skip)" "deploy"
done

scenario
history "$Q" "$X" "$P" "$A" "$B" "$C"
message "$X" "Docs [skip ci]"
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P"
gate
expect_exit "a skipped push before the earlier run" 0
expect_output "a skipped push before the earlier run" "deploy=true"

# Every page of the compare is read: here the skipped commit is on the second.
scenario
history "$Q" "$P" "$B" "$C" "$X" "$A"
message "$X" "Rename things [skip ci]"
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P"
gate
expect_exit "a skipped push on the compare's second page" 1

# A push that ran (it has an E2E or security run) was not skipped, whatever its message says.
scenario
history "$Q" "$P" "$X" "$A" "$B" "$C"
message "$A" "Explain why we never use [skip ci] on main"
runs 1 E2E:completed:success security:completed:success "backend:completed:success:$P"
gate
expect_exit "the commit's own message mentions [skip ci]" 0
expect_output "the commit's own message mentions [skip ci]" "deploy=true"

scenario
history "$Q" "$P" "$X" "$A" "$B" "$C"
message "$X" "Document [skip ci]"
runs 1 E2E:completed:success security:completed:success "E2E:completed:success:$X" "security:completed:success:$X" \
  "backend:completed:success:$P"
gate
expect_exit "an earlier push that mentions [skip ci] but ran" 0
expect_output "an earlier push that mentions [skip ci] but ran" "deploy=true"

# --- gate: security's secrets scan covers only its own push (round 3) ------------------------
# On a push, the secrets job scans only that push's commits, so a secret found on an earlier
# commit is not found again on a later one. An earlier security push run whose secrets job did
# not pass (failed, or cancelled or stopped before it scanned), or a push GitHub skipped,
# blocks until a full-history scan (weekly or manual) on the commit or before it passes.
scenario
runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P"
gate
expect_exit "an earlier failed secrets scan" 1
expect_in_stdout "an earlier failed secrets scan" "security: the secrets scan of the earlier commit $P ended failure"
expect_no_output "an earlier failed secrets scan" "deploy"

scenario
runs 1 E2E:completed:success security:completed:success "security:completed:cancelled:$P"
gate
expect_exit "an earlier secrets scan that was cancelled" 1
expect_in_stdout "an earlier secrets scan that was cancelled" "security: the secrets scan of the earlier commit $P ended cancelled"

scenario
runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P::::secrets=success,images (api)=failure"
gate
expect_exit "an earlier security failure outside the secrets job" 0
expect_output "an earlier security failure outside the secrets job" "deploy=true"

scenario
runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P::::images (api)=cancelled"
gate
expect_exit "an earlier security run without a secrets job" 1

scenario
runs 1 E2E:completed:success security:completed:success "security:completed:success:$P" "security:completed:failure:$Q"
gate
expect_exit "an older failed secrets scan behind a passed one" 1
expect_in_stdout "an older failed secrets scan behind a passed one" "the secrets scan of the earlier commit $Q ended failure"

scenario
runs 1 E2E:completed:success security:completed:success "security:completed:failure:$X"
gate
expect_exit "a failed secrets scan outside the history" 0

scenario
runs 1 E2E:completed:success security:completed:success "security:in_progress:null:$P"
runs 2 E2E:completed:success security:completed:success "security:completed:success:$P"
gate
expect_exit "waits for an earlier secrets scan" 0
expect_output "waits for an earlier secrets scan" "deploy=true"
[ "$(polls)" = 1 ] || fail "waits for an earlier secrets scan: polled $(polls) times, expected 1"

# A full-history scan that passed on the commit or after the gap covers it; one before it does not.
for scan in "schedule:completed:success:$A" "workflow_dispatch:completed:success:$A" \
  "schedule:completed:failure:$A:secrets=success,images (api)=failure"; do
  scenario
  runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P"
  scans "$scan"
  gate
  expect_exit "a later full scan covers an earlier failure ($scan)" 0
  expect_output "a later full scan covers an earlier failure ($scan)" "deploy=true"
done

for scan in "schedule:completed:success:$Q" "schedule:completed:failure:$A" "schedule:in_progress:null:$A" \
  "schedule:completed:success:$X"; do
  scenario
  runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P"
  scans "$scan"
  gate
  expect_exit "a full scan that does not cover it ($scan)" 1
done

scenario
history "$Q" "$P" "$X" "$A" "$B" "$C"
message "$X" "Quick fix [skip ci]"
runs 1 E2E:completed:success security:completed:success "security:completed:success:$P"
gate
expect_exit "a skipped push was never scanned for secrets" 1
expect_in_stdout "a skipped push was never scanned for secrets" "security: GitHub skipped the push of $X"

scenario
history "$Q" "$P" "$X" "$A" "$B" "$C"
message "$X" "Quick fix [skip ci]"
runs 1 E2E:completed:success security:completed:success "security:completed:success:$P"
scans "workflow_dispatch:completed:success:$A"
gate
expect_exit "a manual full scan covers a skipped push" 0

# Earlier security runs that all passed cost one compare (back to the oldest) and no jobs reads.
scenario
runs 1 E2E:completed:success security:completed:success "security:completed:success:$P" "security:completed:success:$Q"
gate
expect_exit "earlier passed security runs" 0
[ "$(calls_to "compare/")" = 1 ] || fail "earlier passed security runs: $(calls_to "compare/") compares, expected 1"
[ "$(calls_to "compare/$Q...")" = 1 ] || fail "earlier passed security runs: did not compare from the oldest"
[ "$(calls_to "/jobs")" = 0 ] || fail "earlier passed security runs: read jobs"
[ "$(calls_to "actions/workflows/")" = 0 ] || fail "earlier passed security runs: looked for full scans"

# An answer that cannot be read fails the gate; it never counts as covered.
scenario
runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P"
rm -f "$tmp/gh"/jobs.*
gate
[ "$code" != 0 ] || fail "the jobs of a run cannot be read: exit 0"
expect_no_output "the jobs of a run cannot be read" "deploy"

scenario
runs 1 E2E:completed:success security:completed:success "security:completed:failure:$P"
rm "$tmp/gh/scans.1"
gate
[ "$code" != 0 ] || fail "the full scans cannot be read: exit 0"
expect_no_output "the full scans cannot be read" "deploy"

# --- gate: skip ------------------------------------------------------------------------------
scenario
gate EVENT=workflow_dispatch SKIP_GATE=true
expect_exit "skip_gate" 0
expect_output "skip_gate" "deploy=true"
expect_output "skip_gate" "gate_skipped=true"
expect_output "skip_gate" "sha=$A"
[ "$(calls_to "actions/")" = 0 ] || fail "skip_gate: read the checks"
[ "$(calls_to "contents/")" = 0 ] || fail "skip_gate: read the workflow files"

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
[ "$(calls_to "contents/")" = 0 ] || fail "not the head at the start: read the workflow files"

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
# E2E, backend, Frontend, backend-soak and deploy-tools cancel the older commit's runs when a
# newer commit is pushed (security's push runs are never cancelled, but one may be cancelled by
# hand). That commit was superseded, not broken: no red run, no "check failed".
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
[ "$calls" = 20 ] || { cat "$tmp/gh/calls" >&2; fail "API budget: $calls API calls, expected 20 (head, workflows, workflow files, one compare, then 4 polls of 4)"; }
[ "$(calls_to "contents/")" = 1 ] || fail "API budget: read the workflow files $(calls_to "contents/") times"
# Every page of a compare: the commits after the earlier run, with their messages.
[ "$(grep -F "compare/" "$tmp/gh/calls" | grep -cF -- "--paginate" || true)" = 1 ] ||
  fail "API budget: the compare is not paginated"
[ "$(calls_to "/jobs")" = 0 ] || fail "API budget: read the jobs of a run although every security run passed"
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

# A workflow missing from the workflows list still counts.
scenario
workflows E2E security
files_at E2E security backend Frontend backend-soak deploy-tools backend-nightly deploy
runs 1 E2E:completed:success security:completed:success "backend:completed:failure:$P"
gate
expect_exit "a workflow missing from the list" 1

scenario
workflows
files_at E2E security backend Frontend backend-soak deploy-tools backend-nightly deploy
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
# Precise advice (round 3): wait for the newest commit's own run; a manual run only if that one
# ends cancelled. A second run for the same commit would replace it in deploy-production.
expect_in_stdout "deploy job, main moved" "Start a manual run only if that run ends cancelled"
grep -qF "Do not start a manual run while that run is still going" "$tmp/summary" ||
  fail "deploy job, main moved: the summary does not say to wait"
if grep -qiF "is not live" "$tmp/out" "$tmp/summary"; then fail "deploy job, main moved: still says to act when the newest commit is not live"; fi

scenario
main_at 1 "$B"
current GITHUB_STEP_SUMMARY=
expect_exit "deploy job, main moved, no step summary" 1
expect_output "deploy job, main moved, no step summary" "current=false"

[ "$failures" -eq 0 ] || { echo "deploy gate: $failures failure(s)" >&2; exit 1; }
echo "deploy gate: all cases passed"
