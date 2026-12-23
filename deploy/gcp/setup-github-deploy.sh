#!/usr/bin/env bash
# One-time setup that lets the GitHub Actions workflow .github/workflows/deploy.yml deploy to the
# Google Cloud project without a stored key (Workload Identity Federation). Run it once as a
# project Owner, after setup.sh. Idempotent: it skips what exists and re-applies the same settings.
#
#   ./deploy/gcp/setup-github-deploy.sh
#   GITHUB_REPO=<owner>/<repo> ./deploy/gcp/setup-github-deploy.sh   # another repository
#
# It creates:
#   1. a Workload Identity pool and an OIDC provider that trust GitHub, accepting a token only for
#      this one repository, the main branch and the GitHub environment "production";
#   2. a service account (default "github-deploy") that those tokens may impersonate, with the
#      roles deploy.sh needs and nothing else.
# It prints the repository variables to set in GitHub. It never asks for, creates or prints a
# secret: there is no key file, and Secret Manager values are never read.
#
# Which roles are broad, and why (a deploy needs to create and update things, so some are):
#   roles/run.admin               project-wide. Creates and updates the api service and the migrate
#                                 job, runs the job, and opens the api to the public
#                                 (--allow-unauthenticated needs setIamPolicy). Cloud Run has no
#                                 narrower role that does all of that.
#   roles/cloudscheduler.admin    project-wide. Creates and updates the worker-tick job and runs it.
#   roles/cloudbuild.builds.editor project-wide. Starts the image build.
#   roles/firebasehosting.admin   project-wide. Publishes the site and its rewrites.
#   roles/iam.serviceAccountUser  NOT project-wide: only on the runtime, migrate and scheduler
#                                 accounts (so Cloud Run and Scheduler may run as them) and on the
#                                 Compute Engine default account (the identity Cloud Build runs as).
#   roles/artifactregistry.writer on the one repository only.
#   roles/storage.objectAdmin     on the Cloud Build source bucket only, plus
#   roles/storage.legacyBucketReader there (bucket metadata, which builds submit checks first).
#   roles/secretmanager.viewer    project-wide, but it shows secret names and settings, never values.
#                                 deploy.sh only checks that smtp-password exists. The deploy account
#                                 cannot read any secret value.
#   roles/cloudsql.viewer, roles/logging.viewer, roles/serviceusage.serviceUsageConsumer: read-only
#                                 (Cloud Run checks the instance it attaches, Cloud Build log
#                                 streaming, the Firebase CLI).
# It gets no Owner or Editor role, cannot change IAM, and cannot reach the database or its owner
# login (it has no cloudsql.client and cannot read migration-database-url).
#
# Not verified: needs gcloud access. The role list was derived from reading deploy.sh, not from a
# test deploy. If the first deploy stops with "permission denied", the message names the missing
# permission: add the smallest role that has it here and run this script again.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# A Windows checkout or editor may save CRLF, and bash would keep the \r in every value.
# shellcheck source=config.env source-path=SCRIPTDIR
source <(tr -d '\r' <"$HERE/config.env")

GITHUB_REPO="${GITHUB_REPO:-falakshah18/au-sports-booking}" # <owner>/<repository>
GITHUB_ENVIRONMENT="${GITHUB_ENVIRONMENT:-production}"
GITHUB_BRANCH="${GITHUB_BRANCH:-main}"
WIF_POOL="${WIF_POOL:-github}"
WIF_PROVIDER_NAME="${WIF_PROVIDER_NAME:-github-actions}"
DEPLOY_SA_NAME="${DEPLOY_SA_NAME:-github-deploy}"

say() { printf '\n== %s\n' "$*"; }
exists() { "$@" >/dev/null 2>&1; }
fail() {
  printf 'setup-github-deploy.sh: %s\n' "$1" >&2
  exit 1
}

