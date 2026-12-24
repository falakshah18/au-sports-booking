#!/usr/bin/env bash
# Decides whether a manual deploy may skip the wait for tests (deploy.yml, input skip_gate).
# Skipping ships code that may not have been tested, so it is allowed only:
#   - on a manual run (workflow_dispatch) from main,
#   - for the repository owner, or a login listed in the repository variable
#     DEPLOY_SKIP_GATE_USERS (only an admin can change it), checked against the person who
#     started or re-ran the run (github.triggering_actor),
#   - with a typed reason: 15 to 200 characters of plain ASCII on one line, no ` < or >.
# An allowed request is logged as a warning on the run and in the job summary, with who and why.
# Tests: test-skip-gate.sh. Docs: docs/07-operations/ci-cd.md#run-a-deploy-by-hand.
#
# Environment: EVENT, REF, TRIGGERING_ACTOR, REPO_OWNER, SKIP_GATE_USERS (comma or space
# separated), SKIP_GATE_REASON, GITHUB_STEP_SUMMARY (optional). Exit 0 = allowed, 1 = refused.
set -euo pipefail
# Byte-wise character classes, so the reason check means the same on every machine.
export LC_ALL=C

# Escapes a workflow command message: % CR LF would otherwise end it or start a new command.
escape() {
  local text="${1//%/%25}"
  text="${text//$'\r'/%0D}"
  printf '%s' "${text//$'\n'/%0A}"
}

refuse() {
  printf '::error title=Deploy gate not skipped::%s\n' "$(escape "$1")"
  exit 1
}

if [ "${EVENT-}" != "workflow_dispatch" ]; then
  refuse "Only a manual run (Run workflow) can skip the gate, not a ${EVENT:-unknown} event."
fi
if [ "${REF-}" != "refs/heads/main" ]; then
  refuse "Skipping the gate needs a run from main, not ${REF:-an unknown ref}."
fi

actor="${TRIGGERING_ACTOR-}"
# A person's login (letters, digits, single hyphens, at most 39): an app or bot such as
# dependabot[bot] cannot skip the gate, even if listed.
login='^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$'
if ! [[ "$actor" =~ $login ]] || [ "${#actor}" -gt 39 ]; then
  refuse "Only a person can skip the gate, not ${actor:-an unknown user}."
fi
allowed=false
users=()
list="${REPO_OWNER-} ${SKIP_GATE_USERS-}"
# One per line in the variable works too: read stops at the first newline.
IFS=', ' read -r -a users <<< "${list//[$'\r\n\t']/ }"
for user in "${users[@]}"; do
  if [ -n "$user" ] && [ -n "$actor" ] && [ "${user,,}" = "${actor,,}" ]; then
    allowed=true
  fi
done
if [ "$allowed" != true ]; then
  refuse "${actor:-This user} may not skip the gate. Only the repository owner and the logins in the repository variable DEPLOY_SKIP_GATE_USERS may. Run the deploy without skip_gate."
fi

reason="${SKIP_GATE_REASON-}"
reason="${reason#"${reason%%[![:space:]]*}"}"
reason="${reason%"${reason##*[![:space:]]}"}"
not_printable='[^ -~]'
if [ "${#reason}" -lt 15 ] || [ "${#reason}" -gt 200 ] ||
  [[ "$reason" =~ $not_printable ]] || [[ "$reason" == *[\`\<\>]* ]]; then
  refuse "Say why the tests cannot wait in skip_gate_reason: 15 to 200 characters of plain text on one line, without \` < or >."
fi

printf '::warning title=Deploy gate skipped::%s\n' "$(escape "${actor} skipped the test gate: ${reason}")"
if [ -n "${GITHUB_STEP_SUMMARY-}" ]; then
  {
    echo "### Deploy gate skipped"
    echo
    echo "- **By:** ${actor}"
    echo "- **Reason:** ${reason}"
    echo
    echo "This deploy did not wait for the tests of its commit."
  } >> "$GITHUB_STEP_SUMMARY"
fi
