#!/usr/bin/env bash
# One-time setup of the GCP side of the Firebase project (#296). Needs the Blaze plan, gcloud
# logged in as a project Owner, and psql 15+ with the Cloud SQL Auth Proxy (cloud-sql-proxy) on
# PATH. Idempotent: every step skips what already exists, so it is safe to run again.
#
#   ./deploy/gcp/setup.sh
#
# It never asks for or prints a secret. The SMTP app password is added by the mailbox owner
# (#297):  printf '%s' '<app password>' | gcloud secrets create smtp-password --data-file=-
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# A Windows checkout or editor may save CRLF, and bash would keep the \r in every value.
# shellcheck source=config.env source-path=SCRIPTDIR
source <(tr -d '\r' <"$HERE/config.env")

say() { printf '\n== %s\n' "$*"; }
exists() { "$@" >/dev/null 2>&1; }
random_secret() { openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48; }

gcloud config set project "$PROJECT_ID" >/dev/null
RUNTIME_SA="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
MIGRATE_SA="${MIGRATE_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
CONNECTION="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"

say "Enabling APIs"
gcloud services enable run.googleapis.com sqladmin.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudbuild.googleapis.com iam.googleapis.com storage.googleapis.com \
  firebasehosting.googleapis.com cloudscheduler.googleapis.com

say "Artifact Registry repository $AR_REPO"
exists gcloud artifacts repositories describe "$AR_REPO" --location "$REGION" ||
  gcloud artifacts repositories create "$AR_REPO" --repository-format docker --location "$REGION"
# Keep only the newest images: every deploy pushes one (~0.3 GB) and only 0.5 GB is free (ADR-016).
POLICY="$(mktemp)"
cat >"$POLICY" <<JSON
[
  {"name": "keep-newest", "action": {"type": "Keep"},
   "mostRecentVersions": {"keepCount": ${AR_KEEP_IMAGES}}},
  {"name": "delete-older", "action": {"type": "Delete"},
   "condition": {"tagState": "any", "olderThan": "1d"}}
]
JSON
gcloud artifacts repositories set-cleanup-policies "$AR_REPO" --location "$REGION" \
  --policy "$POLICY" --no-dry-run >/dev/null
rm -f "$POLICY"

say "Cloud SQL instance $SQL_INSTANCE ($SQL_TIER, PostgreSQL 16)"
# Hardening (cloud audit, 19 Dec 2026): encrypted connections only, and only through the Cloud SQL
# connectors (Cloud Run's socket, cloud-sql-proxy), so the public IP never takes a plain password
# login; passwords of 16+ characters that don't contain the user name (the generated ones are 48
# letters and digits); maintenance early on Sunday, 02:30 IST (gcloud takes the day and hour in UTC:
# Saturday 21:00). Run setup.sh outside booking hours, in case a change needs a restart.
SQL_HARDENING=(--ssl-mode ENCRYPTED_ONLY --connector-enforcement REQUIRED
  --enable-password-policy --password-policy-min-length 16
  --password-policy-disallow-username-substring
  --maintenance-window-day SAT --maintenance-window-hour 21)
if ! exists gcloud sql instances describe "$SQL_INSTANCE"; then
  # Daily backups at 02:00 IST (20:30 UTC), 14 kept, point-in-time recovery for 7 days.
  gcloud sql instances create "$SQL_INSTANCE" --database-version POSTGRES_16 --edition ENTERPRISE \
    --tier "$SQL_TIER" --region "$REGION" --availability-type zonal \
    --storage-type SSD --storage-size 10 --storage-auto-increase \
    --backup-start-time 20:30 --retained-backups-count 14 \
    --enable-point-in-time-recovery --retained-transaction-log-days 7 \
    --database-flags max_connections=50 --deletion-protection "${SQL_HARDENING[@]}"
fi
# Also for an instance created by an older setup.sh (the first deploy).
gcloud sql instances patch "$SQL_INSTANCE" "${SQL_HARDENING[@]}" --quiet >/dev/null
exists gcloud sql databases describe "$DB_NAME" --instance "$SQL_INSTANCE" ||
  gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE"

say "Database roles (least privilege, deploy/gcp/cloudsql-roles.sql)"
# The built-in postgres user gets a fresh random password for this run only; nothing keeps it.
POSTGRES_PASSWORD="$(random_secret)"
gcloud sql users set-password postgres --instance "$SQL_INSTANCE" --password "$POSTGRES_PASSWORD" \
  >/dev/null
cloud-sql-proxy --port 15432 "$CONNECTION" >/dev/null 2>&1 &
PROXY_PID=$!
trap 'kill "$PROXY_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  pg_isready -h 127.0.0.1 -p 15432 -q && break
  sleep 1
