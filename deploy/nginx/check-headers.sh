#!/usr/bin/env bash
# Asserts the security headers (#31) nginx sends, on SPA pages, assets, nginx's own errors and the
# API. Run against a running Compose stack (`docker compose up -d --build`):
#   ./deploy/nginx/check-headers.sh [http://localhost:8080]
# or against nginx alone with nothing behind /api (CI does this with the real config):
#   ./deploy/nginx/check-headers.sh --no-api [http://localhost:8080]
# The HTTPS-only headers (HSTS, upgrade-insecure-requests) are checked by sending
# `X-Forwarded-Proto: https`, as a TLS terminator in front of nginx will (#97).
# The 429 check spends this client's upload budget: uploads from this IP get 429 for about a
# minute afterwards.
set -euo pipefail

NO_API=false
if [[ "${1:-}" == "--no-api" ]]; then
  NO_API=true
  shift
fi
BASE_URL="${1:-http://localhost:8080}"
BASE_URL="${BASE_URL%/}"
TMP_DIR="$(mktemp -d)"
HDR="$TMP_DIR/headers"
trap 'rm -rf "$TMP_DIR"' EXIT

SPA_CSP="default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' 'nonce-N' https://accounts.google.com/gsi/style; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
API_CSP="default-src 'none'; frame-ancestors 'none'"
path=""
status=""
behind_tls=false

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

fetch() { # fetch <path> [curl args...]: response headers to $HDR, status code to $status
  path="$1"
  shift
  status="$(curl -sS -o /dev/null -D "$HDR" -w '%{http_code}' "$@" "${BASE_URL}${path}")"
}

value() { # value <header>: every value of the header, one per line
  grep -i "^$1:" "$HDR" | sed -E 's/^[^:]+:[[:space:]]*//' | tr -d '\r' || true
}

is() { # is <header> <exact value>: sent exactly once, with exactly this value ('nonce-N' = any nonce)
  local got count
  got="$(value "$1" | sed -E "s/'nonce-[0-9a-f]{32}'/'nonce-N'/g")"
  count="$(grep -ci "^$1:" "$HDR" || true)"
  [[ "$count" == "1" ]] || fail "$path: header '$1' sent ${count} times, expected once"
  [[ "$got" == "$2" ]] || fail "$path: header '$1' should be '$2', got '${got:-<missing>}'"
}

absent() { # absent <header>
  if grep -qi "^$1:" "$HDR"; then fail "$path: header '$1' should not be sent, got '$(value "$1")'"; fi
}

spa_headers() { # spa_headers <expected CSP>
  is Content-Security-Policy "$1"
  is X-Content-Type-Options "nosniff"
  is X-Frame-Options "DENY"
  is Referrer-Policy "strict-origin-when-cross-origin"
  is Permissions-Policy "camera=(self), microphone=(), geolocation=(self), payment=(), usb=()"
  is Cross-Origin-Opener-Policy "same-origin-allow-popups"
  absent Content-Security-Policy-Report-Only
}

api_headers() { # api_headers nginx|api: who answered, nginx itself (its JSON errors) or FastAPI
  is Content-Security-Policy "$API_CSP"
  is X-Content-Type-Options "nosniff"
  is Referrer-Policy "no-referrer"
  is Cross-Origin-Resource-Policy "same-origin"
  is Cache-Control "no-store"
  # Once, on every API answer: FastAPI sends it, and so do nginx's own API errors
  # (api-security-headers.inc) since LP-03 (25 Dec 2026); nginx adds no second copy.
  is X-Frame-Options "DENY"
  absent Content-Security-Policy-Report-Only
  # The SPA's other headers stay off API answers: nginx adds nothing to what FastAPI sends.
  absent Permissions-Policy
  api_hsts "$1"
}

api_hsts() { # api_hsts nginx|api: HSTS as each sends it on an API answer
  if [[ "$1" == api ]]; then
    # FastAPI sends HSTS when the stack sets COOKIE_SECURE (HTTPS), whatever the request said.
    if grep -qi '^Strict-Transport-Security:' "$HDR"; then
      is Strict-Transport-Security "max-age=31536000; includeSubDomains"
    fi
  elif [[ "$behind_tls" == true ]]; then
    is Strict-Transport-Security "max-age=31536000"
  else
    absent Strict-Transport-Security
  fi
}

# 1. SPA pages, deep links and a sign-in link carrying ?next= (the Referrer-Policy keeps that path
#    and query from leaving our origin).
for p in "/" "/book" "/admin/today" "/index.html" "/login?next=%2Fbook%3Fsport%3D1%26venue%3D2"; do
  fetch "$p"
  [[ "$status" == "200" ]] || fail "$path: status $status, expected 200"
  spa_headers "$SPA_CSP"
  absent Strict-Transport-Security
done
printf 'PASS: SPA pages send the security headers once over HTTP, no HSTS\n'

