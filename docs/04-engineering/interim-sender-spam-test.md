# Interim sender: spam-placement test plan

Status: **not run** (pending human action, [#154](https://github.com/falakshah18/au-sports-booking/issues/154)). It needs the team mailbox and real `@ahduni.edu.in` test recipients, so a person runs it, not CI. No email has been sent for it yet.

## Why

For now the app's emails come from the team's own mailbox, a consumer Gmail account (decision A1, [#82](https://github.com/falakshah18/au-sports-booking/issues/82); [#145](https://github.com/falakshah18/au-sports-booking/issues/145)). The sender is not an AU address, so SPF, DKIM and DMARC cannot be set up for `ahduni.edu.in`: Gmail signs and authenticates its own domain (`gmail.com`) only. AU's mail filter may still treat automated mail from an outside consumer account as spam, or show an "external sender" warning.

## Setup

1. Hosting is not chosen yet (F1), so any stack works, a dev machine included. In its `.env` set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_SECURITY=starttls`, `SMTP_USERNAME` (the Gmail address), `SMTP_PASSWORD` (an App password) and `SMTP_FROM=AU Sports Booking <the Gmail address>`; see [security.md](security.md). Keep `EMAIL_DAILY_LIMIT=400` (the default).
2. Leave `SMTP_REPLY_TO` **unset** (decision F6): every email then ends with "Please don't reply to this email. Visit the sports office if you need help." Never set it to the team Gmail; it becomes the sports office's own inbox once the office gives one it reads.
3. Pick 4 to 6 consenting test recipients at `@ahduni.edu.in` (a mix of student and staff accounts, different mail clients) and 1 personal Gmail as a control. Never use real users' addresses.
4. Send from that stack: `docker compose exec api python -m app.cli send-test-email <address>`. Also send one real template to a test account (for example approve a test student on that stack, never on a live one), since the real body, logo and links affect filtering. A handful of sends is enough; stay far below the daily limit.

## Record (one row per recipient)

| Recipient (role) | Sent at | Template | Inbox / Spam / Missing | Delay | Banner or warning shown | "Show original" SPF / DKIM / DMARC result | Footer says "Please don't reply" (real template only) |
|---|---|---|---|---|---|---|---|

Also record the date, the sender address, and how many sends were made. Repeat after the first "Not spam" to see if placement changes. Write the summary into [open item 19](../06-open-items.md).

## If emails land in spam

These are the options to put to the team; the choice is **not decided** (open, item-40 bundle of the decision list, with who owns the team Gmail account):

- **Mark not spam:** tell students to open the email, choose "Not spam", and add the sender to their contacts; say so on the registration and confirmation screens. Cheap, but depends on every user acting and does not help the first email.
- **AU mailbox:** ask AU IT for a sender mailbox on the AU domain. Only the `SMTP_*` variables change, no code ([ADR-005](../05-decisions/ADR-005-email-outbox.md)). Gives SPF/DKIM/DMARC aligned with `ahduni.edu.in`; needs AU approval, and `EMAIL_DAILY_LIMIT` can then be raised (for example `1800` of Workspace's ~2,000 a day).
