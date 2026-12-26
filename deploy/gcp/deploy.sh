#!/usr/bin/env bash
# Build and deploy everything to the Firebase project (#296): image -> migrate job -> api service
# -> Cloud Scheduler wake-up job -> Firebase Hosting. Run setup.sh once first. Needs gcloud,
# firebase-tools and pnpm, logged in to the project.
#
# Cost (ADR-016): nothing runs while nobody uses the app. The api scales to zero; there is no
# always-on worker: Cloud Scheduler calls POST /api/v1/internal/tick once a minute and the api
# sends the due emails and runs the daily jobs then (which also keeps one instance warm).
#
#   ./deploy/gcp/deploy.sh                       # everything
#   ./deploy/gcp/deploy.sh --only hosting        # just the SPA
#   ./deploy/gcp/deploy.sh --print-forwarded-for # show the X-Forwarded-For shape behind Hosting
set -euo pipefail
# Git Bash on Windows rewrites arguments that contain Unix paths or URLs (/data/id-cards,
# https://...) into C:\... forms, which Cloud Run rejects or which silently corrupt the settings.
# Exclude the arguments that carry them: the volume mount ("volume=..."), the env-var lists
# ("^|^...") and the scheduler's URLs ("https:..."). Not a blanket opt-out: gcloud's own launcher
# needs the rewriting.
# Harmless on Linux and macOS.
export MSYS2_ARG_CONV_EXCL='volume=;^|^;https:'
# Git Bash also rewrites environment variables that look like paths: VITE_API_BASE_URL=/api/v1
# became "C:/Program Files/Git/api/v1" in the built SPA on 20 Dec 2026 and every API call failed.
export MSYS2_ENV_CONV_EXCL='VITE_'

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# A Windows checkout or editor may save CRLF, and bash would keep the \r in every value.
# shellcheck source=config.env source-path=SCRIPTDIR
source <(tr -d '\r' <"$HERE/config.env")
ONLY="${2:-all}"
[[ "${1:-}" == "--only" ]] || ONLY="all"

say() { printf '\n== %s\n' "$*"; }
fail() {
  printf 'deploy.sh: %s\n' "$1" >&2
  exit 1
}

if [[ "${1:-}" == "--print-forwarded-for" ]]; then
  # Sends one request through Hosting with its own request ID and prints the api's access log
  # line for it (BACKEND-8, 25 Dec 2026). GET /api/v1/me without a session is a cheap 401 logged at
  # INFO; /api/v1/health is logged at DEBUG, which production (LOG_LEVEL=INFO) never writes.
  # Expected: client_ip is your own public address and edge_ip a Google one (Hosting's). If
  # client_ip is a Google address and edge_ip is empty, X-Forwarded-For no longer has the two
  # entries TRUSTED_PROXY_HOPS=2 expects.
  rid="forwarded-for-check-$(date +%s)-${RANDOM}"
  # The api echoes the request ID it used; keep ours if Hosting did not pass it on.
  echoed="$(curl -sS -o /dev/null -D - -H "X-Request-ID: ${rid}" "${PUBLIC_ORIGIN}/api/v1/me" |
    tr -d '\r' | sed -n 's/^[Xx]-[Rr]equest-[Ii][Dd]: *//p' | head -n 1)" || true
  [[ "$echoed" =~ ^[A-Za-z0-9._-]{8,64}$ ]] && rid="$echoed"
  filter="resource.type=cloud_run_revision AND resource.labels.service_name=${API_SERVICE}"
  filter+=" AND jsonPayload.logger=\"app.access\" AND jsonPayload.request_id=\"${rid}\""
  printf 'route\tstatus\tclient_ip\tedge_ip\n'
  for _ in $(seq 1 12); do # Cloud Logging takes a few seconds to show a new line
    line="$(gcloud logging read --project "$PROJECT_ID" --limit 1 --freshness 10m "$filter" \
      --format 'value(jsonPayload.route, jsonPayload.status, jsonPayload.client_ip, jsonPayload.edge_ip)')"
    if [[ -n "$line" ]]; then
      printf '%s\n' "$line"
      exit 0
    fi
    sleep 5
  done
  fail "no api access log line for request ${rid} within a minute"
fi

