#!/usr/bin/env bash
# Every file that decides what the deploy job runs, or who may skip its test gate, must have an
# owner in .github/CODEOWNERS, so a change to it asks for the owner's review once the branch
# ruleset is on. Run by the actionlint job in security.yml; locally:
# bash .github/scripts/test-codeowners.sh
#
# Matches the way this CODEOWNERS is written: every active pattern starts with /, and ends with /
# for a folder. The last matching line wins, as on GitHub.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
codeowners="$root/.github/CODEOWNERS"

owner_of() {
  local path="/$1" pattern owners found=""
  while read -r pattern owners; do
    case "$pattern" in "" | \#*) continue ;; esac
    if [ "$pattern" = "$path" ] || { [ "${pattern%/}" != "$pattern" ] && [ "${path#"$pattern"}" != "$path" ]; }; then
      found="$owners"
    fi
  done < <(tr -d '\r' < "$codeowners")
  printf '%s' "$found"
}

failures=0
check() {
  local owner
  owner="$(owner_of "$1")"
  if [ -z "$owner" ]; then
    echo "FAIL: /$1 has no owner in .github/CODEOWNERS" >&2
    failures=$((failures + 1))
  fi
}

check .github/CODEOWNERS
check .github/workflows/deploy.yml
check .github/workflows/deploy-tools.yml
check .github/workflows/security.yml
while IFS= read -r file; do
  check "${file#"$root"/}"
done < <(find "$root/.github/deploy-tools" "$root/.github/scripts" "$root/deploy/gcp" -type f | sort)

# The matcher itself: a path no line names has no owner.
[ -z "$(owner_of frontend/src/main.tsx)" ] || { echo "FAIL: the matcher gave frontend/ an owner" >&2; exit 1; }

[ "$failures" -eq 0 ] || exit 1
echo "CODEOWNERS: every deploy file has an owner"
