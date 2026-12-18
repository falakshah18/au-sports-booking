# ADR-012: Verification by 6-Month Renewal (Replaces the Expiry Logic in ADR-003)
> **Note, 14 Dec 2026 ([ADR-014](./ADR-014-sports-office-feedback-dec-2026.md)):** programme and admission year are no longer collected, and the terms are accepted on a separate screen at each renewal (after the approval in the 14 Dec version; since 18 Dec 2026 before the new photos). The 6-month renewal itself is unchanged.

- **Status:** Accepted (2026-12-12). Replaces the `verified_until` computation in [ADR-003](./ADR-003-verification-expiry.md). Decisions #46; #47 is obsolete.
- **Context:** ADR-003 computed `verified_until` as the earliest of `approval date + verification_validity_months` and the end of the academic year `admission_year + program.duration_years`, with every input left unset until the sports department decided. The team has now decided that the system does not try to know when a student graduates.
- **Decision:**
  - **Everyone renews every 6 months** — students, and faculty and staff members who use the same flow. At each renewal the person **accepts the terms and conditions again**.
  - `verified_until` = approval date + `verification_validity_months`, which is **6** (no longer `NULL`). An ID approver may still set or extend it by hand.
  - **Remove** `programs.duration_years`, `system_settings.academic_year_end_month` / `academic_year_end_day` and every computation that uses them. Programmes remain only as a list of names to pick from.
  - **Verification responsibility moves from the system to the Reception Desk:** the Reception Desk (Reception admins and Super admins, see `id_approver_roles`) checks at each approval or renewal that the person still belongs to AU.
  - `admission_year` stays (informational and shown to approvers). The admission year is **not** read from the AU ID number, so #47 is obsolete. An optional **expected graduation year** is informational only. Neither field may drive expiry. *(Amended 13 Dec 2026: the graduation year — `users.graduation_year` — is now required at onboarding, still informational only; it never sets or moves `verified_until`.)*
  - The `EXPIRED` status, the reminder `expiry_reminder_days` before expiry, the expiry sweep and the renewal flow from ADR-003 stay as they are.
- **Consequences:** Simpler rules and fewer settings; graduates lose access within 6 months at most, and only if nobody at the Reception Desk renews them. More renewals for the Reception Desk (roughly every student twice a year). Code, migrations and screens change in #148, #149 and #150.
- **Alternatives considered:** Keep both limits and fill in the settings (rejected: needs a reliable programme list and graduation dates the team does not have). Verify against the AU student system (out of scope, ADR-002).
