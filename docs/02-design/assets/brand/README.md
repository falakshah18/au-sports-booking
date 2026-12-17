# AU Brand Assets

**The AU logo is not used in the app** (#107, decided 17 Dec 2026; [ADR-010](../../../05-decisions/ADR-010-brand-assets-fonts-icons.md)). The app uses a text wordmark instead, so no logo files are kept here.

## What the app uses instead
- **Wordmark:** the text "AU Sports Booking" in Source Sans 3, weight 700 (`frontend/src/components/brand/Wordmark.tsx`). White on AU Red (`#801214`) in the header and on the sign-in hero; ink (`#1E2222`) on light backgrounds. Where space is tight it shows "AU" and keeps the full name for screen readers.
- **Favicon:** the neutral Lucide `calendar-plus` icon in AU Red (`frontend/public/favicon.svg`).
- **Emails:** no logo or image; the red band holds the same text wordmark.
- **Colours and fonts:** unchanged ([design-system.md](../../design-system.md)); the fonts are the free stand-ins (#95).

## If AU supplies or approves a logo later
Reopen #107 and ADR-010. Check the white version on AU Red, the minimum widths in AU's guidelines (125 px horizontal / 75 px vertical on web), and update the app header, sign-in page, favicon and email layout together.
