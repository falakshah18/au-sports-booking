#!/usr/bin/env bash
# Asserts the security headers (#31) on the SPA and the API through nginx.
# Run against a running Compose stack (`docker compose up -d --build`):
#   ./deploy/nginx/check-headers.sh [http://localhost:8080]
# The HTTPS-only headers (HSTS, upgrade-insecure-requests) are checked by sending
# `X-Forwarded-Proto: https`, as the TLS terminator in front of nginx will (#97).
set -euo pipefail

BASE_URL="${1:-http://localhost:8080}"
BASE_URL="${BASE_URL%/}"
HDR="$(mktemp)"
trap 'rm -f "$HDR"' EXIT

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

fetch() { # fetch <path> [curl args...]: dumps the response headers to $HDR
  local path="$1"
  shift
  curl -sS -o /dev/null -D "$HDR" "$@" "${BASE_URL}${path}"
}

has() { # has <header> <expected substring>
  local value
  value="$(grep -i "^$1:" "$HDR" | head -n1 | tr -d '\r' || true)"
  grep -qF -- "$2" <<<"$value" || fail "$path: header '$1' should contain '$2', got '${value:-<missing>}'"
}

lacks() { # lacks <header> <substring>
  local value
  value="$(grep -i "^$1:" "$HDR" | tr -d '\r' || true)"
  if grep -qF -- "$2" <<<"$value"; then fail "$path: header '$1' should not contain '$2'"; fi
}

for path in "/" "/book" "/admin/today" "/index.html"; do
  fetch "$path"
  has Content-Security-Policy "default-src 'self'"
  has Content-Security-Policy "script-src 'self' https://accounts.google.com/gsi/client"
  has Content-Security-Policy "frame-src https://accounts.google.com/gsi/"
  has Content-Security-Policy "worker-src 'self' blob:"
  has Content-Security-Policy "object-src 'none'"
  has Content-Security-Policy "frame-ancestors 'none'"
  lacks Content-Security-Policy "unsafe-inline"
  lacks Content-Security-Policy "unsafe-eval"
  lacks Content-Security-Policy "upgrade-insecure-requests"
  has X-Content-Type-Options "nosniff"
  has X-Frame-Options "DENY"
  has Referrer-Policy "strict-origin-when-cross-origin"
  has Permissions-Policy "camera=(self), microphone=(), geolocation=(), payment=(), usb=()"
  has Cross-Origin-Opener-Policy "same-origin-allow-popups"
  if grep -qi '^Strict-Transport-Security:' "$HDR"; then fail "$path: HSTS sent over plain HTTP"; fi
done
printf 'PASS: SPA routes send the security headers over HTTP\n'

path="/"
fetch "$path" -H 'X-Forwarded-Proto: https'
has Strict-Transport-Security "max-age=31536000"
has Content-Security-Policy "upgrade-insecure-requests"
printf 'PASS: HSTS and upgrade-insecure-requests are sent behind TLS\n'

asset="$(curl -sS "${BASE_URL}/" | grep -oE '/assets/[^"'\'' >]+\.js' | head -n1)"
[[ -n "$asset" ]] || fail "no /assets/*.js link in index.html"
path="$asset"
fetch "$path"
has Content-Security-Policy "default-src 'self'"
has X-Content-Type-Options "nosniff"
printf 'PASS: hashed assets send the security headers\n'

# The API sets its own headers (app/middleware/security_headers.py); nginx must not add a second CSP.
path="/api/v1/me"
fetch "$path"
has Content-Security-Policy "default-src 'none'; frame-ancestors 'none'"
has X-Content-Type-Options "nosniff"
has Referrer-Policy "no-referrer"
has Cross-Origin-Resource-Policy "same-origin"
has Cache-Control "no-store"
[[ "$(grep -ci '^Content-Security-Policy:' "$HDR")" == "1" ]] || fail "$path: expected exactly one CSP header"
printf 'PASS: API responses send the API security headers once\n'
