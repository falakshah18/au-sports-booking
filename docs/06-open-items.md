# Open Items

Decisions still pending from the team or AU. Anything here is deliberately **not** hardcoded; development proceeds with placeholders where noted.

| # | Item | Needed for | Owner / status |
|---|---|---|---|
| 1 | **Bootstrap admin email(s)** for `ADMIN_EMAILS` | First login as admin | Team to provide |
| 2 | **AU VM details:** public or campus-only, OS, Docker allowed, subdomain (e.g. `sports.ahduni.edu.in`), HTTPS via AU certificate or Let's Encrypt | Production deploy | AU IT |
| 3 | **Sender mailbox** (e.g. `sports-noreply@ahduni.edu.in`) and method: Workspace app password or AU IT SMTP relay | Production email | AU IT |
| 4 | **Official AU logo files + brand guidelines PDF**; verify color tokens against them | Final UI branding | Team / AU |
| 5 | **Verification expiry values:** `verification_validity_months` (6 months proposed by Suryaraj), `academic_year_end` (day & month), and the **program list with durations** (4 yrs most, 5 yrs IMBA / IMBTech / Life Sciences, …) | Automatic `verified_until`; until set, admins enter it manually | Team / sports dept |
| 6 | **Can admission year / course be derived from the AU ID or enrollment number format?** If yes, onboarding can pre-fill or validate it | Less manual checking | Falak to check |
| 7 | **Court capacity / per-player schema** ("how many people") — V1 books the whole court | Possible schema change | Falak to share |
| 8 | **Real list of sports & courts** (placeholders seeded: Badminton ×3, Table Tennis ×2, Basketball, Football, Hockey) | Production data (admins can also enter it in the UI) | Sports dept |
| 9 | **Redraw architecture diagrams** (`docs/03-architecture/assets/*.svg`) for programs, verification expiry, and email outbox | Docs accuracy | Dev team |
