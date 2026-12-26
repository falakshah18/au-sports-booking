#!/usr/bin/env bash
# The deploy gate of .github/workflows/deploy.yml. Docs: docs/07-operations/ci-cd.md.
# Tests: test-deploy-gate.sh (a fake gh and sleep; needs jq).
#
#   deploy-gate.sh wait     The gate job. Waits until every push workflow on main has passed for
#                           the commit, then says whether to deploy it.
#                           - E2E and security run on every push, so only their runs on the commit
#                             itself count.
#                           - backend, Frontend, backend-soak and deploy-tools have `paths` filters.
#                             For each, the newest push run on main whose commit is this one or an
#                             earlier commit in its history counts: a commit outside its paths
#                             ships code it last tested on an earlier commit, and a failure there
#                             blocks it. An earlier run vouches for the commit only if no change
#                             after it touches the workflow's push filters (read from its file in
#                             the commit). If one does, the run that should have checked that
#                             change is missing (deleted, the workflow was turned off, or GitHub
#                             skipped the push), and the gate fails and names the file. Runs of a
#                             workflow whose file is not in the commit (deleted, or renamed) do not
#                             count.
#                           - A workflow that runs on pushes to main, is turned off and did not run
#                             on the commit fails the gate; its runs always count.
#                           - Security's secrets job scans only the commits of its own push, along
#                             their first parent. Every push after the oldest earlier security push
#                             run needs a passed scan of its own, so a push whose scan did not pass,
#                             a push with no security run (deleted, or skipped by GitHub) and a
#                             merge commit (the commits it merged are never scanned) block until a
#                             full-history scan passes on or after them.
#                           - Check runs count when they belong to the commit's own push runs or
#                             come from an app other than GitHub Actions; scheduled and manual runs
#                             on the commit (backend-nightly, the weekly security scan) do not.
#                           Only the head of main is ever deployed. If main has moved on, a failed
#                           run or check still fails the gate (exit 1); otherwise, including a run
#                           that a newer push cancelled (E2E, backend, Frontend, backend-soak and
#                           deploy-tools cancel the older commit's runs on main; security's push
#                           runs are never cancelled), it stands down quietly (deploy=false,
#                           exit 0), because the newer commit has its own run.
#     Environment: REPO, EVENT, REF, TESTED_SHA, SKIP_GATE ("true" only after
#     check-skip-gate.sh allowed it), GITHUB_OUTPUT; GATE_POLL_SECONDS (30), GATE_TIMEOUT_SECONDS
#     (2400) and GATE_NOW (the time, in seconds since 1970) for the tests. Outputs: deploy, and
#     with deploy=true also sha and (for a skipped gate) gate_skipped.
#
#   deploy-gate.sh current  The deploy job, first thing once it holds the deploy-production
#                           group: is SHA still the head of main? It may have waited there behind
#                           another deploy or for approval, or be a late "Re-run failed jobs". If
#                           main moved on, it deploys nothing and fails (current=false, exit 1):
#                           a green job in the production environment would make GitHub record a
#                           successful deployment of a commit that was never deployed. The newest
#                           commit's own run deploys main; a manual run is needed only if that run
#                           was cancelled or its gate gave up waiting. It never deploys a commit
#                           other than the one its gate checked, so a reviewer's approval always
#                           covers the commit the run shows.
#     Environment: REPO, SHA, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY (optional). Output: current.
#
#   deploy-gate.sh push-trigger  For the tests: prints how the workflow file on stdin runs on a
#                           push, as the gate reads it (see push_trigger below).
#
# Exit 1 means a check failed or could not vouch for the commit, the 40 minutes ran out, the run
# was started from another branch, or (current) main moved on and nothing was deployed.
set -euo pipefail

main_head() { gh api "repos/$REPO/commits/main" --jq .sha; }

# Prints the notice for a commit that is no longer the head of main.
superseded() {
  echo "::notice::$1 is no longer the head of main ($2). Not deploying it: the newer commit's own deploy run does."
}

