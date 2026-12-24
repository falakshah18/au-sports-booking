# Cost model

| Document ID | Version | Status | Last updated |
|---|---|---|---|
| OPS-COST-001 | 1.0 | Current | 2026-12-22 |

What the live app costs to run on Google Cloud, what is fixed and what grows with use, and the month-by-month bill for 2027. The same numbers, with charts, are in [cost-model.pdf](cost-model.pdf). Both come from one data file, [`cost-model/inputs.json`](cost-model/inputs.json), through [`cost-model/make_pdf.py`](cost-model/make_pdf.py) (section 9).

## 1. Summary

| | Low | Expected | Peak |
|---|---|---|---|
| Students signed up (of 3,924) | 981 | 1,962 | 3,924 |
| Court slots booked in a teaching month | 30% | 60% | 100% |
| Bookings a day in a busy month | 70 | 140 | 234 |
| Fixed cost a month | INR 1,052 | INR 1,052 | INR 1,052 |
| Variable cost a month, average (highest month) | INR 11 (15) | INR 21 (30) | INR 81 (149) |
| Monthly bill, cheapest to dearest month | INR 981 to 1,087 | INR 993 to 1,103 | INR 1,058 to 1,221 |
| **Year 2027** | **INR 12,753** (USD 138) | **INR 12,883** (USD 139) | **INR 13,598** (USD 147) |
| Year 2027 with 18% GST | INR 15,048 | INR 15,202 | INR 16,045 |
| Cost per booking | INR 0.74 | INR 0.37 | INR 0.24 |
| Cost per signed-up student a month | INR 1.08 | INR 0.55 | INR 0.29 |

- **The bill is almost all fixed.** Cloud SQL (db-f1-micro, 10 GiB SSD, backups) is about 97% of it. It runs all month whether or not anyone books, and db-f1-micro is already the smallest Cloud SQL tier.
- **Use costs almost nothing.** Cloud Run, Hosting, logging and builds stay inside Google's monthly free tiers even when all 18 courts are booked every hour. Cloud Run leaves its free tier only at about 1,053 bookings a day, 4.5 times what the courts can hold. The variable cost is Cloud Run egress and, at Peak, Hosting transfer above 10 GB.
- **The real risk is an outage, not the bill.** A Firebase-generated spend cap of INR 100 on Cloud Run paused the app on 20 Dec 2026 and was lifted for December only. Counted before the free tier, the Expected scenario uses INR 104 to 129 of Cloud Run in each teaching month. Raise or remove the cap before 1 January 2027 (section 7).
- **Allow at least INR 1,500 a month** on the payment mandate: the dearest month is INR 1,301 with GST (Expected), INR 1,441 at Peak.

### 1.1 Conventions

