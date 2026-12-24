#!/usr/bin/env bash
# Regression tests for check-skip-gate.sh, the check deploy.yml runs before it skips the wait for
# tests. Run by the actionlint job in security.yml; locally: bash .github/scripts/test-skip-gate.sh
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

valid_reason="Sign-in is down; the E2E runner is stuck on #360"

# Runs the check with a valid request, then the given VAR=value overrides.
run_check() {
  : > "$tmp/summary"
  env -i PATH="$PATH" \
    EVENT=workflow_dispatch REF=refs/heads/main \
    TRIGGERING_ACTOR=owner-login REPO_OWNER=owner-login SKIP_GATE_USERS="" \
    SKIP_GATE_REASON="$valid_reason" GITHUB_STEP_SUMMARY="$tmp/summary" \
    "$@" bash "$script_dir/check-skip-gate.sh" > "$tmp/out" 2> "$tmp/err"
}

expect_allowed() {
  local name="$1"
  shift
  if ! run_check "$@"; then
    cat "$tmp/out" "$tmp/err" >&2
    fail "$name: refused, should be allowed"
  fi
  grep -q '^::warning title=Deploy gate skipped::' "$tmp/out" ||
    fail "$name: no warning annotation"
  grep -q 'Deploy gate skipped' "$tmp/summary" || fail "$name: nothing in the job summary"
}

expect_refused() {
  local name="$1"
  shift
  if run_check "$@"; then
    cat "$tmp/out" >&2
    fail "$name: allowed, should be refused"
  fi
  grep -q '^::error' "$tmp/out" || fail "$name: no error annotation"
  # A refused request writes no annotation but the error, and nothing to the summary.
  if grep -v '^::error' "$tmp/out" | grep -q '^::'; then
    fail "$name: printed another workflow command"
  fi
  [ ! -s "$tmp/summary" ] || fail "$name: wrote to the job summary"
}

# --- allowed ---------------------------------------------------------------------------------
expect_allowed "repository owner with a reason"
grep -qF "$valid_reason" "$tmp/out" || fail "the reason is not in the annotation"
grep -qF "$valid_reason" "$tmp/summary" || fail "the reason is not in the summary"
grep -qF "owner-login" "$tmp/summary" || fail "who skipped is not in the summary"

expect_allowed "owner, different case" TRIGGERING_ACTOR=Owner-Login
expect_allowed "listed user" TRIGGERING_ACTOR=alice-dev SKIP_GATE_USERS="alice-dev"
expect_allowed "listed user, comma and space separated, any case" \
  TRIGGERING_ACTOR=bob SKIP_GATE_USERS=" Alice-Dev, BOB ,carol"
expect_allowed "listed user, one login per line" \
  TRIGGERING_ACTOR=bob SKIP_GATE_USERS="$(printf 'alice-dev\r\nbob\n')"
expect_allowed "colons in the reason stay text" SKIP_GATE_REASON="rollback ::error:: seen in logs"
login39="$(printf 'a%.0s' {1..39})"
expect_allowed "39-character login" TRIGGERING_ACTOR="$login39" REPO_OWNER="$login39"
expect_allowed "reason of exactly 15 characters" SKIP_GATE_REASON="123456789012345"
expect_allowed "reason of exactly 200 characters" SKIP_GATE_REASON="$(printf 'a%.0s' {1..200})"
expect_allowed "spaces around the reason are trimmed" SKIP_GATE_REASON="   $valid_reason   "
grep -qF "skipped the test gate: $valid_reason" "$tmp/out" || fail "the reason was not trimmed"

# % starts an escape in a workflow command, so it is sent as %25.
expect_allowed "percent sign" SKIP_GATE_REASON="50% of sign-ins fail since 10:00"
grep -qF ': 50%25 of sign-ins fail since 10:00' "$tmp/out" || fail "% was not escaped"
expect_allowed "an encoded newline stays text" SKIP_GATE_REASON="hotfix %0A::add-mask::x for #361"
grep -qF '%250A::add-mask::x' "$tmp/out" || fail "%0A was not escaped"