# The style nonce: the page carries the header's nonce, a new one per response, never one the
# client chose (nginx's $req_id echoes a valid X-Request-ID), and no validators that would let a
# 304 pair a cached page with a new header.
nonce_of() { # nonce_of <path>: prints "<header nonce> <page nonce>"
  local body
  body="$(curl -sS -D "$HDR" -H 'X-Request-ID: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' "${BASE_URL}$1")"
  printf '%s %s\n' "$(value Content-Security-Policy | grep -oE "nonce-[0-9a-f]{32}" | head -n1)" \
    "$(grep -oE '<meta name="csp-nonce" content="[^"]*"' <<<"$body" | sed -E 's/.*content="([^"]*)"/nonce-\1/')"
}
read -r first_header first_page < <(nonce_of "/login?next=%2Fbook")
read -r second_header second_page < <(nonce_of "/index.html")
path="/login"
[[ -n "$first_header" && "$first_header" == "$first_page" ]] \
  || fail "$path: page nonce '${first_page:-<missing>}' differs from the CSP's '${first_header:-<missing>}'"
[[ "$second_header" == "$second_page" ]] || fail "/index.html: page and CSP nonce differ"
[[ "$first_header" != "$second_header" ]] || fail "$path: the same nonce was sent twice"
[[ "$first_header" != "nonce-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ]] || fail "$path: the client chose the nonce"
fetch "/"
absent ETag
absent Last-Modified
printf 'PASS: every page gets its own nonce, the same in the CSP and the page\n'

# 2. Behind TLS.
fetch "/" -H 'X-Forwarded-Proto: https'
spa_headers "$SPA_CSP; upgrade-insecure-requests"
is Strict-Transport-Security "max-age=31536000"
printf 'PASS: HSTS and upgrade-insecure-requests are sent behind TLS\n'

# 3. Hashed assets, a missing asset and a refused dotfile.
asset="$(curl -sS "${BASE_URL}/" | grep -oE '/assets/[^"'\'' >]+\.js' | head -n1 || true)"
[[ -n "$asset" ]] || fail "no /assets/*.js link in index.html"
fetch "$asset"
spa_headers "$SPA_CSP"
fetch "/assets/does-not-exist-31.js"
[[ "$status" == "404" ]] || fail "$path: status $status, expected 404"
spa_headers "$SPA_CSP"
fetch "/.env"
[[ "$status" == "403" ]] || fail "$path: status $status, expected 403"
spa_headers "$SPA_CSP"
printf 'PASS: assets, a missing asset and a refused dotfile send the security headers\n'

# 4. API answers: FastAPI's headers once (nginx must not add a second CSP), or with nothing behind
#    /api, nginx's own 503 envelope with the same headers.
for behind_tls in false true; do
  tls_header=()
  [[ "$behind_tls" == true ]] && tls_header=(-H 'X-Forwarded-Proto: https')
  fetch "/api/v1/me" ${tls_header[@]+"${tls_header[@]}"}
  if [[ "$NO_API" == true ]]; then
    [[ "$status" == "503" ]] || fail "$path: status $status, expected nginx's 503"
    api_headers nginx
  else
    [[ "$status" == "401" ]] || fail "$path: status $status, expected 401 from the API"
    api_headers api
  fi
done
printf 'PASS: API answers send the API security headers once, HSTS only behind TLS\n'

# 5. nginx's own JSON errors never reach FastAPI: 413 (body over 1 MB) and 429 (upload limit).
head -c 2000000 /dev/zero >"$TMP_DIR/big"
behind_tls=false
fetch "/api/v1/auth/logout" -X POST -H 'Content-Type: application/json' --data-binary "@$TMP_DIR/big"
[[ "$status" == "413" ]] || fail "$path: status $status, expected 413"
api_headers nginx
behind_tls=true
fetch "/api/v1/auth/logout" -X POST -H 'Content-Type: application/json' \
  -H 'X-Forwarded-Proto: https' --data-binary "@$TMP_DIR/big"
[[ "$status" == "413" ]] || fail "$path: status $status, expected 413"
api_headers nginx
behind_tls=false
for _ in $(seq 1 12); do
  fetch "/api/v1/me/onboarding" -X POST
  [[ "$status" == "429" ]] && break
done
[[ "$status" == "429" ]] || fail "$path: never rate limited (last status $status)"
api_headers nginx
printf 'PASS: nginx 413 and 429 errors send the API security headers, HSTS only behind TLS\n'

# 6. A malformed address (an incomplete %-escape nginx cannot decode) still gets the app's page and
#    its headers, with status 400, not nginx's bare "400 Bad Request" page (F-10, 25 Dec 2026): the
#    app then shows "We can't find that page". Well-formed addresses are unchanged (section 1).
for p in "/%E0%A4%A" "/book/%zz" "/%"; do
  body="$(curl -sS -D "$HDR" -w '\n%{http_code}' "${BASE_URL}${p}")"
  path="$p"
  status="${body##*$'\n'}"
  [[ "$status" == "400" ]] || fail "$path: status $status, expected 400"
  spa_headers "$SPA_CSP"
  grep -q 'id="root"' <<<"$body" || fail "$path: not the app's page"
  if grep -qi '<center>nginx</center>\|400 Bad Request' <<<"$body"; then fail "$path: nginx's own error page"; fi
  page_nonce="$(grep -oE '<meta name="csp-nonce" content="[^"]*"' <<<"$body" | sed -E 's/.*content="([^"]*)"/nonce-\1/')"
  header_nonce="$(value Content-Security-Policy | grep -oE "nonce-[0-9a-f]{32}" | head -n1)"
  [[ -n "$header_nonce" && "$page_nonce" == "$header_nonce" ]] \
    || fail "$path: page nonce '${page_nonce:-<missing>}' differs from the CSP's '${header_nonce:-<missing>}'"
done
printf "PASS: a malformed address gets the app's page with status 400 and the security headers\n"
