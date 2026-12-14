# Interim sender: spam-placement test plan

Status: **not run** (pending human action, [#154](https://github.com/falakshah18/au-sports-booking/issues/154)). Needs the team mailbox and real `@ahduni.edu.in` test recipients, so it is run by a person, not CI.

## Why

Emails are sent from a team Gmail account for now (#82, #145). The sender is not an AU address, so SPF/DKIM cannot be set up for `ahduni.edu.in`: Gmail signs only its own domain. AU's mail filter may therefore put the app's emails in spam.

## Setup

1. Set `SMTP_*` and `SMTP_FROM` (`AU Sports Booking <the Gmail address>`) in the deployment `.env`; see `docs/04-engineering/security.md`.
2. Pick 4 to 6 consenting test recipients at `@ahduni.edu.in` (mix of student and staff accounts, different mail clients) and 1 personal Gmail as a control. Never use real users' addresses.
3. Send from the deployment: `docker compose exec api python -m app.cli send-test-email <address>`. Also trigger one real template (for example a booking confirmation) to a test account, since the real body and links affect filtering.

## Record (one row per recipient)

| Recipient (role) | Sent at | Template | Inbox / Spam / Missing | Delay | Banner or warning shown | "Show original" SPF / DKIM / DMARC result |
|---|---|---|---|---|---|---|

Also record the date, the sender address, and how many sends were made. Repeat after the first mark-not-spam to see if placement changes. Write the summary into `docs/06-open-items.md`, item 19.

## If emails land in spam

- **Mark not spam:** tell students to open the email, choose "Not spam", and add the sender to contacts; add that line to the registration and confirmation screens. Cheap, but depends on every user acting and does not help first emails.
- **AU mailbox:** ask AU IT for a sender mailbox on the AU domain. Only the `SMTP_*` variables change, no code (ADR-005). Gives proper SPF/DKIM/DMARC alignment; needs AU approval and a higher `EMAIL_DAILY_LIMIT` (~2,000/day).

The choice and the owner of the team Gmail account are still undecided.
