#!/usr/bin/env bash
# Regression tests for install-deploy-tools.sh, which installs the deploy job's Firebase CLI. A
# fake npm builds a small node_modules tree whose `firebase` leaves a marker when it runs, so the
# tests can prove the install step runs no package code. Needs node. Run by the actionlint job in
# security.yml; locally: bash .github/scripts/test-install-deploy-tools.sh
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

pinned="$(node -p 'require(process.argv[1]).dependencies["firebase-tools"]' "$script_dir/../deploy-tools/package.json")"

mkdir -p "$tmp/bin"
# npm ci: logs its arguments, then installs firebase-tools at FAKE_VERSION (default: the pin).
# FAKE_NPM_FAIL=1 makes it fail like a lockfile npm ci refuses; FAKE_NO_BIN=1 links no command.
cat > "$tmp/bin/npm" <<'NPM'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$FAKE_LOG"
[ -z "${FAKE_NPM_FAIL-}" ] || { echo "npm ERR! lockfile does not match" >&2; exit 1; }
[ -f package-lock.json ] && [ -f package.json ] && [ -f .npmrc ] || { echo "fake npm: files missing" >&2; exit 1; }
mkdir -p node_modules/firebase-tools/lib/bin node_modules/.bin
printf '{"name":"firebase-tools","version":"%s","bin":{"firebase":"lib/bin/firebase.js"}}\n' \
  "$FAKE_VERSION" > node_modules/firebase-tools/package.json
# The CLI: package code that leaves a marker whenever it runs.
printf '#!/bin/sh\ntouch "%s"\necho "%s"\n' "$FAKE_MARKER" "$FAKE_VERSION" > node_modules/.bin/firebase
chmod +x node_modules/.bin/firebase
[ -z "${FAKE_NO_BIN-}" ] || rm node_modules/.bin/firebase
NPM
chmod +x "$tmp/bin/npm"

# run_install [VAR=value ...]
run_install() {
  rm -rf "$tmp/runner" && mkdir -p "$tmp/runner"
  : > "$tmp/path" && : > "$tmp/npm.log" && rm -f "$tmp/ran"
  set +e
  env -i PATH="$tmp/bin:$PATH" HOME="$tmp" RUNNER_TEMP="$tmp/runner" GITHUB_PATH="$tmp/path" \
    FAKE_LOG="$tmp/npm.log" FAKE_MARKER="$tmp/ran" FAKE_VERSION="$pinned" \
    "$@" bash "$script_dir/install-deploy-tools.sh" > "$tmp/out" 2>&1
  code=$?
  set -e
}
show() { cat "$tmp/out" >&2; }

# --- installs --------------------------------------------------------------------------------
run_install
if [ "$code" != 0 ]; then
  show
  fail "install: exit $code, expected 0"
fi
grep -qxF "$tmp/runner/deploy-tools/node_modules/.bin" "$tmp/path" || fail "install: firebase not put on PATH"
grep -qE '(^| )ci( |$)' "$tmp/npm.log" || fail "install: not npm ci (lockfile only)"
grep -qE '(^| )--ignore-scripts( |$)' "$tmp/npm.log" || fail "install: install scripts not off"
grep -qF "$pinned" "$tmp/out" || fail "install: the installed version is not reported"
# The deploy job has id-token: write, so any package code run here could ask for a token. The
# version is read from package metadata; the CLI itself first runs in deploy.sh.
[ ! -e "$tmp/ran" ] || fail "install: ran the Firebase CLI (package code) during the install step"

# --- refuses ---------------------------------------------------------------------------------
run_install FAKE_VERSION=0.0.1
[ "$code" != 0 ] || fail "another version than the pin: exit 0"
grep -qF "::error::" "$tmp/out" || fail "another version than the pin: no error"
[ ! -s "$tmp/path" ] || fail "another version than the pin: firebase put on PATH"
[ ! -e "$tmp/ran" ] || fail "another version than the pin: ran the CLI"

run_install FAKE_NO_BIN=1
[ "$code" != 0 ] || fail "no firebase command: exit 0"
[ ! -s "$tmp/path" ] || fail "no firebase command: put on PATH"

run_install FAKE_NPM_FAIL=1
[ "$code" != 0 ] || fail "npm ci fails: exit 0"
[ ! -s "$tmp/path" ] || fail "npm ci fails: firebase put on PATH"

[ "$failures" -eq 0 ] || { echo "install-deploy-tools: $failures failure(s)" >&2; exit 1; }
echo "install-deploy-tools: all cases passed"
