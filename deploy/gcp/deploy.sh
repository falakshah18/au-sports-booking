#!/usr/bin/env bash
# Build and deploy everything to the Firebase project (#296): image -> migrate job -> api service
# -> worker pool -> Firebase Hosting. Run setup.sh once first. Needs gcloud, firebase-tools and
# pnpm, logged in to the project.
#
#   ./deploy/gcp/deploy.sh                       # everything
#   ./deploy/gcp/deploy.sh --only hosting        # just the SPA
#   ./deploy/gcp/deploy.sh --print-forwarded-for # show the X-Forwarded-For shape behind Hosting
set -euo pipefail
# Git Bash on Windows rewrites arguments that contain Unix paths or URLs (/data/id-cards,
# https://...) into C:\... forms, which Cloud Run rejects or which silently corrupt the settings.
# Exclude the two arguments that carry them: the volume mount ("volume=...") and the env-var
# list ("^|^..."). Not a blanket opt-out: gcloud's own launcher needs the rewriting.
# Harmless on Linux and macOS.
export MSYS2_ARG_CONV_EXCL='volume=;^|^'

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
  # Reads the api's own access log line for a request sent through Hosting.
  curl -sS -o /dev/null "${PUBLIC_ORIGIN}/api/v1/health" || true
  gcloud logging read --project "$PROJECT_ID" --limit 5 --freshness 5m \
    "resource.type=cloud_run_revision AND resource.labels.service_name=${API_SERVICE} AND httpRequest.requestUrl:\"/api/v1/health\"" \
    --format 'value(httpRequest.remoteIp, jsonPayload.client_ip)'
  exit 0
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
CONNECTION="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
TAG="$(git -C "$REPO" rev-parse --short=12 HEAD)"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/backend:${TAG}"
ORIGINS="${PUBLIC_ORIGIN}${EXTRA_ORIGINS:+,${EXTRA_ORIGINS}}"

# Settings shared by the api, the worker and the migrate job. '^|^' makes '|' the separator, so
# values may contain commas (CORS_ORIGINS, SUPER_ADMIN_EMAILS).
ENV_VARS="^|^APP_ENV=production|LOG_LEVEL=INFO|COOKIE_SECURE=true|CSRF_COOKIE_FORWARDED=false"
ENV_VARS+="|TRUSTED_PROXY_HOPS=${TRUSTED_PROXY_HOPS}|APP_BASE_URL=${PUBLIC_ORIGIN}"
ENV_VARS+="|CORS_ORIGINS=${ORIGINS}|GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}"
ENV_VARS+="|SUPER_ADMIN_EMAILS=${SUPER_ADMIN_EMAILS}|ID_CARD_STORAGE_DIR=/data/id-cards"
ENV_VARS+="|SMTP_HOST=smtp.gmail.com|SMTP_PORT=587|SMTP_SECURITY=starttls"
ENV_VARS+="|SMTP_USERNAME=${SMTP_USERNAME}|SMTP_FROM=${SMTP_FROM}"
ENV_VARS+="|EMAIL_DAILY_LIMIT=${EMAIL_DAILY_LIMIT:-1500}"
ENV_VARS+="|PRIVACY_CONTACT_EMAIL=${PRIVACY_CONTACT_EMAIL}"
[[ -z "${SMTP_REPLY_TO:-}" ]] || ENV_VARS+="|SMTP_REPLY_TO=${SMTP_REPLY_TO}"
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
  gcloud builds submit "$REPO/backend" --config "$HERE/cloudbuild.yaml" \
    --substitutions "_IMAGE=$IMAGE"

  say "Migrations (job $MIGRATE_JOB, owner role)"
  gcloud run jobs deploy "$MIGRATE_JOB" --image "$IMAGE" --region "$REGION" \
    --service-account "$RUNTIME_SA" --set-cloudsql-instances "$CONNECTION" \
    --command sh --args=-c,"alembic upgrade head && python -m app.seed" \
    --set-env-vars "^|^APP_ENV=production|LOG_LEVEL=INFO" \
    --set-secrets "MIGRATION_DATABASE_URL=migration-database-url:latest" \
    --max-retries 0 --task-timeout 600
  gcloud run jobs execute "$MIGRATE_JOB" --region "$REGION" --wait

  say "api service"
  # No --proxy-headers: Cloud Run is reachable directly too, so Uvicorn must not trust
  # X-Forwarded-For; app.core.rate_limit.client_ip picks the trusted entry (TRUSTED_PROXY_HOPS).
  gcloud run deploy "$API_SERVICE" --image "$IMAGE" --region "$REGION" \
    --service-account "$RUNTIME_SA" --add-cloudsql-instances "$CONNECTION" \
    --command uvicorn \
    --args=app.main:app,--host,0.0.0.0,--port,8000,--no-access-log,--timeout-graceful-shutdown,10 \
    --port 8000 --cpu 1 --memory 1Gi --concurrency 80 \
    --min-instances "$API_MIN_INSTANCES" --max-instances "$API_MAX_INSTANCES" \
    --timeout 60 --allow-unauthenticated --ingress all \
    --set-env-vars "$ENV_VARS" --set-secrets "$SECRETS" "${VOLUME[@]}"

  say "worker pool (one always-on instance)"
  gcloud beta run worker-pools deploy "$WORKER_POOL" --image "$IMAGE" --region "$REGION" \
    --service-account "$RUNTIME_SA" --add-cloudsql-instances "$CONNECTION" \
    --command python --args=-m,app.worker --instances 1 --cpu 1 --memory 512Mi \
    --set-env-vars "$ENV_VARS" --set-secrets "$SECRETS" "${VOLUME[@]}"
fi

if [[ "$ONLY" == "all" || "$ONLY" == "hosting" ]]; then
  say "SPA -> Firebase Hosting"
  (cd "$REPO/frontend" && pnpm install --frozen-lockfile &&
    VITE_GOOGLE_CLIENT_ID="$GOOGLE_CLIENT_ID" VITE_PRIVACY_CONTACT_EMAIL="$PRIVACY_CONTACT_EMAIL" \
      pnpm build)
  (cd "$REPO" && firebase deploy --only hosting --project "$PROJECT_ID")
fi

say "Smoke test"
status="$(curl -sS -o /dev/null -w '%{http_code}' "${PUBLIC_ORIGIN}/api/v1/health")"
[[ "$status" == "200" ]] || fail "GET ${PUBLIC_ORIGIN}/api/v1/health answered $status"
printf 'Live: %s\n' "$PUBLIC_ORIGIN"