# --- refused: event and branch ---------------------------------------------------------------
expect_refused "not a manual run" EVENT=workflow_run
expect_refused "manual run from another branch" REF=refs/heads/feature
expect_refused "manual run from a tag" REF=refs/tags/v1

# --- refused: who ----------------------------------------------------------------------------
expect_refused "not the owner, no list" TRIGGERING_ACTOR=mallory
expect_refused "not on the list" TRIGGERING_ACTOR=mallory SKIP_GATE_USERS="alice-dev,bob"
expect_refused "prefix of a listed login" TRIGGERING_ACTOR=alice SKIP_GATE_USERS="alice-dev"
expect_refused "suffix of a listed login" TRIGGERING_ACTOR=lice-dev SKIP_GATE_USERS="alice-dev"
expect_refused "a wildcard in the list is not a wildcard" TRIGGERING_ACTOR=mallory SKIP_GATE_USERS="*"
expect_refused "a pattern in the list is not a pattern" TRIGGERING_ACTOR=mallory SKIP_GATE_USERS="m*"
expect_refused "actor naming two logins" TRIGGERING_ACTOR="mallory,alice" SKIP_GATE_USERS="alice"
expect_refused "actor with a space" TRIGGERING_ACTOR="mallory alice" SKIP_GATE_USERS="alice"
expect_refused "empty actor" TRIGGERING_ACTOR=""
expect_refused "empty actor, list with an empty entry" TRIGGERING_ACTOR="" SKIP_GATE_USERS="alice,,bob"
expect_refused "no owner and no list" TRIGGERING_ACTOR=owner-login REPO_OWNER=""
expect_refused "a bot" TRIGGERING_ACTOR="dependabot[bot]" SKIP_GATE_USERS="dependabot[bot]"
expect_refused "40-character login" TRIGGERING_ACTOR="${login39}b" REPO_OWNER="${login39}b"
expect_refused "login with a double hyphen" TRIGGERING_ACTOR="a--b" SKIP_GATE_USERS="a--b"
expect_refused "login ending in a hyphen" TRIGGERING_ACTOR="alice-" SKIP_GATE_USERS="alice-"
# Values echoed in the error cannot start a workflow command of their own.
expect_refused "actor with a newline" TRIGGERING_ACTOR="$(printf 'mallory\n::add-mask::x')"
expect_refused "ref with a newline" REF="$(printf 'refs/heads/x\n::warning::y')"

# --- refused: the reason ---------------------------------------------------------------------
expect_refused "no reason" SKIP_GATE_REASON=""
expect_refused "reason of 14 characters" SKIP_GATE_REASON="12345678901234"
expect_refused "reason of 201 characters" SKIP_GATE_REASON="$(printf 'a%.0s' {1..201})"
expect_refused "only spaces" SKIP_GATE_REASON="                    "
expect_refused "short reason padded with spaces" SKIP_GATE_REASON="   too short    "
expect_refused "a newline that starts a workflow command" \
  SKIP_GATE_REASON="$(printf 'hotfix for the outage\n::set-output name=deploy::true')"
expect_refused "a carriage return" SKIP_GATE_REASON="$(printf 'hotfix for the outage\r::warning::x')"
expect_refused "a tab" SKIP_GATE_REASON="$(printf 'hotfix\tfor the outage now')"
expect_refused "an escape character" SKIP_GATE_REASON="$(printf 'hotfix for the \033[31moutage')"
# shellcheck disable=SC2016 # the backticks are the test input, not a command substitution
expect_refused "a backtick" SKIP_GATE_REASON='hotfix for `rm -rf` outage'
expect_refused "HTML" SKIP_GATE_REASON='<img src=x onerror=alert(1)> outage'
expect_refused "not plain ASCII" SKIP_GATE_REASON="$(printf 'hotfix for the outage \xe2\x80\x8b now')"

echo "skip-gate check: all cases passed"
