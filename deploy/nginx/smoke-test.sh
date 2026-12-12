#!/usr/bin/env bash
# Smoke test for the Nginx proxy and SPA configuration (#9).
# Run against a running Compose stack (`docker compose up -d --build`):
#   ./deploy/nginx/smoke-test.sh [http://localhost:8080]
set -euo pipefail

BASE_URL="${1:-http://localhost:8080}"
BASE_URL="${BASE_URL%/}"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

pass() {
  printf 'PASS: %s\n' "$1"
}

assert_header_contains() {
  local headers_file="$1"
  local header_name="$2"
  local expected="$3"
  local value
  value="$(grep -i "^${header_name}:" "$headers_file" | head -n1 | tr -d '\r' || true)"
  if [[ -z "$value" ]] || ! grep -qiF "$expected" <<<"$value"; then
    fail "expected header '${header_name}' to contain '${expected}', got '${value:-<missing>}'"
  fi
}

# 1. SPA routes return index.html (200, Cache-Control: no-cache) and hide Nginx version.
for path in "/" "/book?sport=1&venue=2&start=2026-12-11T17:00:00%2B05:30" "/admin/today"; do
  hdr="$TMP_DIR/spa.hdr"
  body="$TMP_DIR/spa.body"
  status="$(curl -sS -D "$hdr" -o "$body" -w '%{http_code}' "${BASE_URL}${path}")"
  [[ "$status" == "200" ]] || fail "GET ${path} returned ${status}, expected 200"
  assert_header_contains "$hdr" "Cache-Control" "no-cache"
  grep -q '<div id="root"></div>' "$body" || fail "GET ${path} did not return index.html"
  if grep -qiE '^Server: nginx/[0-9]' "$hdr"; then
    fail "Server header exposes nginx version on ${path}"
  fi
done
pass "SPA routes return index.html with Cache-Control: no-cache and no nginx version"

# 2. Hashed /assets/* is cached immutably and gzipped; missing /assets/missing.js returns 404.
asset_path=""
while IFS= read -r candidate; do
  if [[ -n "$candidate" ]]; then
    asset_path="$candidate"
    break
  fi
done < <(grep -oE '/assets/[^"'\'' >]+\.(js|css)' "$TMP_DIR/spa.body" | sort -u)

[[ -n "$asset_path" ]] || fail "could not find a /assets/*.js or *.css link in index.html"

asset_hdr="$TMP_DIR/asset.hdr"
asset_body="$TMP_DIR/asset.body"
asset_status="$(curl -sS -H 'Accept-Encoding: gzip' -D "$asset_hdr" -o "$asset_body" -w '%{http_code}' "${BASE_URL}${asset_path}")"
[[ "$asset_status" == "200" ]] || fail "GET ${asset_path} returned ${asset_status}, expected 200"
assert_header_contains "$asset_hdr" "Cache-Control" "public, max-age=31536000, immutable"
# Vite's main bundle is well over gzip_min_length (1024 bytes).
assert_header_contains "$asset_hdr" "Content-Encoding" "gzip"

missing_status="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/assets/missing.js")"
[[ "$missing_status" == "404" ]] || fail "GET /assets/missing.js returned ${missing_status}, expected 404"
pass "Hashed asset cached + gzipped and /assets/missing.js returns 404"

# 3. Dotfiles are denied.
dot_status="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/.env")"
[[ "$dot_status" == "403" ]] || fail "GET /.env returned ${dot_status}, expected 403"
pass "Dotfiles denied with 403"

# 4. /api/v1/health returns 200 JSON, and X-Request-ID matches across nginx and api logs.
#    Note: /api/v1/health logs at DEBUG in the API, so we also hit /api/v1/me (logged at INFO)
#    and verify a spoofed X-Forwarded-For header is stripped by nginx.
health_hdr="$TMP_DIR/health.hdr"
health_body="$TMP_DIR/health.body"
health_status="$(curl -sS -D "$health_hdr" -o "$health_body" -w '%{http_code}' "${BASE_URL}/api/v1/health")"
[[ "$health_status" == "200" ]] || fail "GET /api/v1/health returned ${health_status}, expected 200"
grep -q '"status":"ok"' "$health_body" || fail "GET /api/v1/health body unexpected: $(cat "$health_body")"
health_rid="$(grep -i '^X-Request-ID:' "$health_hdr" | head -n1 | sed -E 's/^[^:]+:[[:space:]]*//' | tr -d '\r')"
[[ -n "$health_rid" ]] || fail "GET /api/v1/health response missing X-Request-ID"