- INR amounts use the FBIL reference rate of **INR 92.6505 per USD** for 22 Dec 2026 [S10]. Prices are Google's USD list prices for Mumbai (asia-south1), read on 22 Dec 2026; an INR billing account is charged at Google's own rate.
- Amounts are **before 18% GST** unless marked. Google Cloud India adds 18% GST for Indian billing addresses [S11]; a GST-registered payer may claim it back as input tax credit (ask the University's accountant).
- A month has its calendar days; hourly items (Cloud SQL) are billed by the hour, GiB-month items over a 730-hour month. GB is 10^9 bytes, GiB 2^30.
- Usage figures are estimates built from the measurements in section 3 and the assumptions in section 5. The billing account could not be read from the project owner's account (no Billing Account Viewer role), so no invoice or billing export was available to check them against.

## 2. What runs, and what it costs

Read from the live project on 22 Dec 2026 with read-only `gcloud describe` and `list` commands.

| Service | Live configuration | Type | INR a month |
|---|---|---|---|
| Cloud SQL `sports-db` | PostgreSQL 16, Enterprise, db-f1-micro (shared vCPU, 0.6 GB), zonal, 10 GiB SSD with auto-increase, 14 daily backups at 02:00 IST, point-in-time recovery 7 days, public IPv4 with connector enforcement | Fixed | 852 + 189 SSD + about 4 backups |
| Cloud Run `api` | 1 vCPU, 1 GiB, request-based billing, min 0, max 2 (service-level cap 3), concurrency 80, startup CPU boost, timeout 300 s | Variable, free tier | 0 |
| Cloud Scheduler `worker-tick` | `* * * * *` Asia/Kolkata, `POST /api/v1/internal/tick`, no retries | Fixed, free (1 of 3 free jobs) | 0 |
| Cloud Run job `migrate` | 1 vCPU, 512 MiB, once per deploy | Free tier | 0 |
| Secret Manager | 4 secrets, 7 active versions (5 enabled, 2 disabled; 6 free) | Fixed | 6 |
| Artifact Registry `sports` | 0.66 GB today (15 images); cleanup keeps the newest 2 plus any younger than 1 day | Fixed | about 1 |
| Cloud Storage | ID photos (Mumbai, 4 objects, 80 KB today); Cloud Build source (US, 17 MB, deleted after 30 days); build logs (US, 4 MB) | Variable | under 1 |
| Firebase Hosting | SPA, `/api/**` and `/invite` rewritten to Cloud Run; 18 MB stored | Variable, free up to 10 GB a month | 0 to 77 |
| Cloud Logging | `_Default` 30 days, search terms excluded; 4 to 16 MB a day | Variable, free up to 50 GiB | 0 |
| Cloud Build | about 1 minute per backend build | Free up to 2,500 minutes | 0 |
| Email | Gmail SMTP, `EMAIL_DAILY_LIMIT=400` | Free | 0 |

### 2.1 The every-minute wake-up

Cloud Scheduler calls the api 1,440 times a day (44,640 in a 31-day month). Each call bills about 0.2 s of one instance (measured: 12 s an hour overnight, when only the wake-up runs). That is 8,928 vCPU-seconds a month, 5% of Cloud Run's free 180,000, and 2.2% of its free 2 million requests, so it costs nothing on the bill. Without any free tier it would cost INR 24 a month.

It keeps one instance warm all day: the instance count never dropped to 0 overnight, so the 8 AM rush meets a running instance. Request-based billing charges that instance only while a request runs, so staying warm is free. Counted before the free tier, though, the wake-up alone is a quarter of the INR 100 spend cap (section 7).

## 3. Measured usage (22 Dec 2026)

Cloud Monitoring, project `sportsbooking-ahduni`, last 5 days (the project went live on 18 Dec 2026). 22 Dec was a heavy testing day.

| Metric | Value | Used in the model as |
|---|---|---|
| api requests a day, 2xx | 25 (18 Dec), 149, 624, 1,834, 6,716 (22 Dec) | Night floor of 60 an hour = the wake-up |
| api billable instance time a day | 56,149 s on 18-19 Dec (min 1 instance, before ADR-016); 338 to 853 s a day since | 0.2 s per wake-up, 0.1 s per user request (563 s for 5,877 user requests on 22 Dec) |
| api data sent to the internet, 22 Dec | 44.0 MB for about 5,877 user requests | 7.5 KB per API answer |
| Hosting data sent a day | 3.8 to 7.3 MB; 79.7 MB on 22 Dec | First visit 0.7 MB (app shell 174 KB compressed, measured, plus images and fonts) |
| Cloud SQL data | 110 MB, growing about 0.2 MB a day | 10 GiB minimum disk is ample |
| Cloud SQL CPU, mean | 8.5% of the shared vCPU | Room to grow |
| Cloud SQL memory, daily peak | 100% | Watch (section 8, item 6) |
| Cloud SQL connections, daily peak | 15 of 50 | Room to grow |
| Logs ingested a day | 1.2 to 15.9 MB | 4 MB a day plus 2 KB per request |
| Cloud Build | 29 builds in 5 days, 56 s each on average | 60 builds a month, 1 minute each |

## 4. Pricing basis

USD list prices for Mumbai, read on 22 Dec 2026. On the Cloud Run, Cloud SQL and Cloud Storage pages the Mumbai figures are in the page's region data behind the region selector.

| Item | Price | Free each month | Source |
|---|---|---|---|
| Cloud Run, request-based: CPU, memory | USD 0.000024 per vCPU-s, USD 0.0000025 per GiB-s (Tier 1; Mumbai is Tier 1) | 180,000 vCPU-s, 360,000 GiB-s | [S1] |
| Cloud Run requests | USD 0.40 per million | 2 million | [S1] |
| Internet egress from Mumbai, Premium tier | USD 0.12 per GiB (first TiB) | 1 GiB in North America only | [S1], [S9] |
| Cloud SQL db-f1-micro / db-g1-small | USD 0.0126 / 0.042 an hour | none | [S2] |
| Cloud SQL SSD / HDD / backups | USD 0.204 / 0.108 / 0.096 per GiB-month | none | [S2] |
| Cloud SQL IPv4 address | USD 0.012 an hour, only while the instance is idle | - | [S2] |
| Cloud Storage Standard, Mumbai | USD 0.02 per GiB-month | 5 GB in three US regions only | [S3] |
| Secret Manager | USD 0.06 per active version (enabled or disabled) | 6 versions, 10,000 accesses | [S4] |
| Cloud Scheduler | USD 0.10 per job | 3 jobs | [S5] |
| Artifact Registry | about USD 0.10 per GiB-month | 0.5 GiB | [S6] |
| Firebase Hosting transfer / storage | USD 0.15 per GB / USD 0.026 per GB | 10 GB a month (360 MB a day on the pricing page) / 10 GB | [S7] |
| Cloud Logging | USD 0.50 per GiB | 50 GiB per project | [S8] |
| Cloud Build | USD 0.006 per minute | 2,500 minutes | [S9] |

Free tiers for Cloud Run, Secret Manager, Cloud Scheduler, Artifact Registry and Cloud Build are per **billing account**, not per project. If other projects share the project's billing account, they share these allowances; this could not be checked (no access to the billing account).

## 5. Assumptions

**Students.** Ahmedabad University has **3,924 students**: UG 3,058, PG 329, PG-Integrated 418 and PhD 119, from its NIRF 2026 data for academic year 2024-25 [S12]. (Careers360 gives about 3,500, undated.) The owner's working assumption is that about half use the app: that is the Expected scenario.

**Courts.** 18 whole courts in 9 sports (`backend/app/seed/courts.py`), open 08:00 to 21:00 in 60-minute slots, booked on the day, one booking per sport per student per day (system settings defaults). So at most **18 x 13 = 234 bookings a day**, whatever the number of students.

| Scenario | Students signed up | Slots booked in a teaching month | Visits per booking | Staff screens open | Other staff requests a day |
|---|---|---|---|---|---|
| Low | 25% (981) | 30% | 2 | 1 for 8 h | 150 |
| Expected | 50% (1,962) | 60% | 2.5 | 1 for 13 h | 300 |
| Peak | 100% (3,924) | 100% | 4 | 2 for 13 h | 600 |

| Quantity | Value | Basis |
|---|---|---|
| API requests per student visit | 20 | Book page about 5 on opening ([performance-budget.md](performance-budget.md#performance-and-cost-22-dec-2026)), the board polled every 15 s for about 2.5 min, the booking and My bookings |
| API requests per open staff screen | 360 an hour | Today board every 15 s, ID-check count every 30 s ([ADR-007](../05-decisions/ADR-007-polling-tanstack-query.md)); no polling in hidden tabs |
| Web app transfer | 0.7 MB on a first visit on 1.3 devices per student; 0.25 MB per device after each of 8 deploys a month | Live site measured; long cache on `/assets/**` |
| ID photos | 0.4 MB per student (front and back, WebP at most 1,600 px) | `backend/app/services/id_card_images.py`; old photos are deleted on re-upload |
| Emails | 1 approval per new student; a reminder and an approval at each 6-month renewal; 2% of bookings cancelled by staff | The only four student emails (`EmailTemplate`); none per booking |

**Academic calendar.** Activity per month follows Ahmedabad University's 2025-26 calendar [S13], assumed to repeat: Winter Semester from early January, end-semester exams from late April, summer break May to July, Monsoon Semester from late July, Diwali break in October, end-semester exams from late November and a break from about 8 December. Sign-ups: 60% of each scenario's students in January (launch), first-years (20%) in August.

| Month | Jan | Feb | Mar | Apr | May | Jun | Jul | Aug | Sep | Oct | Nov | Dec |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Activity (1 = full teaching month) | 0.90 | 0.90 | 1.00 | 0.80 | 0.20 | 0.15 | 0.30 | 1.00 | 0.90 | 0.85 | 0.85 | 0.25 |

## 6. Fixed and variable cost

### 6.1 Fixed: paid every month, even with no users

| Item | Basis | USD a month | INR a month |
|---|---|---|---|
| Cloud SQL instance (db-f1-micro) | USD 0.0126 an hour, all month | 9.20 | 852 |
| Cloud SQL SSD storage | 10 GiB (the minimum) x USD 0.204 | 2.04 | 189 |
| Cloud SQL backups | 14 daily backups and 7 days of logs, about 0.5 GiB (estimate: Cloud SQL does not report the size) | 0.05 | 4 |
| Secret Manager | 7 active versions, 6 free | 0.06 | 6 |
| Artifact Registry | about 0.6 GiB of images kept, 0.5 GiB free | 0.01 | 1 |
| Cloud Scheduler | 1 job, 3 free | 0 | 0 |
| Cloud Storage (build buckets) | about 20 MB | 0 | 0 |
| **Total** | | **11.36** | **1,052** |

The fixed cost changes from month to month only with the number of days: INR 969 in February, INR 1,038 in a 30-day month, INR 1,072 in a 31-day month.

### 6.2 Variable: grows with use (INR in the highest month)

| Item | Low | Expected | Peak | Why it stays small |
|---|---|---|---|---|
| Cloud Run compute and requests | 0 | 0 | 0 | Highest month uses 27,026 / 46,128 / 97,836 vCPU-s of 180,000 free, and 0.23 / 0.42 / 0.93 million requests of 2 million free |
| Cloud Run egress | 14 | 29 | 69 | 7.5 KB per answer, USD 0.12 per GiB, no free allowance in Asia |
| Firebase Hosting transfer | 0 | 0 | 77 | 3.5 / 7.2 / 15.5 GB in the highest month, 10 GB free (API answers counted here as well, to be safe) |
| ID photo storage | 1 | 1 | 3 | 0.4 MB per student |
| Cloud Logging | 0 | 0 | 0 | Under 2 GiB a month of 50 GiB free |
| Cloud Build | 0 | 0 | 0 | About 60 minutes of 2,500 free |
| Email (Gmail SMTP) | 0 | 0 | 0 | Highest month 1,210 / 2,420 / 4,831 emails (July, when January's sign-ups renew), about 40 / 80 / 160 a day against the 400-a-day limit |

## 7. Month by month, 2027 (INR before GST)

| Month | Low | Expected | Peak | Expected with GST | Expected bookings | Expected Cloud Run before free tier |
|---|---|---|---|---|---|---|
| Jan | 1,085 | 1,099 | 1,175 | 1,297 | 3,917 | 118 |
| Feb | 981 | 993 | 1,058 | 1,172 | 3,538 | 107 |
| Mar | 1,087 | 1,103 | 1,205 | 1,301 | 4,352 | 129 |
| Apr | 1,049 | 1,061 | 1,122 | 1,253 | 3,370 | 104 |
| May | 1,078 | 1,083 | 1,096 | 1,278 | 870 | 57 |
| Jun | 1,043 | 1,047 | 1,058 | 1,236 | 632 | 52 |
| Jul | 1,079 | 1,085 | 1,100 | 1,280 | 1,306 | 63 |
| Aug | 1,087 | 1,103 | 1,221 | 1,301 | 4,352 | 129 |
| Sep | 1,051 | 1,064 | 1,150 | 1,256 | 3,791 | 114 |
| Oct | 1,085 | 1,098 | 1,177 | 1,296 | 3,700 | 113 |
| Nov | 1,050 | 1,063 | 1,137 | 1,254 | 3,580 | 109 |
| Dec | 1,078 | 1,084 | 1,098 | 1,279 | 1,088 | 60 |
| **Year** | **12,753** | **12,883** | **13,598** | **15,202** | **34,496** | |

**Spend cap.** The last column is Cloud Run usage counted before the free tier. On 20 Dec 2026 a "Generated spend cap (Firebase Console)" of INR 100 on Cloud Run paused the api ("Billing disabled") when spend reached INR 101; it was lifted for December only ([deploy/gcp/README.md](../../deploy/gcp/README.md#cost-adr-016), issue #310). It was recorded then as counting usage before the free tier. If it does, Expected crosses it in every teaching month, Low (INR 39 to 75) stays under, and Peak (INR 87 to 275) crosses it in ten months. Either way a cap that can pause production is not worth INR 100.

**Sensitivity.** In a 30-day teaching month with Expected behaviour the bill is INR 1,050 with no bookings, INR 1,077 with all 234 slots booked, INR 1,260 at 1,000 bookings a day and INR 2,601 at 3,000, far past what the 18 courts allow. The one step change to plan for is the database tier: db-g1-small costs INR 1,988 a month more. The PDF charts both.

## 8. Optimisation, ranked

| # | Action | Saves a month | Risk | Verdict |
|---|---|---|---|---|
| 1 | Raise or remove the Firebase-generated INR 100 spend cap on Cloud Run (Billing > Budgets and caps). It was lifted for December 2026 only. | Prevents an outage like 20 Dec 2026 | None | Do now (billing owner) |
| 2 | Raise the alerts-only budget from INR 500 to INR 1,500 (alerts at 50, 90, 100 and 150%). INR 500 is below the fixed floor, so it alerts every month. | INR 0; alerts that mean something | None | Do now (billing owner) |
| 3 | Fix the uptime check `api-health`: Git Bash rewrote its path to `/C:/Users/<user>/AppData/Local/Programs/Git/api/v1/health`, which Hosting answers with the app page (200), so it could never fail. Set the path to `/api/v1/health`. | INR 0 (about INR 10 more Cloud Run usage, inside the free tier) | None | **Done 23 Dec 2026** |
| 4 | Destroy the 2 disabled secret versions (`database-url` v1, `smtp-password` v1): disabled versions are billed (7 active, 6 free). | INR 6 | Permanent; check `latest` works first | Do |
| 5 | Delete the leftover Cloud Run job `worker` (created 20 Dec 2026, last run 20 Dec). | INR 0; tidier | None | Do |
| 6 | Stay on db-f1-micro; watch its memory (daily peak 100%) and the api's response times, and move to db-g1-small only if pages slow down at peak. | Avoids INR 1,988 a month | Shared-core tiers have no SLA | Watch |
| 7 | Wake-up every 5 minutes instead of every minute. | INR 0 on the bill; INR 18 less against the cap | Emails up to 5 minutes late | Optional |
| 8 | Cloud SQL SSD to HDD (10 GiB). | INR 89 | New instance, migration and downtime; slower disk | Not now |
| 9 | Stop Cloud SQL 6 hours a night. | INR 10 (a stopped instance pays for its idle IPv4 address) | Breaks the wake-up and the 03:15 purge | No |
| 10 | Fewer backups (14 to 7) or point-in-time recovery off. | Under INR 3 | Shorter recovery window | No |
| 11 | Committed use discount or Enterprise Plus. | None: no discount for shared-core tiers; Enterprise Plus costs more | - | No |

Already done: scale to zero with no always-on worker and no warm instance ([ADR-016](../05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)), 2 images kept, WebP images, one summary request instead of ten on the Book page, no polling in hidden tabs, 30-day log retention. Moving off Cloud SQL would remove most of the bill, but the owner chose to keep Cloud SQL on 19 Dec 2026.

Other risks: Gmail's 400-a-day limit can delay approval emails on a launch day with more sign-ups than that (the outbox sends the rest the next day); and the Firebase Hosting pricing page (360 MB a day) and its guide (10 GB a month) state the free transfer differently.

## 9. Live configuration compared with the repository

| Item | Repository | Live (22 Dec 2026) | Effect |
|---|---|---|---|
| Cloud SQL | `setup.sh`: db-f1-micro, Enterprise, zonal, 10 GB SSD, auto-increase, 14 backups at 20:30 UTC, PITR 7 days, `max_connections=50`, encrypted only, connectors required, maintenance Saturday 21:00 UTC | Same | None |
| Cloud Run `api` | `deploy.sh`: 1 vCPU, 1 GiB, concurrency 80, CPU boost, min 0, max 2, timeout 300 s, request-based billing | Same, plus a **service-level maximum of 3 instances** that no script sets | None: the revision's max of 2 is lower |
| Cloud Run job `worker` | Not in the repository | Exists (stop-gap from 20 Dec 2026, 32 executions) | None while idle; delete it |
| Scheduler `worker-tick` | Every minute, Asia/Kolkata, deadline 300 s, no retries | Same | None |
| Artifact Registry cleanup | Keep the newest 2, delete others older than 1 day | Same; 15 images (0.66 GB) today because the 14 pushed on 22 Dec are younger than a day | About INR 1 until the daily cleanup runs |
| Secrets | README: "disable old secret versions" | 2 disabled versions kept | Disabled versions are billed; destroy instead |
| Logging | `_Default` 30 days, `exclude-search-terms` | Same | None |
| Build source bucket | Delete after 30 days | Same | None |
| `EMAIL_DAILY_LIMIT` | `deploy.sh` default 1,500 | 400 (from `production.env`) | Matches the Gmail sender's limit |
| Uptime check `api-health` | Not scripted | Wrong path on 22 Dec; corrected to `/api/v1/health` on 23 Dec 2026 (section 8, item 3) | None since the fix |
| Budget and spend cap | README: INR 500 alerts-only budget; INR 100 cap to raise or remove | Not readable from the owner's account | Billing owner to check |
| Cost in docs | ADR-016 and `deploy/gcp/README.md`: "about $10 a month" (the README, the handover guide and the launch checklist now quote this page; the ADRs keep their figure as a record) | USD 11.36 (INR 1,052) at Mumbai list prices | Mumbai prices are about 20% above Iowa's; use this page's figure |

## 10. How to re-measure and regenerate

All commands are read-only.

1. Update the measured values in `cost-model/inputs.json` (`measured`), from:
   - Cloud Monitoring, metrics `run.googleapis.com/request_count` and `run.googleapis.com/container/billable_instance_time` (service `api`, daily sums), `run.googleapis.com/container/network/sent_bytes_count`, `firebasehosting.googleapis.com/network/sent_bytes_count`, `cloudsql.googleapis.com/database/disk/bytes_used` and `.../memory/utilization`, `logging.googleapis.com/billing/bytes_ingested`. Metrics Explorer in the console, or the `projects.timeSeries.list` API with `gcloud auth print-access-token`.
   - `gcloud sql instances describe sports-db`, `gcloud run services describe api --region asia-south1`, `gcloud artifacts repositories describe sports --location asia-south1`, `gcloud secrets versions list <secret>` for each secret, `gcloud scheduler jobs list --location asia-south1`.
2. Read the real bill: Billing > Reports for the project, grouped by SKU (needs the Billing Account Viewer role). Compare it with section 6 and replace the estimates.
3. Update prices and the exchange rate in `inputs.json` (`prices`, `fx`) from the sources below when Google changes them.
4. Regenerate the PDF and print the tables for this page:

   ```bash
   cd docs/07-operations/cost-model
   python make_pdf.py --markdown          # needs matplotlib and reportlab
   # or, without them (Git Bash: export MSYS_NO_PATHCONV=1 first), from the repository root:
   docker run --rm -v "$PWD/docs/07-operations:/work" -w /work/cost-model au-test-base \
     uv run --with matplotlib --with reportlab python make_pdf.py --markdown
   ```

   `--png <dir>` also renders each page to PNG (needs `pypdfium2`) for a visual check.

## 11. Sources

All read on 22 Dec 2026.

- [S1] Google Cloud, "Cloud Run pricing", https://cloud.google.com/run/pricing
- [S2] Google Cloud, "Cloud SQL pricing", https://cloud.google.com/sql/pricing
- [S3] Google Cloud, "Cloud Storage pricing", https://cloud.google.com/storage/pricing
- [S4] Google Cloud, "Secret Manager pricing", https://cloud.google.com/secret-manager/pricing
- [S5] Google Cloud, "Cloud Scheduler pricing", https://cloud.google.com/scheduler/pricing
- [S6] Google Cloud, "Artifact Registry pricing", https://cloud.google.com/artifact-registry/pricing
- [S7] Firebase, "Pricing", https://firebase.google.com/pricing, and "Hosting usage, quotas, and pricing", https://firebase.google.com/docs/hosting/usage-quotas-pricing
- [S8] Google Cloud, "Google Cloud Observability pricing", https://cloud.google.com/stackdriver/pricing
- [S9] Google Cloud, "Cloud Build pricing", https://cloud.google.com/build/pricing, and "VPC network pricing" (Premium tier egress), https://cloud.google.com/vpc/network-pricing
- [S10] Reserve Bank of India, FBIL reference rate, INR 92.6505 per USD at 13:00 on 22 Dec 2026, https://www.rbi.org.in/
- [S11] Google Cloud, "VAT/GST overview", https://docs.cloud.google.com/billing/docs/resources/vat-overview
- [S12] Ahmedabad University, NIRF 2026 Overall data submission, https://ahduni.edu.in/site/assets/files/7300/nirf_2026_overall_report-ahmedabad_university_1.pdf
- [S13] Ahmedabad University, Course Catalogue 2025-2026 (academic calendar), https://ahduni.edu.in/site/assets/files/6931/course_catalogue_2025-2026.pdf