done
PGPASSWORD="$POSTGRES_PASSWORD" psql --no-psqlrc -h 127.0.0.1 -p 15432 -U postgres -d "$DB_NAME" \
  --set owner_user="$DB_OWNER_USER" --set app_user="$DB_APP_USER" --set db_name="$DB_NAME" \
  -f "$HERE/cloudsql-roles.sql"

say "Secrets (generated here, stored only in Secret Manager)"
put_secret() { # put_secret <name> <value>: create once, never overwrite
  if exists gcloud secrets describe "$1"; then
    printf 'secret %s exists, kept\n' "$1"
  else
    printf '%s' "$2" | gcloud secrets create "$1" --data-file=- --replication-policy automatic
  fi
}
socket="host=/cloudsql/${CONNECTION}"
if ! exists gcloud secrets describe database-url; then
  APP_PASSWORD="$(random_secret)"
  gcloud sql users set-password "$DB_APP_USER" --instance "$SQL_INSTANCE" --password "$APP_PASSWORD"
  put_secret database-url \
    "postgresql+asyncpg://${DB_APP_USER}:${APP_PASSWORD}@localhost/${DB_NAME}?${socket}"
fi
if ! exists gcloud secrets describe migration-database-url; then
  OWNER_PASSWORD="$(random_secret)"
  gcloud sql users set-password "$DB_OWNER_USER" --instance "$SQL_INSTANCE" \
    --password "$OWNER_PASSWORD"
  put_secret migration-database-url \
    "postgresql+asyncpg://${DB_OWNER_USER}:${OWNER_PASSWORD}@localhost/${DB_NAME}?${socket}"
fi
put_secret jwt-secret "$(openssl rand -hex 48)"

say "ID card bucket gs://$ID_CARD_BUCKET (private)"
exists gcloud storage buckets describe "gs://$ID_CARD_BUCKET" ||
  gcloud storage buckets create "gs://$ID_CARD_BUCKET" --location "$REGION" \
    --uniform-bucket-level-access --public-access-prevention
# A new bucket lets every project Viewer and Editor read its objects (Google's default
# bindings). These are identity documents, so those grants go. A binding that is already gone is
# fine; the policy is read back to make sure. This does not stop someone who holds roles/editor on
# the project, or who can deploy code: both can act as the api's account (README, "Security
# hardening").
for binding in \
  projectViewer:roles/storage.legacyObjectReader projectViewer:roles/storage.legacyBucketReader \
  projectEditor:roles/storage.legacyObjectOwner projectEditor:roles/storage.legacyBucketOwner; do
  gcloud storage buckets remove-iam-policy-binding "gs://$ID_CARD_BUCKET" \
    --member "${binding%%:*}:$PROJECT_ID" --role "${binding#*:}" >/dev/null 2>&1 || true
done
BUCKET_POLICY_NOW="$(gcloud storage buckets get-iam-policy "gs://$ID_CARD_BUCKET" --format json)"
if grep -qE '"project(Viewer|Editor):' <<<"$BUCKET_POLICY_NOW"; then
  echo "setup.sh: project Viewers or Editors can still read gs://$ID_CARD_BUCKET." >&2
  exit 1
fi

say "Runtime service account $RUNTIME_SA"
exists gcloud iam service-accounts describe "$RUNTIME_SA" ||
  gcloud iam service-accounts create "$RUNTIME_SA_NAME" --display-name "Sports Booking runtime"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$RUNTIME_SA" \
  --role roles/cloudsql.client --condition None >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$ID_CARD_BUCKET" \
  --member "serviceAccount:$RUNTIME_SA" --role roles/storage.objectUser >/dev/null
# The api never gets the owner login (DDL rights): only the migrate job's own account reads it.
for secret in database-url jwt-secret smtp-password; do
  if exists gcloud secrets describe "$secret"; then
    gcloud secrets add-iam-policy-binding "$secret" --member "serviceAccount:$RUNTIME_SA" \
      --role roles/secretmanager.secretAccessor >/dev/null
  fi
done

say "Migrate service account $MIGRATE_SA (only the owner login and the database)"
exists gcloud iam service-accounts describe "$MIGRATE_SA" ||
  gcloud iam service-accounts create "$MIGRATE_SA_NAME" --display-name "Sports Booking migrations"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$MIGRATE_SA" \
  --role roles/cloudsql.client --condition None >/dev/null
if exists gcloud secrets describe migration-database-url; then
  gcloud secrets add-iam-policy-binding migration-database-url \
    --member "serviceAccount:$MIGRATE_SA" --role roles/secretmanager.secretAccessor >/dev/null
  # An older setup.sh gave it to the runtime account too.
  gcloud secrets remove-iam-policy-binding migration-database-url \
    --member "serviceAccount:$RUNTIME_SA" --role roles/secretmanager.secretAccessor \
    >/dev/null 2>&1 || true
