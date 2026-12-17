# Deploying to Firebase (Hosting + Cloud Run + Cloud SQL)

Architecture and its trade-offs are in [ADR-013](../../docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md). Tracking issue: [#296](https://github.com/falakshah18/au-sports-booking/issues/296).

## Once

1. Upgrade the project `sportsbooking-ahduni` to **Blaze** (Firebase console > Usage and billing).
2. Install `gcloud`, `firebase-tools`, `pnpm`, `psql` 15+ and `cloud-sql-proxy`, then sign in with `gcloud auth login` and `firebase login`.
3. `./deploy/gcp/setup.sh` enables the APIs and creates Artifact Registry, Cloud SQL (with roles and backups), the private ID card bucket, the runtime service account and the generated secrets. It is safe to run again.
4. The mailbox owner adds the SMTP app password ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)), then runs `setup.sh` again so the runtime account can read it:
   `printf '%s' '<app password>' | gcloud secrets create smtp-password --data-file=-`
5. Create the OAuth web client in the GCP console (APIs & Services > Credentials):
   - type **Web application**;
   - authorised JavaScript origins `https://sportsbooking-ahduni.web.app` and `https://sportsbooking-ahduni.firebaseapp.com`;
   - consent screen **External**, with the app name and the support email.
6. `cp deploy/gcp/production.env.example deploy/gcp/production.env` and fill it in (client ID, Super admins, sender). The file is git-ignored.

## Every release

```bash
./deploy/gcp/deploy.sh                 # image, migrations, api, worker, hosting, smoke test
./deploy/gcp/deploy.sh --only hosting  # SPA only
./deploy/gcp/deploy.sh --only backend  # image, migrations, api, worker
```

After the first deploy, run `./deploy/gcp/deploy.sh --print-forwarded-for`. Check that `client_ip` in the api log is your own public IP. If it isn't, set `TRUSTED_PROXY_HOPS` in `config.env` so it is, and deploy again.

## Operations

| Task | How |
|---|---|
| Roll back the api | `gcloud run services update-traffic api --region asia-south1 --to-revisions <previous>=100` |
| Roll back the SPA | Firebase console > Hosting > release history > Roll back |
| Restore the database | `gcloud sql backups list --instance sports-db`, then `gcloud sql backups restore <id> --restore-instance sports-db` (or a point-in-time clone with `gcloud sql instances clone ... --point-in-time`) |
| Sign everyone out | Add a new `jwt-secret` version, then `gcloud run services update api --region asia-south1 --update-secrets JWT_SECRET=jwt-secret:latest` (same for the worker pool) |
| Rotate the SMTP password | Add a new `smtp-password` version, then redeploy the backend |
| Logs | Cloud Console > Cloud Run > api / worker > Logs (JSON lines, one per request) |
| Test email | Run `python -m app.cli send-test-email <address>` as a one-off Cloud Run job, with the api image, settings and secrets ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)) |
| Handover | Add AU's owners in IAM and Firebase, move billing to AU's account, then remove developer access |