api_hdr="$TMP_DIR/api.hdr"
api_body="$TMP_DIR/api.body"
api_status="$(curl -sS -H 'X-Forwarded-For: 203.0.113.99' -D "$api_hdr" -o "$api_body" -w '%{http_code}' "${BASE_URL}/api/v1/me")"
[[ "$api_status" == "401" ]] || fail "GET /api/v1/me returned ${api_status}, expected 401"
req_id="$(grep -i '^X-Request-ID:' "$api_hdr" | head -n1 | sed -E 's/^[^:]+:[[:space:]]*//' | tr -d '\r')"
[[ -n "$req_id" ]] || fail "GET /api/v1/me response missing X-Request-ID"

running_services=""
if command -v docker >/dev/null 2>&1 && [[ -f docker-compose.yml ]]; then
  running_services="$(docker compose ps --status running --services 2>/dev/null || true)"
fi
if grep -qx 'nginx' <<<"$running_services"; then
  nginx_logs="$(docker compose logs --no-color --tail=200 nginx 2>/dev/null || true)"
  api_logs="$(docker compose logs --no-color --tail=200 api 2>/dev/null || true)"
  grep -qF "$health_rid" <<<"$nginx_logs" || fail "health X-Request-ID ${health_rid} not found in nginx logs"
  grep -qF "$req_id" <<<"$nginx_logs" || fail "X-Request-ID ${req_id} not found in nginx logs"
  grep -qF "$req_id" <<<"$api_logs" || fail "X-Request-ID ${req_id} not found in api logs"
  req_api_lines="$(grep -F "$req_id" <<<"$api_logs" || true)"
  if grep -qF '203.0.113.99' <<<"$req_api_lines"; then
    fail "api logs trusted spoofed X-Forwarded-For"
  fi
  if grep -qF 'sport=1' <<<"$nginx_logs"; then
    fail "nginx logs leaked query string"
  fi
  pass "GET /api/v1/health 200 JSON + X-Request-ID (${req_id}) verified in nginx and api logs"
else
  pass "GET /api/v1/health 200 JSON + X-Request-ID (${req_id}) verified (docker compose logs check skipped)"
fi

# 5. Upload body-size limits: 16 MB -> 413 INVALID_ID_CARD_FILE on onboarding; 2 MB -> 413 VALIDATION_ERROR elsewhere.
dd if=/dev/zero of="$TMP_DIR/16mb.bin" bs=1M count=16 status=none
dd if=/dev/zero of="$TMP_DIR/2mb.bin" bs=1M count=2 status=none

onb_body="$TMP_DIR/onb413.body"
onb_status="$(curl -sS -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$TMP_DIR/16mb.bin" -o "$onb_body" -w '%{http_code}' "${BASE_URL}/api/v1/me/onboarding")"
[[ "$onb_status" == "413" ]] || fail "16 MB POST /api/v1/me/onboarding returned ${onb_status}, expected 413"
grep -q '"error_code":"INVALID_ID_CARD_FILE"' "$onb_body" || fail "16 MB onboarding 413 body unexpected: $(cat "$onb_body")"

other_body="$TMP_DIR/other413.body"
other_status="$(curl -sS -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$TMP_DIR/2mb.bin" -o "$other_body" -w '%{http_code}' "${BASE_URL}/api/v1/auth/logout")"
[[ "$other_status" == "413" ]] || fail "2 MB POST /api/v1/auth/logout returned ${other_status}, expected 413"
grep -q '"error_code":"VALIDATION_ERROR"' "$other_body" || fail "2 MB /api/ 413 body unexpected: $(cat "$other_body")"
pass "Body size limits return documented 413 JSON envelopes"

# 6. Hammer /api/v1/health/live past burst=60 -> 429 RATE_LIMITED JSON envelope.
rate_dir="$TMP_DIR/rate"
mkdir -p "$rate_dir"
for i in $(seq 1 150); do
  if ((i > 1)); then
    printf 'next\n' >> "$rate_dir/curl.cfg"
  fi
  printf 'url = "%s/api/v1/health/live"\noutput = "%d.body"\nwrite-out = "%%{http_code} %%{filename_effective}\\n"\nsilent\nshow-error\n' \
    "$BASE_URL" "$i" >> "$rate_dir/curl.cfg"
done
(
  cd "$rate_dir"
  curl -Z --parallel-max 100 -K curl.cfg > codes.txt
)

hit_file="$(awk '$1 == "429" { print $2; exit }' "$rate_dir/codes.txt")"
[[ -n "$hit_file" ]] || fail "expected at least one 429 when hammering /api/v1/health/live"
grep -q '"error_code":"RATE_LIMITED"' "$rate_dir/$hit_file" || fail "429 body unexpected: $(cat "$rate_dir/$hit_file")"
grep -q '"message":"Too many requests. Please slow down."' "$rate_dir/$hit_file" || fail "429 message unexpected: $(cat "$rate_dir/$hit_file")"
pass "Rate limiting returns 429 RATE_LIMITED JSON envelope"
