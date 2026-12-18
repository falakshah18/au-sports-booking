# V1 Launch Checklist

Project: `sportsbooking-ahduni`
Live URL after deploy: https://sportsbooking-ahduni.web.app
Related issues: #296 (deploy to Firebase Hosting + Cloud Run + Cloud SQL), #297 (send emails from an @ahduni.edu.in mailbox)

Steps 1 and 2 are the blockers. Steps 1, 2, 3 and 5 are done by the project owner. Steps 4 and 6 run the deploy scripts. Step 7 is the handover after launch.

## Order of work

1. Do step 1.
2. Do steps 3 and 5 in parallel (they are independent).
3. Do the first three bullets of step 2 (mailbox, 2-Step Verification, App password).
4. Run step 4.
5. Store the app password (the last two bullets of step 2: store it, then re-run `setup.sh`). It has to come after step 4.
6. Run step 6.
7. Hand over (step 7).

---

## 1. Upgrade Firebase to the Blaze plan

- [ ] Open the Firebase console and select the `sportsbooking-ahduni` project.
- [ ] Click the gear icon, then **Usage and billing**, then **Modify plan**.
- [ ] Choose **Blaze** and attach a billing account.
- Cost: roughly $15-35 a month.
- Why: Cloud Run and Cloud SQL need billing, so nothing deploys without it.

## 2. Set up the sending mailbox (issue #297)

- [ ] Pick one `@ahduni.edu.in` mailbox for the app's emails. A shared address such as `sports-booking@` is better than a person's, so emails keep working when someone leaves.
- [ ] The mailbox owner turns on **2-Step Verification** for it.
- [ ] The owner creates an **App password** in Google Account settings (Security -> App passwords).
- [ ] After step 4 has run, store the password as a secret:

```bash
echo -n "<app password>" | gcloud secrets create smtp-password --data-file=- --project sportsbooking-ahduni
```

- [ ] Run `bash deploy/gcp/setup.sh` again. It only grants the runtime account access to secrets that already exist, so without this re-run the deploy in step 6 fails because the app cannot read `smtp-password`.

Notes:
- Do not paste the app password into chat, issues or commits.
- If the owner cannot see App passwords, the AU Google Workspace admin may have disabled them. The AU IT team would need to enable them. This is the most likely blocker.

## 3. Send the Super admin emails

- [ ] Collect the `@ahduni.edu.in` addresses of the sports office manager and their deputy.
- [ ] Give them to the developer. They become the first Super admins.

## 4. Run the setup

Do this once step 1 is done (steps 2, 3 and 5 are needed later, by step 6). It creates the database, storage and secrets.

Needs:
- `gcloud`, logged in (`gcloud auth login`) as a project **Owner**.
- `psql` 15 or newer, `cloud-sql-proxy` and `openssl` on the PATH.

```bash
bash deploy/gcp/setup.sh
```

- [ ] Setup script finished without errors.

## 5. Create the Google sign-in client

- [ ] In the GCP console for `sportsbooking-ahduni`, go to **APIs & Services -> Credentials -> Create OAuth client ID -> Web application**.
- [ ] Add these two authorised origins:
  - `https://sportsbooking-ahduni.web.app`
  - `https://sportsbooking-ahduni.firebaseapp.com`
- [ ] Set the consent screen to **External**, with the app name and a support email.
- [ ] Publish the app (consent screen -> **Publish app**). While it is in Testing, only listed test users can sign in.
- [ ] Copy the **Client ID** and give it to the developer. It is not a secret.

## 6. Deploy

- [ ] Install `firebase-tools` and `pnpm`, then run `firebase login`.
- [ ] Create the settings file and fill it in:

```bash
cp deploy/gcp/production.env.example deploy/gcp/production.env
```

  Set `GOOGLE_CLIENT_ID`, `SUPER_ADMIN_EMAILS`, and `SMTP_USERNAME` / `SMTP_FROM` to the real mailbox from step 2 (the example values are placeholders). The file is git-ignored.
- [ ] Run the deploy script:

```bash
bash deploy/gcp/deploy.sh
```

- [ ] Open https://sportsbooking-ahduni.web.app and check that sign-in works.
- [ ] Send a test email and check that it arrives. `deploy.sh` does not do this. Run `python -m app.cli send-test-email <address>` as a one-off Cloud Run job, using the api image, settings and secrets (see `deploy/gcp/README.md`).
- [ ] Run `bash deploy/gcp/deploy.sh --print-forwarded-for` and check that `client_ip` in the api log is your own public IP. If it is not, change `TRUSTED_PROXY_HOPS` in `deploy/gcp/config.env` and deploy again. The rate limiter relies on it.

## 7. After launch

- [ ] The sports office runs user acceptance testing (UAT) and signs off.
- [ ] Transfer the project and billing to Ahmedabad University.

---

## Other open issues

- #103 (P1): Privacy notice, consent text and DPDP data handling / ID photo deletion procedure
- #268 (P2): Redraw wireframes AD10 / AM01 (Reception Home) with the Block courts card