fi

# Cloud Build's source bucket (created by the first build): no per-object ACLs, never public,
# and old source tarballs deleted after 30 days.
BUILD_BUCKET="gs://${PROJECT_ID}_cloudbuild"
if exists gcloud storage buckets describe "$BUILD_BUCKET"; then
  LIFECYCLE="$(mktemp)"
  printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' >"$LIFECYCLE"
  gcloud storage buckets update "$BUILD_BUCKET" --uniform-bucket-level-access \
    --public-access-prevention --lifecycle-file "$LIFECYCLE" >/dev/null
  rm -f "$LIFECYCLE"
fi

say "Scheduler service account $SCHEDULER_SA_NAME (wakes the worker's duties, ADR-016)"
SCHEDULER_SA="${SCHEDULER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
exists gcloud iam service-accounts describe "$SCHEDULER_SA" ||
  gcloud iam service-accounts create "$SCHEDULER_SA_NAME" \
    --display-name "Sports Booking scheduler (calls /internal/tick)"
# It needs no role: the api checks its signed token itself. Cloud Scheduler's own agent mints
# that token, so it may act as this account.
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')"
gcloud iam service-accounts add-iam-policy-binding "$SCHEDULER_SA" \
  --member "serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-cloudscheduler.iam.gserviceaccount.com" \
  --role roles/iam.serviceAccountTokenCreator >/dev/null

say "Request log privacy (F-17, #313): 30-day retention and no search terms in new request logs"
# Staff search terms (?q= on users, history and the Activity log) are part of the URL, and Cloud
# Run's request log keeps full URLs. Drop those request-log entries instead of storing a student's
# name or email, and keep the _Default bucket's logs for 30 days (privacy-and-data.md). The
# exclusion applies to new entries only; entries written before it was added age out with the
# bucket. The app's own Activity log and error logs are not affected.
gcloud logging buckets update _Default --location global --retention-days 30 >/dev/null
SEARCH_FILTER='logName:"run.googleapis.com%2Frequests" AND httpRequest.requestUrl=~"[?&]q="'
SEARCH_EXCLUSION="name=exclude-search-terms,filter=${SEARCH_FILTER},description=Staff search terms (F-17)"
if ! SINK_EXCLUSIONS="$(gcloud logging sinks describe _Default \
  --format 'value(exclusions[].name,exclusions[].disabled)')"; then
  printf 'setup.sh: could not read the _Default sink exclusions\n' >&2
  exit 1
fi
# gcloud on Windows ends its lines with \r\n; keep the comparisons below exact.
SINK_EXCLUSIONS="${SINK_EXCLUSIONS//$'\r'/}"
# `--update-exclusion` keeps a disabled exclusion disabled, so a disabled one is removed first.
EXCLUSION_NAMES="${SINK_EXCLUSIONS%%$'\t'*}"
EXCLUSION_DISABLED="${SINK_EXCLUSIONS#*$'\t'}"
EXCLUSION_STATE=absent
if [[ ";${EXCLUSION_NAMES};" == *";exclude-search-terms;"* ]]; then
  EXCLUSION_STATE=present
  IFS=';' read -r -a exclusion_names <<< "${EXCLUSION_NAMES}"
  IFS=';' read -r -a exclusion_disabled <<< "${EXCLUSION_DISABLED}"
  for i in "${!exclusion_names[@]}"; do
    if [[ "${exclusion_names[$i]}" == exclude-search-terms && "${exclusion_disabled[$i]:-}" == True ]]; then
      EXCLUSION_STATE=disabled
    fi
  done
fi
case "$EXCLUSION_STATE" in
  absent) gcloud logging sinks update _Default --add-exclusion "$SEARCH_EXCLUSION" >/dev/null ;;
  present) gcloud logging sinks update _Default --update-exclusion "$SEARCH_EXCLUSION" >/dev/null ;;
  disabled)
    gcloud logging sinks update _Default --remove-exclusions exclude-search-terms >/dev/null
    gcloud logging sinks update _Default --add-exclusion "$SEARCH_EXCLUSION" >/dev/null
    ;;
esac

say "Done"
cat <<MSG
Next:
  1. Mailbox owner adds the SMTP app password (#297):
       printf '%s' '<app password>' | gcloud secrets create smtp-password --data-file=-
     then run this script again to grant the runtime account access to it.
  2. Create the OAuth web client (APIs & Services > Credentials) with authorised JavaScript
     origins ${PUBLIC_ORIGIN} and ${EXTRA_ORIGINS}.
  3. Fill deploy/gcp/production.env (copy production.env.example) and run deploy/gcp/deploy.sh.
MSG