ENV_FILE="$HERE/production.env"
[[ -f "$ENV_FILE" ]] || fail "copy production.env.example to production.env and fill it in"
set -a
# shellcheck source=/dev/null
source <(tr -d '\r' <"$ENV_FILE")
set +a
[[ "$GOOGLE_CLIENT_ID" == *.apps.googleusercontent.com ]] || fail "GOOGLE_CLIENT_ID is not set"
[[ -n "${SUPER_ADMIN_EMAILS:-}" ]] || fail "SUPER_ADMIN_EMAILS is not set (#33)"
# The privacy notice's grievance contact (#103): the api refuses to start without it. One plain
# address only (no spaces, no '|', which would start another Cloud Run setting below).
[[ "${PRIVACY_CONTACT_EMAIL:-}" =~ ^[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] ||
  fail "PRIVACY_CONTACT_EMAIL is not set to one plain email address (#103)"

gcloud config set project "$PROJECT_ID" >/dev/null
RUNTIME_SA="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
MIGRATE_SA="${MIGRATE_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
CONNECTION="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
TAG="$(git -C "$REPO" rev-parse --short=12 HEAD)"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/backend:${TAG}"
ORIGINS="${PUBLIC_ORIGIN}${EXTRA_ORIGINS:+,${EXTRA_ORIGINS}}"

# Settings of the api service (the worker pool is gone, ADR-016; the migrate job has its own).
# '^|^' makes '|' the separator, so values may contain commas (CORS_ORIGINS, SUPER_ADMIN_EMAILS).
ENV_VARS="^|^APP_ENV=production|LOG_LEVEL=INFO|COOKIE_SECURE=true|CSRF_COOKIE_FORWARDED=false"
ENV_VARS+="|TRUSTED_PROXY_HOPS=${TRUSTED_PROXY_HOPS}|APP_BASE_URL=${PUBLIC_ORIGIN}"
ENV_VARS+="|CORS_ORIGINS=${ORIGINS}|GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}"
ENV_VARS+="|SUPER_ADMIN_EMAILS=${SUPER_ADMIN_EMAILS}|ID_CARD_STORAGE_DIR=/data/id-cards"
ENV_VARS+="|SMTP_HOST=smtp.gmail.com|SMTP_PORT=587|SMTP_SECURITY=starttls"
ENV_VARS+="|SMTP_USERNAME=${SMTP_USERNAME}|SMTP_FROM=${SMTP_FROM}"
ENV_VARS+="|EMAIL_DAILY_LIMIT=${EMAIL_DAILY_LIMIT:-1500}"
ENV_VARS+="|PRIVACY_CONTACT_EMAIL=${PRIVACY_CONTACT_EMAIL}"
# Campus check for student bookings (#347, ADR-021). Off unless GEOFENCE_ENABLED=true.
ENV_VARS+="|GEOFENCE_ENABLED=${GEOFENCE_ENABLED:-false}"
ENV_VARS+="|GEOFENCE_BUFFER_M=${GEOFENCE_BUFFER_M:-30}"
ENV_VARS+="|GEOFENCE_MAX_ACCURACY_M=${GEOFENCE_MAX_ACCURACY_M:-100}"
[[ -z "${SMTP_REPLY_TO:-}" ]] || ENV_VARS+="|SMTP_REPLY_TO=${SMTP_REPLY_TO}"
# Optional (open item 37): unset keeps the api's default, gmail.com.
[[ -z "${SUPER_ADMIN_PERSONAL_DOMAINS:-}" ]] ||
  ENV_VARS+="|SUPER_ADMIN_PERSONAL_DOMAINS=${SUPER_ADMIN_PERSONAL_DOMAINS}"
SECRETS="DATABASE_URL=database-url:latest,JWT_SECRET=jwt-secret:latest"
gcloud secrets describe smtp-password >/dev/null 2>&1 ||
  fail "secret smtp-password is missing: the mailbox owner adds it (#297)"
SECRETS+=",SMTP_PASSWORD=smtp-password:latest"
# Mounted as the image's app user (uid/gid 10001, backend/Dockerfile): by default the mount is
# root's and the api's start-up write probe would fail.
VOLUME=(--add-volume "name=id-cards,type=cloud-storage,bucket=${ID_CARD_BUCKET},mount-options=uid=10001;gid=10001"
  --add-volume-mount "volume=id-cards,mount-path=/data/id-cards")

if [[ "$ONLY" == "all" || "$ONLY" == "backend" ]]; then
  say "Building $IMAGE"
  # Name the staging bucket. Without it gcloud treats ${PROJECT_ID}_cloudbuild as the default
  # bucket and also lists every bucket in the project to prove it owns it, which needs
  # storage.buckets.list. The GitHub deploy account (setup-github-deploy.sh) has no such project
  # wide right and fails with "forbidden from accessing the bucket" before anything is built.
  gcloud builds submit "$REPO/backend" --config "$HERE/cloudbuild.yaml" \
    --gcs-source-staging-dir "gs://${PROJECT_ID}_cloudbuild/source" \
    --substitutions "_IMAGE=$IMAGE"

  say "Migrations (job $MIGRATE_JOB, owner role)"
  # Its own account: the only one that may read the owner role's URL (setup.sh).
  gcloud run jobs deploy "$MIGRATE_JOB" --image "$IMAGE" --region "$REGION" \
    --service-account "$MIGRATE_SA" --set-cloudsql-instances "$CONNECTION" \
    --command sh --args=-c,"alembic upgrade head && python -m app.seed" \
    --set-env-vars "^|^APP_ENV=production|LOG_LEVEL=INFO" \
    --set-secrets "MIGRATION_DATABASE_URL=migration-database-url:latest" \
    --max-retries 0 --task-timeout 600
  gcloud run jobs execute "$MIGRATE_JOB" --region "$REGION" --wait

  say "api service"
  # The URL Cloud Scheduler calls is also the audience its token must name (TICK_AUDIENCE). It
  # is known once the service exists; on the very first deploy the env is set right after.
  API_URL="$(gcloud run services describe "$API_SERVICE" --region "$REGION" \
    --format 'value(status.url)' 2>/dev/null || true)"
  SCHEDULER_SA="${SCHEDULER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
  API_ENV="$ENV_VARS"
  [[ -z "$API_URL" ]] ||
    API_ENV+="|TICK_AUDIENCE=${API_URL}/api/v1/internal/tick|TICK_CALLER_EMAIL=${SCHEDULER_SA}"
  # No --proxy-headers: Cloud Run is reachable directly too, so Uvicorn must not trust
  # X-Forwarded-For; app.core.rate_limit.client_ip picks the trusted entry (TRUSTED_PROXY_HOPS).
  # Request-based billing (the default): CPU is billed only while a request runs. --cpu-boost
  # shortens a cold start. --timeout 300: a wake-up that runs the 03:15 purge may take a while.
  gcloud run deploy "$API_SERVICE" --image "$IMAGE" --region "$REGION" \
    --service-account "$RUNTIME_SA" --add-cloudsql-instances "$CONNECTION" \
    --command uvicorn \
    --args=app.main:app,--host,0.0.0.0,--port,8000,--no-access-log,--timeout-graceful-shutdown,10 \
    --port 8000 --cpu 1 --memory 1Gi --concurrency 80 --cpu-boost \
    --min-instances "$API_MIN_INSTANCES" --max-instances "$API_MAX_INSTANCES" \
    --timeout 300 --allow-unauthenticated --ingress all \
    --set-env-vars "$API_ENV" --set-secrets "$SECRETS" "${VOLUME[@]}"
  if [[ -z "$API_URL" ]]; then
    API_URL="$(gcloud run services describe "$API_SERVICE" --region "$REGION" \
      --format 'value(status.url)')"
    gcloud run services update "$API_SERVICE" --region "$REGION" --update-env-vars \
      "^|^TICK_AUDIENCE=${API_URL}/api/v1/internal/tick|TICK_CALLER_EMAIL=${SCHEDULER_SA}"
  fi

  say "Cloud Scheduler job $TICK_JOB (every minute: due emails and daily jobs)"
  TICK=(--location "$REGION" --schedule "* * * * *" --time-zone "Asia/Kolkata"
    --uri "${API_URL}/api/v1/internal/tick" --http-method POST
    --oidc-service-account-email "$SCHEDULER_SA"
    --oidc-token-audience "${API_URL}/api/v1/internal/tick"
    --attempt-deadline 300s --max-retry-attempts 0)
  if gcloud scheduler jobs describe "$TICK_JOB" --location "$REGION" >/dev/null 2>&1; then
    gcloud scheduler jobs update http "$TICK_JOB" "${TICK[@]}"
  else
    gcloud scheduler jobs create http "$TICK_JOB" "${TICK[@]}"
  fi
  # Prove the wake-up works before the old worker goes: one run now, then its answer in the log.
  gcloud scheduler jobs run "$TICK_JOB" --location "$REGION"

  # The always-on worker pool of the first deploy (~$30 a month) is replaced by the job above.
  # It holds no data: the outbox and job runs are in the database.
  if gcloud beta run worker-pools describe "$WORKER_POOL" --region "$REGION" >/dev/null 2>&1; then
    say "Removing the old always-on worker pool $WORKER_POOL"
    gcloud beta run worker-pools delete "$WORKER_POOL" --region "$REGION" --quiet
  fi
fi

if [[ "$ONLY" == "all" || "$ONLY" == "hosting" ]]; then
  say "SPA -> Firebase Hosting"
  # The API base and mocks are set here, so a deployer's frontend/.env.local (which Vite also
  # reads) can never point the SPA, its cookies and its CSRF header at another origin. Then the
  # same dist check as CI: no mock code, fits the CSP, a complete service worker.
  (cd "$REPO/frontend" && pnpm install --frozen-lockfile &&
    VITE_API_BASE_URL=/api/v1 VITE_USE_MOCKS=false VITE_GOOGLE_CLIENT_ID="$GOOGLE_CLIENT_ID" \
      VITE_PRIVACY_CONTACT_EMAIL="$PRIVACY_CONTACT_EMAIL" pnpm build &&
    pnpm check:dist)
  (cd "$REPO" && firebase deploy --only hosting --project "$PROJECT_ID")
fi

say "Smoke test"
status="$(curl -sS -o /dev/null -w '%{http_code}' "${PUBLIC_ORIGIN}/api/v1/health")"
[[ "$status" == "200" ]] || fail "GET ${PUBLIC_ORIGIN}/api/v1/health answered $status"
printf 'Live: %s\n' "$PUBLIC_ORIGIN"