# push_trigger: reads a workflow file on stdin and prints how it runs on a push, as JSON:
# {"push": false} when it has no push trigger; {"push": true, "filters": {...}} with the filters
# it has (branches, branches-ignore, tags, tags-ignore, paths, paths-ignore: lists of patterns);
# or {"error": "..."} for YAML this small reader does not follow (anchors, aliases, flow
# mappings, block scalars, a list that does not end on its line, tabs, a top-level line that is
# not a plain key, an event name with other characters than a-z and _). It reads only `on:`. A
# byte-order mark at the start is dropped, as YAML parsers do.
push_trigger() {
  local program
  program="$(cat <<'AWK'
function ltrim(s) { sub(/^[ \t]+/, "", s); return s }
function rtrim(s) { sub(/[ \t]+$/, "", s); return s }
function fail(m) { if (!bad) printf "error\t%s (line %d)\n", m, NR; bad = 1 }
# Nothing but blanks or a comment.
function ends(s) { return s ~ /^[ \t]*(#.*)?$/ }
# scalar(s, stop): one scalar at the start of s, quoted or plain (up to a character in stop or a
# comment), into SV; what follows into REST. 0 if s does not start with a scalar read here.
function scalar(s, stop,   c, i, ch, out) {
  s = ltrim(s)
  c = substr(s, 1, 1)
  if (c == "\"" || c == sq) {
    out = ""
    for (i = 2; i <= length(s); i++) {
      ch = substr(s, i, 1)
      if (c == sq && ch == sq) {
        if (substr(s, i + 1, 1) == sq) { out = out sq; i++; continue }
        SV = out; REST = substr(s, i + 1); return 1
      }
      if (c == "\"" && ch == "\\") {
        i++; ch = substr(s, i, 1)
        if (ch != "\"" && ch != "\\" && ch != "/") return 0
      } else if (c == "\"" && ch == "\"") { SV = out; REST = substr(s, i + 1); return 1 }
      out = out ch
    }
    return 0
  }
  if (c == "" || index("[]{}&*!|>%@`#,?", c) > 0) return 0
  for (i = 1; i <= length(s); i++) {
    ch = substr(s, i, 1)
    if (index(stop, ch) > 0) break
    if (ch == "#" && substr(s, i - 1, 1) ~ /[ \t]/) break
  }
  SV = rtrim(substr(s, 1, i - 1)); REST = substr(s, i)
  return 1
}
# key(s): "key: value" into K and V (the text after the colon). 0 if s is not that.
function key(s,   i, ch) {
  ch = substr(s, 1, 1)
  if (ch == "\"" || ch == sq) {
    if (!scalar(s, "")) return 0
    K = SV; s = ltrim(REST)
    if (substr(s, 1, 1) != ":") return 0
    V = substr(s, 2)
    return V == "" || V ~ /^[ \t]/
  }
  for (i = 1; i <= length(s); i++) {
    ch = substr(s, i, 1)
    if (ch == ":" && (i == length(s) || substr(s, i + 1, 1) ~ /[ \t]/)) {
      K = rtrim(substr(s, 1, i - 1)); V = substr(s, i + 1)
      return K != ""
    }
    if (ch == "#" && i > 1 && substr(s, i - 1, 1) ~ /[ \t]/) return 0
  }
  return 0
}
function item(s) { return s == "-" || s ~ /^-[ \t]/ }
function emit(k, v) {
  if (k == "on") { if (v == "push") print "push" }
  else printf "%s\t%s\n", k, v
}
# list(s, k): the items of a flow list that ends on its line; s starts after the "[".
function list(s, k,   c) {
  s = ltrim(s)
  if (substr(s, 1, 1) != "]") {
    while (1) {
      if (!scalar(s, ",]")) { fail("a list item not read here, in " k); return }
      emit(k, SV)
      s = ltrim(REST); c = substr(s, 1, 1)
      if (c == "]") break
      if (c != ",") { fail("a list that does not end on its line, in " k); return }
      s = ltrim(substr(s, 2))
      if (substr(s, 1, 1) == "]") break
    }
  }
  if (!ends(substr(s, 2))) fail("text after the list, in " k)
}
# value(s, k): the value written after "k:" on its line; 0 if there is none (a block follows).
function value(s, k) {
  s = ltrim(s)
  if (ends(s)) return 0
  if (substr(s, 1, 1) == "[") list(substr(s, 2), k)
  else if (scalar(s, "") && ends(REST)) emit(k, SV)
  else fail("a value not read here, for " k)
  return 1
}
{
  sub(/\r$/, "")
  if (bad || ends($0) || $0 ~ /^---/ || $0 ~ /^\.\.\./) next
  match($0, /^ */); ind = RLENGTH; line = substr($0, ind + 1)
  if (substr(line, 1, 1) == "\t") { if (zone != "") fail("a tab in the indentation"); next }
  if (ind == 0) {
    # Every top-level line is a key of plain characters: anything else (an invisible character
    # before "on", say) would hide the trigger.
    # "on:" followed by a list of events at its own indentation.
    if (zone == "on" && oi <= 0 && item(line)) {
      oi = 0
      if (scalar(substr(line, 2), "") && ends(REST)) emit("on", SV)
      else fail("an event list not read here")
      next
    }
    zone = ""
    if (!key(line) || K !~ /^[A-Za-z0-9_-]+$/) { fail("a top-level line not read here"); next }
    if (K == "on" && !value(V, "on")) { zone = "on"; oi = -1 }
    next
  }
  if (zone == "") next
  if (oi < 0) oi = ind
  if (ind < oi) { fail("indentation not read here"); next }
  if (ind == oi) {
    pz = 0; cur = ""
    if (item(line)) {
      if (scalar(substr(line, 2), "") && ends(REST)) emit("on", SV)
      else fail("an event list not read here")
      next
    }
    if (!key(line) || K !~ /^[a-z_]+$/) { fail("a line not read here, under on:"); next }
    if (K == "push") {
      print "push"
      v = ltrim(V)
      if (ends(v)) { pz = 1; pi = -1 }
      else if (v !~ /^(null|~|\{\})[ \t]*(#.*)?$/) fail("a push value not read here")
    }
    next
  }
  if (!pz) next
  if (pi < 0) pi = ind
  if (ind < pi) { fail("indentation not read here"); next }
  if (ind == pi && !(item(line) && cur != "")) {
    if (!key(line) || K !~ /^(branches|branches-ignore|tags|tags-ignore|paths|paths-ignore)$/) {
      fail("a key under push not read here"); next
    }
    print K
    cur = value(V, K) ? "" : K
    next
  }
  if (item(line) && cur != "") {
    if (scalar(substr(line, 2), "") && ends(REST)) emit(cur, SV)
    else fail("a list item not read here, in " cur)
    next
  }
  fail("a line not read here, under push")
}
AWK
)"
  sed $'1s/^\xef\xbb\xbf//' | awk -v sq="'" "$program" | jq -Rs '
    [split("\n")[] | select(length > 0) | split("\t")] as $lines
    | (first($lines[] | select(.[0] == "error") | .[1:] | join("\t")) // null) as $error
    | if $error then {error: $error}
      elif any($lines[]; .[0] == "push") then
        {push: true, filters: (reduce ($lines[] | select(.[0] != "push")) as $l ({};
          .[$l[0]] += ($l[1:] | if length > 0 then [join("\t")] else [] end)))}
      else {push: false} end'
}

# jq: GitHub's filter patterns (docs: "Filter pattern cheat sheet"). `*` matches anything but /,
# `**` anything, `**/` any directories or none, `?` and `+` repeat the character before them,
# [..] is a character class and a leading ! excludes again what earlier patterns matched. A
# pattern that is not a valid expression counts as matching (and as not excluding).
# on_main: does a push trigger run on pushes to main? first_hit($files): the first changed file
# that starts the workflow on a push, "every push" if it has no paths filter, or null.
# shellcheck disable=SC2016 # jq's own $variables and \( ), not the shell's
filters='
  def glob_re:
    gsub("(?<c>[.^$|(){}\\\\])"; "\\\(.c)")
    | gsub("\\*\\*/"; "\u0001") | gsub("\\*\\*"; "\u0002") | gsub("\\*"; "[^/]*")
    | gsub("\u0001"; "(.*/)?") | gsub("\u0002"; ".*")
    | "^(?:" + . + ")$";
  def matches($patterns): . as $f
    | reduce $patterns[] as $p (false;
        if ($p | startswith("!")) then (if (try ($f | test($p[1:] | glob_re)) catch false) then false else . end)
        else (if (try ($f | test($p | glob_re)) catch true) then true else . end) end);
  def on_main: .push == true and (.filters as $f
    | if $f.branches then ("main" | matches($f.branches))
      elif $f["branches-ignore"] then ("main" | matches($f["branches-ignore"]) | not)
      else ($f.tags == null and $f["tags-ignore"] == null) end);
  def first_hit($files): .filters as $f
    | if $f.paths then (first($files[] | select(matches($f.paths))) // null)
      elif $f["paths-ignore"] then (first($files[] | select(matches($f["paths-ignore"]) | not)) // null)
      else "every push" end;'

mode="${1:-}"

if [ "$mode" = "push-trigger" ]; then
  push_trigger
  exit 0
fi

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
      echo "This job fails on purpose: a green job would make GitHub record a successful deployment of a commit that was not deployed."
      echo
      echo "The newest commit's own deploy run deploys main once its tests pass (its gate can wait up to 40 minutes, then the approval). Do not start a manual run while that run is still going: two deploy runs replace each other in deploy-production, and one of them shows cancelled. Start a manual run (Actions > deploy > Run workflow, branch main) only if that run ended without deploying because it was cancelled, or because its gate gave up waiting (\"Gave up after 40 minutes\"): then start it once the runs that gate was waiting for have finished (if it named E2E or security as not started, push a commit instead: a manual run cannot start them). If its gate failed for another reason, fix what it names instead. Re-running this job deploys nothing."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  echo "::error::Nothing deployed: $SHA is no longer the head of main ($head). The newest commit's own deploy run deploys main after its tests pass. Start a manual run only if that run ends cancelled or its gate gives up waiting."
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
# job together). A workflow with no run on the commit or an earlier one in it, and no change to
# its paths since the oldest of them, is not checked, and the gate says so when it passes.
window=100
# A compare lists at most this many changed files; a longer list cannot be trusted to be whole.
max_files=300
# GitHub starts no push workflow for a push whose head commit's message holds one of its skip
# instructions (docs: "Skipping workflow runs").
skip_re='\[(skip ci|ci skip|no ci|skip actions|actions skip)\]|(^|\n)skip-checks: ?true'
deploy_file=".github/workflows/deploy.yml"
errors="$(mktemp)"
trap 'rm -f "$errors"' EXIT

# Read once: the workflows (their state and names) and the workflow files in the commit. A
# workflow whose file is not in the commit (deleted, or renamed, which makes it a new workflow)
# can never run on it or after it, so its earlier runs do not count. GitHub keeps listing such a
# workflow as active, so its state cannot tell.
workflows="$(gh api --paginate "repos/$REPO/actions/workflows?per_page=100" |
  jq -s '[.[].workflows[]? | {id: (.id | tostring), name, path, state}]')"
files="$(gh api "repos/$REPO/contents/.github/workflows?ref=$sha" \
  --jq '[.[] | select(.type == "file" and (.path | test("\\.ya?ml$"))) | .path]')"

# compare BASE HEAD: how BASE relates to HEAD (cmp_state: ahead or identical when BASE is HEAD or
# earlier in its history), the commits after BASE up to HEAD (cmp_commits), those whose message
# holds a skip instruction (cmp_skips) and the merge commits among them (cmp_merges), and the
# files changed between them (cmp_files, renamed files under both names; cmp_capped is true when
# the list may not be whole: 300 files, or no list at all), and the commits from HEAD back along
# their first parent to BASE (cmp_chain). Asked once per pair, every page. A
# commit that no longer exists (404, after a force push) is "gone". Any other error fails the
# gate. gh reads /dev/null: it is called inside loops that read their own lists from stdin.
declare -A cmp_state=() cmp_commits=() cmp_skips=() cmp_merges=() cmp_files=() cmp_capped=() cmp_chain=()
compare() {
  local key="$1...$2" pages facts
  [ -z "${cmp_state[$key]-}" ] || return 0
  if [ "$1" = "$2" ]; then
    cmp_state[$key]=identical cmp_commits[$key]='[]' cmp_skips[$key]='[]' cmp_merges[$key]='[]'
    cmp_files[$key]='[]' cmp_capped[$key]=false cmp_chain[$key]='[]'
  elif pages="$(gh api --paginate "repos/$REPO/compare/$key?per_page=100" \
    --jq '{status, listed: ((.files | type) == "array"), nfiles: (.files // [] | length), files: [.files[]? | .filename, (.previous_filename // empty)],
           commits: [.commits[]? | {sha, message: (.commit.message // ""), parents: [.parents[]?.sha]}]}' \
    < /dev/null 2> "$errors")"; then
    # Checked by hand: compare also runs inside conditions, where set -e does not apply.
    facts="$(jq -rcs --arg re "$skip_re" --argjson max "$max_files" --arg head "$2" '
      (.[0].status // "unknown"),
      ([.[].commits[].sha] | tojson),
      ([.[].commits[] | select(.message | test($re; "i")) | .sha] | tojson),
      ([.[].commits[] | select(.parents | length > 1) | .sha] | tojson),
      ([.[].files[]] | unique | tojson),
      (([.[].nfiles] | max // 0) >= $max or (.[0].listed | not) and ([.[].commits[]] | length) > 0),
      ((reduce .[].commits[] as $c ({}; .[$c.sha] = ($c.parents[0] // null))) as $first
       | [$head | select($first | has($head)) | recurse($first[.] | select(. != null) | . as $s | select($first | has($s)))] | tojson)' \
      <<< "$pages")" || { echo "::error::Could not read the compare of $1 with $2, so $sha is not deployed."; exit 1; }
    { read -r "cmp_state[$key]"; read -r "cmp_commits[$key]"; read -r "cmp_skips[$key]"
      read -r "cmp_merges[$key]"; read -r "cmp_files[$key]"; read -r "cmp_capped[$key]"
      read -r "cmp_chain[$key]"; } <<< "$facts"
  elif grep -qF '(HTTP 404)' "$errors"; then
    cmp_state[$key]=gone cmp_commits[$key]='[]' cmp_skips[$key]='[]' cmp_merges[$key]='[]'
    cmp_files[$key]='[]' cmp_capped[$key]=true cmp_chain[$key]='[]'
  else
    cat "$errors" >&2
    echo "::error::Could not compare $1 with $2, so $sha is not deployed."
    exit 1
  fi
}
# in_history SHA [HEAD]: is SHA the same as HEAD (default: the tested commit) or earlier in its
# history?
in_history() {
  local head="${2:-$sha}"
  compare "$1" "$head"
  case "${cmp_state[$1...$head]}" in ahead | identical) return 0 ;; *) return 1 ;; esac
}

# read_pushes: sets pushes to the pushes to main, newest first ([{before, after}]: where main was
# before and after each one, from the repository's activity), or to "none" if they cannot be
# read. Read once: only the pushes up to the tested commit matter, and a newer one ends the gate.
pushes=""
read_pushes() {
  [ -z "$pushes" ] || return 0
  if ! pushes="$(gh api "repos/$REPO/activity?ref=refs/heads/main&per_page=100" \
    --jq '[.[] | select((.after | type) == "string" and (.after | test("^0+$") | not)) | {before, after}]' \
    < /dev/null 2> "$errors")"; then
    cat "$errors" >&2
    echo "::warning::Could not read the pushes to main: every commit with a skip instruction and no push run counts as a push GitHub skipped."
    pushes=none
  fi
}
# complete BASE: do the pushes read reach back to BASE (the head of an earlier push)?
complete() {
  [ "$pushes" != none ] && jq -e --arg base "$1" 'any(.[]; .after == $base)' <<< "$pushes" > /dev/null
}

# changed_after BASE: sets changed to the files changed after BASE up to the tested commit (a JSON
# list), or to "unknown". A compare lists at most 300 files; for a longer list, each commit from
# the tested commit back to BASE along the first parent is read on its own (up to 3,000 files
# each; a commit with more, or with no list, is "unknown"). A merge commit's own list is the
# change against its first parent, so it holds what it merged; the commits of a merged branch,
# whose own lists repeat changes main had already made, are left out.
declare -A changed_cache=() commit_files=()
changed_after() {
  local key="$1...$sha" list commit pages
  if [ -z "${changed_cache[$1]-}" ]; then
    compare "$1" "$sha"
    list="${cmp_files[$key]}"
    if [ "${cmp_capped[$key]}" = true ]; then
      list='[]'
      for commit in $(jq -r '.[]' <<< "${cmp_chain[$key]}"); do
        if [ -z "${commit_files[$commit]-}" ]; then
          if ! pages="$(gh api --paginate "repos/$REPO/commits/$commit?per_page=100" \
            --jq '{listed: ((.files | type) == "array"), n: (.files // [] | length), files: [.files[]? | .filename, (.previous_filename // empty)]}' < /dev/null)"; then
            echo "::error::Could not read the files of $commit, so $sha is not deployed."
            exit 1
          fi
          commit_files[$commit]="$(jq -rs 'if ([.[].n] | add // 0) >= 3000 or (.[0].listed | not) then "unknown"
            else [.[].files[]] | unique | tojson end' <<< "$pages")"
        fi
        if [ "${commit_files[$commit]}" = unknown ]; then list=unknown && break; fi
        list="$(jq -c --argjson more "${commit_files[$commit]}" '. + $more | unique' <<< "$list")"
      done
    fi
    changed_cache[$1]="$list"
  fi
  changed="${changed_cache[$1]}"
}

# trigger_of PATH: sets trigger to how the workflow file PATH in the commit runs on a push
# (push_trigger's JSON). Read once per file, and only for a workflow that did not run on the commit.
declare -A triggers=()
trigger_of() {
  local text
  if [ -z "${triggers[$1]-}" ]; then
    if ! text="$(gh api -H "Accept: application/vnd.github.raw+json" "repos/$REPO/contents/$1?ref=$sha" < /dev/null)"; then
      echo "::error::Could not read $1 in $sha, so $sha is not deployed."
      exit 1
    fi
    triggers[$1]="$(push_trigger <<< "$text")"
  fi
  trigger="${triggers[$1]}"
}

# secrets_job RUN_ID ATTEMPT: sets job_result to the conclusion of that run's secrets job
# ("missing" if it has none). Asked once per run attempt.
declare -A secrets_jobs=()
secrets_job() {
  local key="$1/$2" answer
  if [ -z "${secrets_jobs[$key]-}" ]; then
    if ! answer="$(gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" \
      --jq '[.jobs[]? | select(.name == "secrets")] | if length == 0 then "missing" else (.[0].conclusion // .[0].status) end' < /dev/null)"; then
      echo "::error::Could not read the jobs of run $1, so $sha is not deployed."
      exit 1
    fi
    secrets_jobs[$key]="$answer"
  fi
  job_result="${secrets_jobs[$key]}"
}
# find_full_scan WORKFLOW_ID: sets full_scan to the commit of the newest weekly or manual security
# run (they scan the whole history) that is on the tested commit or earlier in its history and
# whose secrets job passed, or to "none". Looked up once, and only when an earlier push was not
# covered.
full_scan=""
find_full_scan() {
  local scheduled manual listing id attempt commit result
  [ -z "$full_scan" ] || return 0
  full_scan=none
  scheduled="$(gh api "repos/$REPO/actions/workflows/$1/runs?branch=main&event=schedule&per_page=20")"
  manual="$(gh api "repos/$REPO/actions/workflows/$1/runs?branch=main&event=workflow_dispatch&per_page=20")"
  listing="$(jq -rs '[.[].workflow_runs[]?
      | select(.status == "completed" and (.event == "schedule" or .event == "workflow_dispatch")
               and (.id | type) == "number" and (.head_sha | type) == "string")]
    | sort_by(.created_at, .id) | reverse | .[]
    | [(.id | tostring), (.run_attempt // 1 | tostring), .head_sha, (.conclusion // "none")] | @tsv' \
    <<< "$scheduled"$'\n'"$manual")"
  while IFS=$'\t' read -r id attempt commit result; do
    [ -n "$id" ] || continue
    in_history "$commit" || continue
    if [ "$result" != success ]; then
      secrets_job "$id" "$attempt"
      [ "$job_result" = success ] || continue
    fi
    full_scan="$commit"
    return 0
  done <<< "$listing"
}
# secrets_gaps: on a push, security's secrets job scans only that push's commits, and only along
# their first parent (gitleaks-action: --first-parent --no-merges), so a secret it found on an
# earlier commit is not found again later. Sets secrets_problems to a line for each commit after
# the oldest earlier security push run in the window (and for the tested commit) that no passed
# secrets scan covers (with no earlier security push run left in the window, the tested commit
# itself, until a full scan on it): an earlier push whose run's secrets job did not pass (failed, or cancelled
# or stopped before it scanned); the head of an earlier push with no security run (GitHub skipped
# the push, or the run was deleted); and a merge commit, whose merged commits no push scan
# reads. A full-history scan that passed covers what is in its history. Sets secrets_waiting for
# earlier security runs still going.
secrets_gaps() {
  local earlier base="" commit key id attempt status result gaps="" line reach=no wid
  secrets_problems="" secrets_waiting=""
  earlier="$(jq -c --arg sha "$sha" '[.workflow_runs[]
      | select(.name == "security" and .event == "push" and .head_branch == "main" and .head_sha != $sha
               and (.id | type) == "number" and (.head_sha | type) == "string")]
    | sort_by(.created_at, .id)' <<< "$window_runs")"
  for commit in $(jq -r '.[].head_sha' <<< "$earlier"); do
    if in_history "$commit"; then base="$commit" && break; fi
  done
  if [ -z "$base" ]; then
    # Security runs on every push, so a window without an earlier one means its runs were
    # deleted (or this is the first push): only a full-history scan on the commit can vouch.
    gaps="$sha"$'\t'"security: no security push run on an earlier commit is left among the newest $window push runs (deleted, or this is the first push), so the gate cannot tell whether earlier pushes were scanned"$'\n'
  else
    key="$base...$sha"
    read_pushes
    if complete "$base"; then reach=yes
    elif [ "$pushes" != none ]; then
      echo "::warning::The pushes read do not reach back to $base: every commit with a skip instruction and no push run counts as a push GitHub skipped."
    fi
    # The heads of the pushes after base, when the pushes read reach back to it. Otherwise: a
    # commit with a skip instruction and no push run, or with an E2E run and no security run.
    gaps+="$(jq -nr --argjson range "${cmp_commits[$key]}" --argjson skips "${cmp_skips[$key]}" \
      --argjson merges "${cmp_merges[$key]}" --argjson ran "$ran" --argjson scanned "$ran_security" \
      --argjson e2e "$ran_e2e" --arg pushes "$pushes" --arg reach "$reach" --arg sha "$sha" '
      (if $reach == "yes" then [$pushes | fromjson | .[].after] else null end) as $heads
      | $range[] | . as $c
      | (($skips | index($c)) != null and ($ran | index($c)) == null) as $skipped
      | if ($merges | index($c)) != null then
          "\($c)\tsecurity: \($c) is a merge commit, and no push scan reads the commits it merged"
        elif $c == $sha or ($scanned | index($c)) != null then empty
        elif $skipped and ($heads == null or ($heads | index($c)) != null) then
          "\($c)\tsecurity: GitHub skipped the push of \($c) (a skip instruction in its message), so no secrets scan covered it"
        elif ($heads != null and ($heads | index($c)) != null) or ($heads == null and ($e2e | index($c)) != null) then
          "\($c)\tsecurity: the push of \($c) has no security run (deleted, or security was turned off then), so no secrets scan covered it"
        else empty end')"$'\n'
    while IFS=$'\t' read -r id attempt commit status result; do
      [ -n "$id" ] || continue
      if [ "$status" != completed ]; then
        secrets_waiting+="workflow security: $status on the earlier commit $commit (its secrets scan covers that push)"$'\n'
        continue
      fi
      [ "$result" != success ] || continue
      secrets_job "$id" "$attempt"
      [ "$job_result" != success ] || continue
      gaps+="$commit"$'\t'"security: the secrets scan of the earlier commit $commit ended $job_result, and later pushes scan only their own commits"$'\n'
    done <<< "$(jq -r --argjson range "${cmp_commits[$key]}" --arg base "$base" '.[]
      | select(.head_sha == $base or (.head_sha as $c | $range | index($c)) != null)
      | [(.id | tostring), (.run_attempt // 1 | tostring), .head_sha, .status, (.conclusion // "none")] | @tsv' <<< "$earlier")"
  fi
  [ -n "$(sed '/^$/d' <<< "$gaps")" ] || return 0
  wid="$(jq -r 'first(.workflow_runs[] | select(.name == "security" and .event == "push") | .workflow_id) // empty' <<< "$window_runs")"
  if [ -n "$wid" ]; then find_full_scan "$wid"; else full_scan=none; fi
  while IFS=$'\t' read -r commit line; do
    [ -n "$commit" ] || continue
    if [ "$full_scan" != none ] && { [ "$full_scan" = "$sha" ] || in_history "$commit" "$full_scan"; }; then
      continue
    fi
    secrets_problems+="$line"$'\n'
  done <<< "$gaps"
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
  # Newest first. The API's filters are checked again; deploy.yml is this workflow. "here": the
  # run is on the commit, or its workflow file is in the commit.
  cands="$(jq -c --argjson own "$always_run" --argjson files "$files" --arg sha "$sha" --arg deploy "$deploy_file" '
    .workflow_runs // error("no workflow_runs in the answer")
    | map(select(.event == "push" and .head_branch == "main" and .path != $deploy
                 and (.id | type) == "number" and (.head_sha | type) == "string"))
    | sort_by(.created_at, .id) | reverse
    | map({key: (.workflow_id // .path // .name | tostring), id, head_sha, name,
           own: ((.name as $n | $own | index($n)) != null),
           here: (.head_sha == $sha or ((.path as $p | $files | index($p)) != null))})' <<< "$window_runs")"
  # Commits with a push run: GitHub did not skip their push. Those with a security or an E2E run.
  ran="$(jq -c '[.[].head_sha] | unique' <<< "$cands")"
  ran_security="$(jq -c '[.[] | select(.name == "security") | .head_sha] | unique' <<< "$cands")"
  ran_e2e="$(jq -c '[.[] | select(.name == "E2E") | .head_sha] | unique' <<< "$cands")"
  # The newest run of each workflow on the commit or, unless it must run on the commit itself or
  # its file is gone, on an earlier commit in its history. Runs on other commits (newer ones, or
  # ones a force push left behind) are skipped. A workflow's state never hides a run.
  picked=()
  while IFS=$'\t' read -r key id run_sha own here; do
    if [ -z "$key" ] || [ -n "${picked[$key]-}" ]; then continue; fi
    if [ "$run_sha" = "$sha" ] || { [ "$own" = any ] && [ "$here" = here ] && in_history "$run_sha"; }; then
      picked[$key]="$id"
    fi
  done <<< "$(jq -r '.[] | [.key, (.id | tostring), .head_sha, (if .own then "own" else "any" end),
                          (if .here then "here" else "gone" end)] | @tsv' <<< "$cands")"
  ids="$(jq -n '$ARGS.positional | map(tonumber)' --args "${picked[@]}")"
  runs="$(jq --argjson ids "$ids" --arg sha "$sha" '
    [.workflow_runs[] | select(.id as $i | ($ids | index($i)) != null)
     | {key: (.workflow_id // .path // .name | tostring), name, path, status, created_at,
        conclusion: (.conclusion // "none"), head_sha, check_suite_id, earlier: (.head_sha != $sha)}]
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

  # The oldest commit with a run in the window that is in the commit's history: every push after
  # it has all its runs in the window.
  oldest=""
  for commit in $(jq -r '[.[].head_sha] | reverse | reduce .[] as $c ([]; if index($c) then . else . + [$c] end) | .[]' <<< "$cands"); do
    if in_history "$commit"; then oldest="$commit" && break; fi
  done
  # The commit's push has been handled once its own E2E or security run is two minutes old: a
  # workflow that should have run on it has had time to start. Until then a missing run is
  # waited for, not failed (a manual deploy run started right after a push).
  started="$(jq -r --argjson own "$always_run" --argjson now "${GATE_NOW:-null}" '
    [.[] | select((.earlier | not) and ((.name as $n | $own | index($n)) != null))
     | (.created_at | fromdateiso8601?) // empty]
    | if length > 0 and (($now // now) - min) >= 120 then "yes" else "no" end' <<< "$runs")"

  # Each workflow file in the commit (but deploy.yml) without a run on it: turned off, or a change
  # after its newest run (or, with none in the window, after the oldest commit there) touches its
  # push filters, so the run that should check that change is missing.
  off="" off_always="" missing="" unread="" late=""
  while IFS=$'\t' read -r path name state kind earlier; do
    [ -n "$path" ] || continue
    base="${earlier:-$oldest}"
    # unknown: no push run on an earlier commit is left in the window to measure from.
    range=unknown
    if [ -n "$base" ] && [ "$base" != "$sha" ]; then
      range=no
      compare "$base" "$sha"
      [ "${cmp_commits[$base...$sha]}" = '[]' ] || range=yes
    fi
    if [ "$kind" = always ]; then
      [ "$state" = active ] || off_always+="workflow $name: turned off ($state), and it did not run on this commit"$'\n'
      continue
    fi
    if [ "$state" = active ] && [ "$range" = no ]; then continue; fi
    trigger_of "$path"
    verdict="$(jq -r "$filters"' if .error then "error: \(.error)" elif on_main then "push" else "no" end' <<< "$trigger")"
    case "$verdict" in
      no) continue ;;
      error:*)
        unread+="workflow $name: the gate cannot read when it runs on a push ($path: ${verdict#error: })"$'\n'
        continue ;;
    esac
    if [ "$state" != active ]; then
      off+="workflow $name: turned off ($state), and it did not run on this commit"$'\n'
      continue
    fi
    if [ "$range" = unknown ]; then
      missing+="workflow $name: no run on this commit, and no push run on an earlier commit is left among the newest $window on main to vouch for it (deleted, or this is the first push)"$'\n'
      continue
    fi
    changed_after "$base"
    if [ "$changed" = unknown ]; then
      hit="more files changed than the API lists, so the gate cannot tell which"
    else
      hit="$(jq -r --argjson files "$changed" "$filters"'
        first_hit($files) | if . == null then empty elif . == "every push" then "it runs on every push"
        else "\(.) matches its paths" end' <<< "$trigger")"
    fi
    [ -n "$hit" ] || continue
    if [ -n "$earlier" ]; then where="its newest run is on the earlier commit $earlier"
    else where="it has no push run among the newest $window on main"; fi
    line="workflow $name: $where, but a change after ${earlier:-$oldest} should have started it ($hit), and no run of it checked that change (deleted, turned off then, or GitHub skipped that push)"
    if [ "$started" = yes ]; then missing+="$line"$'\n'; else late+="workflow $name: not started yet (a change should start it)"$'\n'; fi
  done <<< "$(jq -r --argjson runs "$runs" --argjson workflows "$workflows" --argjson own "$always_run" \
    --arg deploy "$deploy_file" '
    .[] | select(. != $deploy) | . as $p
    | select(any($runs[]; .path == $p and (.earlier | not)) | not)
    | ([$workflows[] | select(.path == $p)][0]) as $w
    | ($w.name // ($p | sub(".*/"; ""))) as $name
    | [$p, $name, ($w.state // "active"), (if ($own | index($name)) != null then "always" else "filtered" end),
       (first($runs[] | select(.path == $p and .earlier) | .head_sha) // "")] | @tsv' <<< "$files")"
  secrets_gaps

  failed="$(problems "$ok")"
  blocked="$(printf '%s\n%s\n%s\n%s\n%s\n' "$off_always" "$off" "$missing" "$unread" "$secrets_problems" | sed '/^$/d')"
  if [ -n "$failed" ] || [ -n "$blocked" ]; then
    if [ -n "$failed" ]; then
      echo "::error::A check failed, so $sha is not deployed: $(join "$failed"$'\n'"$blocked")"
    else
      echo "::error::$sha is not deployed: $(join "$blocked")"
    fi
    if [ -n "$off_always" ]; then
      echo "E2E or security turned off: turn it back on (Actions > the workflow > Enable workflow), then push a commit (any change starts both). A manual deploy run cannot: they count only as push runs on the commit itself."
    fi
    if [ -n "$off" ]; then
      echo "A workflow that is turned off: turn it back on (Actions > the workflow > Enable workflow), then start a manual deploy run. If the gate then says a change should have started it, it never ran on that change: push a commit that changes one of its paths so that it runs. Or deploy with skip_gate."
    fi
    if [ -n "$missing" ]; then
      echo "A missing run: push a commit that changes one of that workflow's paths (a comment in its workflow file will do), so that it runs on the code; that commit's own deploy run then counts the new run. Or deploy with skip_gate."
    fi
    if [ -n "$unread" ]; then
      echo "A workflow file the gate cannot read: write its on: push block in the plain form the other workflow files use (keys, and lists of quoted patterns), or deploy with skip_gate."
    fi
    if [ -n "$secrets_problems" ]; then
      echo "Secrets scan: re-run a cancelled security run (Re-run all jobs); otherwise run security by hand (Actions > security > Run workflow, branch main), whose full-history scan covers every earlier commit. Then start a manual deploy run. Merge pull requests with Squash and merge: a merge commit always needs that manual scan."
    fi
    exit 1
  fi
  waiting="$(
    jq -r "$describe"' .[] | select(.status != "completed") | describe("workflow"; .status)' <<< "$runs"
    jq -r "$describe"' .[] | select(.status != "completed") | describe("check"; .status)' <<< "$checks"
    jq -r --argjson need "$always_run" \
      '($need - [.[] | select(.earlier | not) | .name])[] | "workflow \(.): not started"' <<< "$runs"
    if [ "$status_state" = "pending" ]; then echo "commit status: pending"; fi
    printf '%s' "$late"
    printf '%s' "$secrets_waiting"
  )"
  if [ -z "$waiting" ]; then
    echo "Every workflow and check for $sha passed:"
    jq -r "$describe"' .[] | "  " + describe("workflow"; .conclusion)' <<< "$runs"
    unchecked="$(jq -r --argjson runs "$runs" --argjson workflows "$workflows" --arg deploy "$deploy_file" '
      [.[] | select(. != $deploy) | . as $p
       | select(any($runs[]; .path == $p) | not)
       | ([$workflows[] | select(.path == $p)][0]) as $w
       | ($w.name // ($p | sub(".*/"; "")))
         + (if ($w.state // "active") != "active" then " (turned off: \($w.state))" else "" end)]
      | join(", ")' <<< "$files")"
    if [ -n "$unchecked" ]; then
      echo "Not checked (no push run on $sha or an earlier commit among the newest $window push runs on main, and no change after ${oldest:-$sha} that should have started them): $unchecked"
    fi
    gone="$(jq -r --argjson files "$files" --arg sha "$sha" --arg deploy "$deploy_file" '
      [.workflow_runs[] | select(.event == "push" and .head_sha != $sha and .path != $deploy
                                 and ((.path as $p | $files | index($p)) == null))
       | "\(.name) (\(.path))"] | unique | join(", ")' <<< "$window_runs")"
    if [ -n "$gone" ]; then
      echo "Earlier runs not counted, because their workflow file is not in $sha (deleted, or renamed): $gone"
    fi
    {
      echo "sha=$sha"
      echo "deploy=true"
    } >> "$GITHUB_OUTPUT"
    exit 0
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::Gave up after $(( ${GATE_TIMEOUT_SECONDS:-2400} / 60 )) minutes. Still waiting for: $(join "$waiting")"
    if grep -qE '^workflow (E2E|security): not started$' <<< "$waiting"; then
      echo "E2E and security count only as push runs on the commit itself: push a commit to start them. A manual deploy run cannot."
    fi
    exit 1
  fi
  echo "Waiting ($(( (deadline - SECONDS) / 60 )) min left) for: $(join "$waiting")"
  sleep "${GATE_POLL_SECONDS:-30}"
done