[[ "$GITHUB_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] ||
  fail "GITHUB_REPO must look like <owner>/<repository>, got '$GITHUB_REPO'"

gcloud config set project "$PROJECT_ID" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')"
DEPLOY_SA="${DEPLOY_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
RUNTIME_SA="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
MIGRATE_SA="${MIGRATE_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
SCHEDULER_SA="${SCHEDULER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
COMPUTE_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
BUILD_BUCKET="gs://${PROJECT_ID}_cloudbuild"

say "Enabling APIs"
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com \
  cloudresourcemanager.googleapis.com serviceusage.googleapis.com

say "Workload Identity pool $WIF_POOL"
exists gcloud iam workload-identity-pools describe "$WIF_POOL" --location global ||
  gcloud iam workload-identity-pools create "$WIF_POOL" --location global \
    --display-name "GitHub Actions"

say "OIDC provider $WIF_PROVIDER_NAME (this repository, branch $GITHUB_BRANCH, environment $GITHUB_ENVIRONMENT)"
# A token is accepted only when all three claims match. The deploy job runs in the environment, so
# its token carries the environment's name; a workflow on another branch, in a fork or in another
# repository is refused here, before any service account is involved.
CONDITION="assertion.repository == '${GITHUB_REPO}' && assertion.ref == 'refs/heads/${GITHUB_BRANCH}' && assertion.environment == '${GITHUB_ENVIRONMENT}'"
PROVIDER_FLAGS=(--location global --workload-identity-pool "$WIF_POOL"
  --issuer-uri "https://token.actions.githubusercontent.com"
  --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref,attribute.environment=assertion.environment"
  --attribute-condition "$CONDITION")
if exists gcloud iam workload-identity-pools providers describe "$WIF_PROVIDER_NAME" \
  --location global --workload-identity-pool "$WIF_POOL"; then
  gcloud iam workload-identity-pools providers update-oidc "$WIF_PROVIDER_NAME" "${PROVIDER_FLAGS[@]}"
else
  gcloud iam workload-identity-pools providers create-oidc "$WIF_PROVIDER_NAME" \
    "${PROVIDER_FLAGS[@]}" --display-name "GitHub Actions"
fi

say "Deploy service account $DEPLOY_SA"
exists gcloud iam service-accounts describe "$DEPLOY_SA" ||
  gcloud iam service-accounts create "$DEPLOY_SA_NAME" \
    --display-name "GitHub Actions deploy (deploy.yml)"

say "Letting the repository's workflow act as it"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/attribute.repository/${GITHUB_REPO}" \
  >/dev/null

say "Project roles (see the list at the top of this script)"
for role in roles/run.admin roles/cloudscheduler.admin roles/cloudbuild.builds.editor \
  roles/firebasehosting.admin roles/secretmanager.viewer roles/cloudsql.viewer \
  roles/logging.viewer roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$DEPLOY_SA" \
    --role "$role" --condition None >/dev/null
  printf 'granted %s\n' "$role"
done

say "Artifact Registry repository $AR_REPO (writer, this repository only)"
gcloud artifacts repositories add-iam-policy-binding "$AR_REPO" --location "$REGION" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/artifactregistry.writer >/dev/null

say "Cloud Build source bucket $BUILD_BUCKET"
if exists gcloud storage buckets describe "$BUILD_BUCKET"; then
  gcloud storage buckets add-iam-policy-binding "$BUILD_BUCKET" \
    --member "serviceAccount:$DEPLOY_SA" --role roles/storage.objectAdmin >/dev/null
  # objectAdmin has no storage.buckets.get, and `gcloud builds submit` looks the bucket up before
  # uploading: without this it stops with "forbidden from accessing the bucket" (22 Dec 2026).
  gcloud storage buckets add-iam-policy-binding "$BUILD_BUCKET" \
    --member "serviceAccount:$DEPLOY_SA" --role roles/storage.legacyBucketReader >/dev/null
else
  printf 'The bucket does not exist yet (the first build creates it). Run this script again after\n'
  printf 'one manual ./deploy/gcp/deploy.sh --only backend, or the CI build cannot upload its source.\n'
fi

say "Service Account User, only on the accounts deploy.sh hands to Cloud Run, Scheduler and Build"
for sa in "$RUNTIME_SA" "$MIGRATE_SA" "$SCHEDULER_SA" "$COMPUTE_SA"; do
  if exists gcloud iam service-accounts describe "$sa"; then
    gcloud iam service-accounts add-iam-policy-binding "$sa" \
      --member "serviceAccount:$DEPLOY_SA" --role roles/iam.serviceAccountUser >/dev/null
    printf 'granted on %s\n' "$sa"
  else
    printf 'skipped %s (does not exist: run setup.sh first)\n' "$sa"
  fi
done

PROVIDER_ID="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/providers/${WIF_PROVIDER_NAME}"
say "Done"
cat <<MSG
Set these repository variables (GitHub: Settings > Secrets and variables > Actions > Variables).
They are not secrets:

  GCP_WORKLOAD_IDENTITY_PROVIDER = ${PROVIDER_ID}
  GCP_DEPLOY_SERVICE_ACCOUNT     = ${DEPLOY_SA}

Also set, with the same values as in deploy/gcp/production.env: GOOGLE_CLIENT_ID,
SUPER_ADMIN_EMAILS, SMTP_USERNAME, SMTP_FROM, PRIVACY_CONTACT_EMAIL, and optionally
SMTP_REPLY_TO, SUPER_ADMIN_PERSONAL_DOMAINS, EMAIL_DAILY_LIMIT, GEOFENCE_ENABLED (true switches the
campus check on), GEOFENCE_BUFFER_M, GEOFENCE_MAX_ACCURACY_M.

Then create the GitHub environment "${GITHUB_ENVIRONMENT}" (Settings > Environments) and, if you
want a person to approve each deploy, add required reviewers to it.
Full steps: docs/07-operations/ci-cd.md
MSG
