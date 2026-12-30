# AU Native: build spec for the student panel

> **Read §11 first.** This is the handoff spec of 19 Dec 2026. The owner changed several screens on 21–22 Dec 2026 (sign in, Book a court, the confirm sheet, My bookings, Profile, the invite card, the official logo and the "never AU" rule); §11 lists every change, and where it differs from §1–§10, §11 and the app win.

This spec covers the student side of Ahmedabad University Sports Booking: sign in, book, confirm, "You're in!", my bookings, profile and the invite card. Its goal is to rebuild that side in the AU Native design so it matches the prototype exactly. Staff pages are out of scope.

**How to use it:** open `prototype/d/au-native.html` (see README), keep the screenshots in `screens/` next to you, and work through the sections in order. Every measurement below comes from the prototype's CSS, which is in `prototype/d/au-native.html`, `css:` block, scoped `.an`. If this spec and the prototype ever disagree, the prototype wins.

---

## 1. The idea in one paragraph

AU Native is the app as a sibling of ahduni.edu.in: the look the university's own web team would build if they took real care over it.

- **Type:** Playfair Display headings in AU Red. Source Sans 3 for everything you read.
- **Surfaces:** white and stone (#F2EFEC) grounds, thin 1px rules, 2px corners everywhere.
- **Photos:** AU's own facility photos, used as honest editorial pictures with a caption and "Photo: AU".
- **Booking:** time first. You see the evening as a list of hours. Tapping an hour opens it in place to show every court, and each court says its state in words (Available, Booked, Closed · Practice).
- **What it avoids:** illustration, gradients other than a faint tint on the open hour, glass, icons as decoration, and rounded pills.

## 2. Principles (use these to settle anything not covered here)

1. **Words first.** Every state is written as a word. Colour and border only reinforce it, as the app already does (`slotStatus.ts`).
2. **One colour.** AU Red #801214 is the only brand colour on screen. Gold #AE9562 appears only as the hairline inside a selected sport mark. It is never text.
3. **Rules, not boxes.** Group content with 1px rules (#E4E0DB, or ink #1E2222 for a section's top rule), not with cards and shadows.
4. **Serif for names and numbers, sans for everything else.** Playfair is used for page titles, hours, dates in the day strip, venue names, the student's name and avatar initials. Everything else uses Source Sans 3.
5. **2px corners on everything.** That covers chips, buttons, cells, photos, panels and sheets. The only exception is the grab handle on a sheet.
6. **Real photos only.** Each photo has a caption line under it, with "Photo: AU" on the right. Never filter or tint a photo. The only overlay allowed is a dark gradient at the top of a photo, so the white status bar and wordmark stay readable.

## 3. Tokens

The app's `@theme` in `frontend/src/styles/index.css` already has almost everything. `code/tokens.css` lists the small additions.

### Colour, and where each one is used

| Token (existing) | Hex | Used for |
|---|---|---|
| `au-red` | #801214 | Page titles (h1), selected day and chip, open hour, selected court cell, primary button, Change links, active tab, "Yours · Court 2", Sign out |
| `ink` | #1E2222 | Body text, section top rules, available-court cell border, secondary button border, "Keep it" button fill |
| `charcoal` | #434747 | Sub-copy paragraphs (sign-in body, confirm note, help text) |
| `slate` | #5F6566 | Labels, eyebrows, captions, counts ("2 of 5 Avl" label), inactive tabs |
| `line` | #E4E0DB | Hairline rules, chip borders, booked-cell border |
| `offwhite` (stone) | #F2EFEC | Booked cell fill, help panel, inline cancel-confirm panel |
| `gold` | #AE9562 | Inner hairline of a selected sport mark (`on`) only |
| `green` | #166534 (prototype #1B6B3A) | "Avl" in a court cell, "10 Avl", "Booked ✓", "Approved" |
| `danger` | #B42318 | "CANCELLED BY OFFICE" label |
| white | #FFFFFF | Page ground (the student panel moves from `canvas` to white) |
| — | #ADA8A2 (built as #7A7672, see §8) / #B9B4AE | Past hours and days you can't book yet (text only, never on a control you can tap) |
| — | #A9A39C | Dashed border of a closed court cell |
| — | #9A9590 | Sport mark `off` (cancelled booking) |

Overlays: the sheet scrim is `rgba(20,22,26,.48)`. The top gradient on photos runs from `rgba(20,22,26,.5)` to `rgba(20,22,26,0)` over 80–90px. Neither is ever maroon.

### Type (mobile; base 15px)

| Role | Font | Size / line | Weight | Colour |
|---|---|---|---|---|
| Sign-in title | Playfair Display | 36px / 1.1 | 700 | au-red |
| "You're in!" | Playfair Display | 44px / 1.1 | 700 | au-red |
| Page title (Book a court, My bookings, Profile) | Playfair Display | 31px / 1.1 | 700 | au-red |
| Sheet title "Book this court?" | Playfair Display | 29px | 700 | au-red |
| Venue name ("Badminton") | Playfair Display | 22px / 1.1 | 700 | ink |
| Student name (profile) | Playfair Display | 23px | 700 | ink |
| Day-strip date ("19") | Playfair Display, lining nums | 21px | 600 | ink / au-red when selected |
| Hour in the time list ("7:00") | Playfair Display, lining nums | 19px | 600 | ink / au-red when open |
| Booking time in My bookings | Playfair Display | 19px / 1.15 | 600 | ink |
| Wordmark "AU Sports" on photo | Playfair Display | 20px | 700 | white |
| Eyebrow / small caps ("AHMEDABAD UNIVERSITY", "CHECK BEFORE YOU BOOK", day headers) | Source Sans 3, uppercase, 0.11em tracking | 11.5px | 600 | slate |
| Detail-row label ("SPORT", "COURT") | Source Sans 3, uppercase, 0.10em | 11px | 600 | slate |
| Detail-row value | Source Sans 3 | 16px | 600 | ink |
| Body | Source Sans 3 | 15–16.5px / 1.45 | 400 | charcoal |
| Button | Source Sans 3 | 16.5px (15.5 in a 2-up row, 14.5 in a small one) | 600 | — |
| Chip label | Source Sans 3 | 15px | 500 (600 selected) | ink / au-red |
| Court-cell name / state | Source Sans 3 | 15px / 13px | 600 | ink / green |
| Caption | Source Sans 3 | 12.5px / 1.4 | 400 | slate |
| Tab label | Source Sans 3 | 12.5px | 400 (600 active) | slate / au-red |

Set `font-variant-numeric: lining-nums` on Playfair numerals so times line up. The app already uses `tabular-nums` for times.

### Spacing, sizes, radius

- **Page padding:** 20px left and right on phones.
- **Touch targets:** at least 44px for chips, text buttons and Close. Hour rows are 48px and court cells 48px; buttons are 52px (44px for the small ones inside a card).
- **Radius:** 2px everywhere, including the sheet's top corners and the avatar. Replace `rounded-lg`, `rounded-xl`, `rounded-full` and `rounded-t-2xl` in student screens.
- **Rules:** 1px. The top rule of a list or detail block is ink; the rules between rows are `line`.
- **Tab bar:** 84px including the home-indicator area. It has a 1px top rule, and the active tab gets a 2px AU Red bar on top (30% inset from each side).

## 4. Components

New components go in `frontend/src/components/brand/` or `features/booking/`. Restyled ones keep their files.

### 4.1 SportMark (new): `code/SportMark.tsx` + `code/sportMeta.ts`
A plaque with chamfered corners, a double rule, and the sport's initials in Playfair (Bd, Sq, Tt, Fs, Fb, Bb, Lt, Pb, Cr, Vb).
- **Modes:** `line` (default), `on` (selected: red fill, white initials, gold inner rule) and `off` (cancelled).
- **Small sizes:** under 36px it drops the inner rule and thickens the stroke.
- **Sizes used:** 28 in chips, 44 in My bookings, 54 in the confirm sheet, 84 on the share card.
- **Reference art:** all 30 SVGs and a contact sheet are in `assets/sport-marks/`.
- **Accessibility:** always `aria-hidden`; the sport name is always written next to it.

### 4.2 Sport chip: restyle `components/ui/Chip.tsx` (or add a `variant="mark"`) and `SportChips.tsx`
- **Size and layout:** 44px tall, 2px radius, 1px `line` border, padding `0 13px 0 8px`, a 28px SportMark, then the name in 15px/500.
- **Selected:** AU Red border plus a 0.5px inset AU Red ring, AU Red text at weight 600, SportMark `on`. The chip is not filled red. This differs from today's red fill.
- **Row:** scrolls sideways on phones, 8px gap, 12px vertical padding, a 1px `line` rule under it, full-bleed (no side padding cut-off).

### 4.3 Day strip (new): `features/booking/DayStrip.tsx`
- **Layout:** 7 equal columns. Each has a small label (12px slate: "Today", then Sun/Mon…) over the date in Playfair 21px/600. There is a 1px `line` rule under the whole strip.
- **Selected day:** AU Red label (600) and date, plus a 2px AU Red bar on the bottom rule, inset 8px each side.
- **Days outside the booking window:** dimmed to #B9B4AE and not tappable. Use `aria-disabled` and give them the accessible name "Not open yet". This covers days beyond `advance_booking_days` from `GET /settings` / rules.
- **Data:** the API already takes a day: `getSlots(sportId, date)` and `getQuota(date)`. `BookPage` has `viewDate` state today (it is only used by Invite links), so the strip simply sets it.

### 4.4 Venue header (new, replaces the plain sport title above the grid)
- **Layout:** a 96×72 photo (2px radius, `object-fit: cover`), 14px gap, then three lines:
  - the venue name (Playfair 22px),
  - where it is (14px slate),
  - "5 courts · **10 Avl** this evening" (ink, with the number in green 600).
- **Data:** the Avl count is the number of `open` + `last` slots in the visible grid. Photo and `where` come from `sportMeta()` until the API has them.

### 4.5 Time list with hours that open in place: replaces `CourtCard` on phones
This is the heart of AU Native. One row per start time.

- **Top rule:** the list starts with a 1px ink rule.
- **Collapsed row (48px, `line` rule under it):**
  - Left: the hour in Playfair 19px ("7:00") plus "PM" in 12px slate caps.
  - Right, in 14px slate: "**3 of 5 Avl**" (ink), then a chevron pointing down.
  - If the student has this hour, "**Yours · Court 2**" (AU Red 600) and a 1px separator come before the count.
- **Past row (36px):** all text #ADA8A2 (built as #7A7672 for 4.5:1), and the right side just says "Over". It isn't tappable. Fold earlier past hours behind "Earlier", as `CourtsTimesBoard` already does.
- **Open row:**
  - The row: a 3px AU Red bar on the left edge, a faint tint `linear-gradient(90deg,#FBF7F6,#fff)`, the hour in AU Red and the chevron pointing up.
  - Below it, a 2-column grid of court cells (5px gap, 10px bottom padding), then a `line` rule.
  - The last empty grid cell holds the hint "Pick one court. It's yours for the hour." (12.5px slate).
- **Court cell (48px, 2px radius, padding 0 12px):** the court name sits on top (15px/600 ink) and the state underneath (13px).

  | App state (`slotStatus`) | Cell look | Words |
  |---|---|---|
  | `open` / `last` | 1px ink border, white | "Avl" in green 600 |
  | `selected` (sheet open) | AU Red fill, white text, check icon | "✓ Selected" |
  | `full` | Stone fill, `line` border, slate | "Booked" |
  | `blocked` | 1px dashed #A9A39C border, slate | "Closed · {block_reason}" (e.g. "Closed · Practice") |
  | `mine` | Ink fill, white text (same as the Day Sheet "Yours") | "Yours" |
  | `limit` | Amber tint and border, as today | "Limit reached" |
  | `past` | Not shown: the whole hour shows as a past row | — |

- **Behaviour:**
  - Only one hour is open at a time.
  - When the page loads, open the first hour that still has an available court. If nothing is available, open nothing.
  - Tapping a closed row opens it and moves focus to its first available cell.
  - Use `<button aria-expanded>` on the row and a `role="group"` labelled "7:00 PM courts" on the cells.
  - Court cells keep `SlotButton`'s accessible names ("7:00 PM, Avl, Court 3, book the whole court").
  - Keep the deep-link highlight (gold ring) from `SlotCell`.
  - Keep the 15-second polling. If the open hour's selected court is taken by someone else, close the sheet and show the existing "Sorry, someone just booked that court." banner.
- **Desktop (lg and up):** the prototype is phone-only. Keep `CourtsTimesBoard` on desktop and restyle it with the same tokens: Playfair hours as column heads, 2px cells, words in cells, white ground, ink top rule. Or show the time list in a 640px column with the venue photo on the right. Either works; pick one and stay consistent.

### 4.6 Confirm sheet: restyle `ConfirmBookingSheet.tsx` + `components/ui/Sheet.tsx`
- **Sheet:** white, a 3px AU Red top border, 2px top corners. Grab handle 36×4 #D9D4CE (radius 2). Padding `10px 20px 30px`. Scrim `rgba(20,22,26,.48)`.
- **Header row:** the eyebrow "CHECK BEFORE YOU BOOK" on the left; on the right, "✕ Close" in 15px/600 with a 44px target.
- **Title line:** a 54px SportMark `on`, a 14px gap, then "Book this court?" (Playfair 29px, AU Red).
- **Detail rows:** a `<dl>` with an ink top rule. Each row is a 3-column grid `96px 1fr auto`, padding 12px 0, with a `line` rule under it.
  - Rows: SPORT, COURT, DAY ("Today, Sat 19 Dec"), TIME ("7:00 – 8:00 PM"), WHERE.
  - Each row except WHERE has a **Change** link (AU Red, 14px, underline offset 3px). Change closes the sheet and puts focus back on that control: the sport chips, the court cells, the day strip, or the hour list.
- **Note** (14px charcoal): "The whole court, for you and your friends." plus the quota sentence:
  - "This is your second booking today, so it uses the last one." when `remaining === 1`;
  - "This uses 1 of your 2 bookings today." otherwise.
- **Buttons:** primary "Book the court" (52px, AU Red), then the text button "Not now" (48px).
- **Keep as they are today:** the double-submit guard, the 409 handling and focus return.

### 4.7 "You're in!": restyle `BookingSuccess.tsx`
- **Photo:**
  - Full-bleed photo at the top, 262px tall, under the status bar, with the dark top gradient.
  - Under it a caption row: "Badminton hall, University Centre, Level 1" on the left and "Photo: AU" on the right.
- **Status line:** a green check + "Booked" (14px/600), 22px below the caption.
- **Heading:** "You're in!" in Playfair 44px AU Red. Keep the focus-on-heading behaviour.
- **Detail rows** (same `<dl>` as the sheet; no Change links; label column 76px): COURT "Badminton, Court 3", DAY "Today, Saturday 19 Dec", TIME, WHERE.
- **Line** (14px slate): "The whole court is yours. That was your second booking today." Use "You can book 1 more today." when there is quota left.
- **Buttons:** **Invite friends** (primary, share icon), then a 2-up row: **Add to calendar** (secondary, calendar-plus icon) | **Done** (secondary).
  - "Add to calendar" is new: generate an `.ics` file from the booking (start, end, sport, court, where) in the browser.
- **Keep:** the 3-minute Undo toast stays exactly as now. *(Changed 23 Dec 2026, §12: the toast shows for 10 seconds and "You're in!" offers "Undo booking until {time}" for the rest of the window.)*
- **Remove:** the gold "Playing with friends?" box. Invite friends moves up to be the main action.

### 4.8 My bookings: restyle `MyBookingsPage.tsx`, `BookingCards.tsx`, `CancelSpotSheet.tsx`
- **Tabs:** "Upcoming 2" | "Past", 16px, 26px gap. The active tab is AU Red 600 with a 2px AU Red underline; the count is slate 400. Keep the `Segmented` semantics.
- **Grouping:** group by day under an eyebrow ("TODAY, SATURDAY 19 DECEMBER", "SUNDAY 20 DECEMBER").
- **Row:** a 2-column grid `44px 1fr`, 12px gap, with a `line` rule under it.
  - Left: a 44px SportMark.
  - Right: the time (Playfair 19px), then "Badminton, Court 2" (15px), then where it is (13.5px slate).
  - Actions on one line, 44px tall, 22px apart: **Invite friends** (AU Red, share icon) and **Cancel** (ink).
- **Cancel** opens an inline stone panel inside the row instead of a sheet. If you keep the sheet, use the same content.
  - Panel: "**Cancel this booking?**", then "Court 3 at 7 PM goes back to Available and you get the booking back."
  - Two 44px buttons: **Cancel booking** (white, 1px AU Red border, AU Red text) | **Keep it** (ink fill, white).
  - Keep the cutoff rule: past `cancel_until`, show "It's too late to cancel this booking yourself." and no Cancel button.
- **Cancelled by the office** (`CANCELLED_BY_ADMIN`):
  - SportMark `off`, then the label "CANCELLED BY OFFICE" (13px/700, danger, 0.02em tracking).
  - The time struck through and the court, both in slate #5F6566 (5.9:1). The prototype uses #8A8580, which is only 3.6:1 on white, so do not copy that value.
  - Then the reason, quoted, with a 2px AU Red left rule: “Court 4 is closed for floor repairs on Sunday.”, followed by "Sports office, 18 Dec" (12.5px slate). Use `officeReasonForStudent()`.
  - Then a secondary 44px button: **Book another time**, which goes to /book for that sport and day.
- **Cancelled by you** (`CANCELLED_BY_USER`): same as the office version but with the label "CANCELLED" in slate and no quote.

### 4.9 Profile: restyle `ProfilePage.tsx`
- **Title:** "Profile" (page title style).
- **Identity:** a 60px AU Red square avatar (2px radius) with the initials in Playfair 23px white, then the name (Playfair 23px) and email (14.5px slate). An ink rule sits under this block.
- **Detail rows** (label column 96px, value 16px/500, padding 14px 0):
  - ID CHECK "✓ Approved" (green), or the real status with its colour from the existing status logic
  - TERMS "Agreed on 12 Dec 2026"
  - BOOKINGS "2 a day, up to 3 days ahead" (from rules: quota and `advance_booking_days`)
  - SIGNED IN "Google, AU account" *(removed 21 Dec 2026, with the BOOKINGS row)*
- **Help panel:** a white card, 16px padding. A help icon, then "**Need a hand?**", then "Ask about a court, a closure or your ID check at the University Centre Help Desk, 079 6191 1001, or email sports@ahduni.edu.in." (the number and the address are links). *Changed 21 Dec 2026: the old line "Sports office, ground floor, SAC" was wrong; the contacts are the Sports Handbook 2026-27's.*
- **List rows** (52px, `line` rules): "Terms and conditions" (doc icon) and "Sign out" (AU Red 600, log-out icon).
- **Footer:** "Ahmedabad University Sports Booking", centred, 28px below. *(Was "AU SPORTS · AHMEDABAD UNIVERSITY"; never "AU" since 22 Dec 2026.)*

### 4.10 Sign in: `features/auth/LoginPage.tsx` (rebuilt 21–22 Dec 2026)
The handoff's light page with "AU Sports" on the photo was replaced on 21–22 Dec 2026. As built:
- **Phones and tablets (below 1024px):** a dark page (`bg-signin`) on one screen.
  - **Photo:** the University Centre from above fills the top at its own proportions, so it stays sharp, and fades into the page. Portrait phones get a 790 × 930 crop of the 1800 × 930 hero (same pixels and framing) through `<picture>`; the image loads with `fetchpriority="high"`. A soft dark shade at the top keeps the logo readable. Nothing else is written on the photo.
  - **Logo:** Ahmedabad University's official all-white ("reverse") logo, top left, `alt="Ahmedabad University"` ([ADR-020](../../05-decisions/ADR-020-official-logo-and-university-name.md)).
  - **Text block, in thumb reach:** the title "Book a court / on campus." (Playfair, white), then "Reserve courts and sports facilities on the Ahmedabad University campus, and invite fellow students to join you."
  - **Sign-in button:** Google's own button in its white `outline` theme (G logo and Google's wording), never a copy of it; "Use your official @ahduni.edu.in account." under it. The row is at least 52px tall and the box around Google's button fits the height Google draws: 44px for its 40px button (plus the iframe's 2px margins), more for the personalized "Continue as <name>" button a signed-in Google account gets, which a fixed 44px box cut off at the bottom (30 Dec 2026).
  - **Help footer:** a hairline, then **Help Desk** "University Centre, 079 6191 1001" (a phone link) and **Sports Office** "sports@ahduni.edu.in" (a mail link), then "Sports at Ahmedabad University" (the University's sports page, new tab), "Install the app" (where the app can be installed: the browser's install dialog on Chrome, Edge and Samsung Internet, the Add to Home Screen steps on an iPhone or iPad; never in the installed app), "Privacy" and "Terms" (a signed-out visitor signs in first and is then brought to the rules), then one left-aligned line, "Developed by the Centre for Learning Futures" (only the name is the Centre for Learning Futures page, new tab, with "the" outside the underline; one line of words, so a wrapped line breaks only at a space. Since 30 Dec 2026 the same line ends every page instead of the sign-in page only, and keeps the bottom of the window when a page is short — [pages.md](../../02-design/pages.md)). Every footer row starts on the same left edge: Privacy and Terms wrap onto a line of their own rather than being pushed to the right edge (25 Dec 2026). Below lg the two help points are one condensed card (30 Dec 2026, the owner's sketch): a phone icon and **Help Desk**, the number in bold with "University Centre" under it, then a mail icon and **Sports Office**, the address in bold, a hairline between the cells and a globe at the right end that opens the University's sports page (the only way to it there: the words are desktop-only). Under the card, one centred line — "Install the app", "Privacy", "Terms", no middot below lg — and the credit centred under that, about 30px above the card and 28px below the account note. A 320px phone drops the two icons so the address keeps its room (it breaks after the @ at worst, never mid-word), and the number never breaks. The "© {year} Ahmedabad University" line is gone (24 Dec 2026).
  - **Install popup (small and at the bottom, 23 Dec 2026; first built 22 Dec):** the owner found the first card too big on every phone ("check how naknav.in has one, it's small at the bottom"). A small white card fixed to the **bottom** of the screen, 4 seconds after the page opens. Phones: 12px in from both sides and 12px above the bottom edge (plus the home-indicator inset), or 12px above the bottom tabs on Book a court and the staff home (the same `--toast-offset` lift the toasts use). From md (tablets, landscape phones, desktops): the bottom corner, 360px wide, 24px in. 28px corners (rounder than the 24px first card), a 1px `line` border and a soft shadow, so it reads on the dark sign-in photo and on the light pages; a real border in Windows high contrast. No app icon. Content: **"Install the app"** (16px semibold) and one 13px line, then the controls on the right: where the browser can install (Chrome, Edge, Samsung Internet) "Book faster from your home screen." with a pill **Install** button (primary, download icon, 44px) and a round **✕** (44px tap target, 18px icon, named "Close"), about 74px tall on a 390–412px phone (90px when the line wraps at 320px or on desktop). When the card is narrower than 18rem (rem grows with the text size: a 320px phone at 130% text, or 200% text), Install moves to a row of its own under the text so the text is never squeezed (about 187px at 320px and 130%, 366px at 200%). On an iPhone or iPad, one line with the browser's own icons inline, "Tap [Share] **Share**, then [plus-square] **Add to Home Screen**.", a short grey hint "No Share button? Tap ··· first." (Safari on iOS 26 hides Share under ···) and the ✕ in the top corner, about 94px tall; Chrome on iOS says "Share in the address bar"; Firefox, Opera and in-app browsers on iOS are told to open the page in Safari; Firefox and in-app browsers on Android get the same one-line pattern with their own words. No "Later" or "Got it" button any more: the ✕ (or Escape) closes it for that visit to the page. While it shows, the page keeps room for it at the bottom (`--install-card-space`, measured by the card), so the help footer and "Install the app" (and the Google button, when the card was asked for) can always be scrolled above it; nothing on the page moves when it appears. Below lg the sign-in page scrolls inside its own full-height box, not the window, and that box ends in a spacer as tall as the card (a check of the window's scroll reads 0 there; F-05, 25 Dec 2026, was not a bug). A toast gets the same room while it shows (`--toast-space`, 25 Dec 2026), so "A new version of the app is ready" never hides the footer's last link. When it shows (unchanged): never in the installed app or once the browser knows the app is installed; in the browser, on the sign-in page every visit and once per browser session on the first home page after sign-in (Book a court, or the staff home). Never over a modal sheet or a toast, never on other pages. **Never over the Google button (LB-1, 25 Dec 2026):** on an iPhone 15 Pro held sideways (734 x 343) the card sat over "Continue with Google". Now a page marks its one primary action (`data-install-card-keep-clear`, the sign-in button's slot) and the card, shown by itself, appears only where it fits below it: measured as it appears, with the page scrolled to the top (scrolling only moves the button up, away from the card), so it holds at any screen size, text size and language. Where it would cover the button (phones held sideways, 130% text on a 320px phone, 200% text) it does not show by itself, and if the phone is turned, the text grows or the button appears after the card (the page can render after a slow sign-in check) so it would, it goes away for that visit before it is painted (it does not come back when turned upright). If the card's own code cannot load (offline before it was cached), the page carries on without it and does not try again by itself; a tap on "Install the app" tries again, and says "Couldn't load the install steps. Check your connection and try again." if it still fails (25 Dec 2026). "Install the app" still opens it there (it then takes focus and may sit over the button, which can be scrolled clear of it); in Chrome that link opens the browser's own install dialog, as before. Side by side (from lg, the card over the photo) is always clear. On the home pages after sign-in nothing is marked, so it shows as before; the session's one ask is counted only once the card has really appeared. It slides up 24px as it appears (none with reduced motion) and is a non-modal dialog. Shown by itself it takes no focus; asked for with "Install the app" in the sign-in footer (a browser with no install dialog, such as Safari on an iPhone) it takes focus, so a screen reader reads it out, and Escape or ✕ puts focus back on "Install the app" without scrolling the page; the button focuses itself as it is pressed, because Safari does not focus a tapped button (review of #354, 24 Dec 2026).
- **Rater fixes (23 Dec 2026):** one column at most 400px wide (Google draws its button at most 400px), so the logo, text, button and footer share both edges at every width (the screen less 20px each side on phones, centred from 440px); at 1024px and wider the title, text, button and note sit in a white card inset 36px from those edges (the logo and the help footer still touch them), so 200% text grows inside the card instead of spilling out of it (25 Dec 2026). Below 1024px the text block sits on a dark scrim that reaches up behind it, with at least 24px under the logo, so white text never lands on the bright part of the photo (short phones, landscape, 200% zoom); the short-screen type sizes (height 660px or less) apply below 1024px only. The browser bar is near-black (`#0b0c0c`) on this page below 1024px. Focus rings are white on the dark page (blue is 2.9:1 there) and blue on the desktop column. Google's button sits in a fixed 52px box ("Loading Google sign-in…" until it draws, no jump), is redrawn at the new width when the column resizes or the phone rotates, and shows a ring when focused from the keyboard. If it has not drawn 8 seconds after the script was requested, or the script fails, the page says "Google sign-in couldn't load. Check your connection and try again…" with **Try again**; the notice clears as soon as the button draws. On touch screens every footer row is a 44px tap target and no two overlap; the phone number never breaks. Portrait phones download only their own photo, and the hidden logo is never downloaded.
- **Desktop (1024px and wider):** an off-white column on the left (about 42%, at least 460px) with the full-colour official logo at the top and the help footer pinned to the bottom; between them, centred in the free space, a white card holds the title in AU Red (32–48px by the window height, capped so it fits the card's inner width), the same text, Google's button and the account note (16px corners, a 1px `line` border and a soft shadow, 36px side padding, 20–32px top and bottom padding that shrinks on short windows, 25 Dec 2026). The footer carries the same rows as on phones, left-aligned with "Sports at Ahmedabad University": Privacy, Terms, then "Developed by the Centre for Learning Futures" (the words are the Centre's page, new tab; the "© {year} Ahmedabad University" line was removed, 24 Dec 2026). A 1024×600 window still fits the logo, the card and the footer without scrolling. The photo fills the right side, full-bleed, with nothing written over it.
- **Removed:** the "AU Sports" wordmark on the photo, the caption row and "Photo: AU", the "AHMEDABAD UNIVERSITY" eyebrow, the old body line ("Ten sports, one booking app…"), the 01/02/03 steps and "Help: Sports office, ground floor, SAC" (that place was wrong).

### 4.11 Bottom tabs: restyle `layouts/components/BottomTabs`
Three tabs: Book (calendar-plus), My bookings (calendar-check) and Profile (circle-user). Lucide icons at 22px with 1.6 stroke, labels 12.5px. The active tab is AU Red 600 with a 2px bar on top. White ground with a 1px `line` top rule.

### 4.12 Buttons: restyle `buttonStyles.ts`
- **Primary:** AU Red fill, white text.
- **Secondary:** 1px ink border, ink text, white ground.
- **Text:** ink text, no border.
- **All:** 2px radius, height 52 (44 small), 16.5px/600, 9px gap between icon and text.
- **Hover/pressed:** primary goes to `au-red-dark`; secondary gets an offwhite fill.
- **Focus ring:** unchanged (blue, 3px).

### 4.13 Invite card and link preview: `inviteCard.ts`
Today the app draws a **1080 × 1350 PNG on a canvas** for the share sheet. Restyle that canvas in AU Native and keep its size and its no-dependency approach. The layout, top to bottom:
1. "AU Sports" (Playfair, AU Red) on the left and "AHMEDABAD UNIVERSITY" (slate caps) on the right, with an ink rule under them.
2. The venue photo, full width, about 46% of the height, with a white caption tab at the bottom-left: "Badminton, University Centre".
3. A SportMark `on` (84px at 1080 width) beside "YOU'RE INVITED TO PLAY" (AU Red caps, 0.16em tracking).
4. The sport name in Playfair 700, very large.
5. Three columns under an ink rule: DAY / TIME / COURT. The values are in Playfair 600. The label changes with the sport's unit: Court, Table, Net or Ground.
6. Where it is (slate) on the left and `sports.ahduni.edu.in` (AU Red 600) on the right.

The 1200×630 cards in `screens/share-*.png` are the **landscape link-preview version**. Use them only if the backend later serves an `og:image` for invite links. That is a separate, optional backend task: render it on the server, keep it under 300 KB, and put the title in two lines.

## 5. Screen by screen (the student's flow)

| # | Screen | Screenshot | Files |
|---|---|---|---|
| 1 | Sign in | `screens/01-sign-in.png` | `features/auth/LoginPage.tsx`, `GoogleSignInButton.tsx` |
| 2 | Book a court | `screens/02-book.png` | `features/booking/BookPage.tsx`, new `DayStrip.tsx`, new time list (replaces `CourtCard` on phones), `SportChips.tsx`, `QuotaCard.tsx` → the one line "You can book **1 more** today" top right |
| 3 | Book this court? | `screens/03-confirm-sheet.png` | `ConfirmBookingSheet.tsx`, `DetailList.tsx`, `components/ui/Sheet.tsx` |
| 4 | You're in! | `screens/04-youre-in.png` | `BookingSuccess.tsx`, `InviteFriendsButton.tsx`, new `.ics` helper |
| 5 | My bookings | `screens/05-my-bookings.png` | `features/my-bookings/*` |
| 6 | Profile | `screens/06-profile.png` | `features/profile/ProfilePage.tsx` |
| 7 | Invite card | `screens/share-*.png` | `features/booking/inviteCard.ts` |

**Book screen, top to bottom:**
1. The eyebrow "AHMEDABAD UNIVERSITY" on the left, with "You can book **1 more** today" (13.5px slate, number in ink 600) on the right. At zero it reads "Limit reached for today" in amber, and the hours still show.
2. The title "Book a court".
3. The day strip.
4. The full-bleed sport chip row.
5. The venue header.
6. The time list.
7. The tab bar.

Keep these existing pieces of `BookPage`, restyled to the tokens:
- `NoticeBanner`, for "someone just booked" and the office notice.
- The ID-check read-only state, "You can look at the times, but booking opens once your ID is approved.", via `SlotsReadOnlyContext`.
- The empty and error states, and the skeletons (2px radius).

## 6. Copy (exact strings)

Everything comes from the current app unless marked *new*.

| Where | String |
|---|---|
| Sign in *(as built, 22 Dec 2026)* | "Book a court on campus." · "Reserve courts and sports facilities on the Ahmedabad University campus, and invite fellow students to join you." · Google's own button · "Use your official @ahduni.edu.in account." · "Help Desk" "University Centre, 079 6191 1001" · "Sports Office" "sports@ahduni.edu.in" · "Sports at Ahmedabad University" · "Install the app" · "Privacy · Terms" · "Developed by the Centre for Learning Futures" |
| Book | "Book a court" · "You can book 1 more today" · *new* "5 courts · 10 Avl this evening" · "3 of 5 Avl" · "Yours · Court 2" · "Over" · "Avl" · "Booked" · "Closed · {reason}" · *new* "Pick one court. It's yours for the hour." |
| Confirm | *new* "Check before you book" · "Close" · "Book this court?" · "Change" · "The whole court, for you and your friends." · *new* "This is your second booking today, so it uses the last one." · "Book the court" · "Not now" |
| Success | "Booked" · "You're in!" · *new* "The whole court is yours. That was your second booking today." · "Invite friends" · *new* "Add to calendar" · "Done" |
| My bookings | "Upcoming" · "Past" · "Invite friends" · "Cancel" · *new* "Cancel this booking?" · *new* "{Court} at {time} goes back to Available and you get the booking back." · "Cancel booking" · "Keep it" · "Cancelled by office" · "Book another time" |
| Profile *(as built, 22 Dec 2026)* | "Profile" · "ID check" · "Approved" · "Terms" · "Need a hand?" · "Ask about a court, a closure or your ID check at the University Centre Help Desk, 079 6191 1001, or email sports@ahduni.edu.in." · "Terms and conditions" · "How we use your data" · "Sign out" · "Ahmedabad University Sports Booking" |
| Invite card | "You're invited to play" · the app's real address (`window.location.host`; there is no `sports.ahduni.edu.in`) |

Dates are written out the way the app does today. Use "Today, Sat 19 Dec" in the sheet and "Today, Saturday 19 Dec" on success. Times use an en dash with spaces: "7:00 – 8:00 PM".

## 7. Assets

- **Fonts:** `@fontsource/playfair-display` and `@fontsource/source-sans-3` are already installed. Import the weights you need: Playfair 600 and 700; Source Sans 400, 500 and 600. Don't use a Google Fonts CDN.
- **Photos:** `assets/photos/*.jpg` contains AU's own facility photos from ahduni.edu.in, at 400×350. They are good enough for the 96px venue thumbnail and the 400px-wide phone hero. For the sign-in and "You're in!" heroes on desktop, and for the 1080px invite card, **ask AU's media office for the originals or a new shoot** (golden hour, real students mid-play). Serve them as WebP/AVIF under 120 KB each.
- **Sport marks:** draw them in code (`SportMark.tsx`). The SVGs in `assets/sport-marks/` are for reference and design tools. They use `font-family: Playfair Display`, so they only render correctly where that font is installed.
- **Icons:** Lucide (already a dependency): calendar-plus, calendar-check, circle-user, share-2, calendar-plus, x, check, chevron-down, circle-help, file-text, log-out. Stroke 1.6–2.4 as in the prototype. Icons always sit next to a word, never alone, except Close, which has the word too.

## 8. Accessibility checks (must still pass the app's axe and contrast tests)

- **Contrast:**
  - AU Red on white is 10.4:1.
  - Slate on white is 5.9:1.
  - Green #166534 on white is 7.1:1.
  - The dim grey #ADA8A2 drawn for past hours is about 2.3:1. WCAG 1.4.3 has no exception for text that is not a control, and the e2e axe scan fails it, so the app uses #7A7672 (the lightest grey of the same hue at 4.5:1 on white). The rows are still not controls, say "Over", stay out of the tab order and have an accessible name.
- **Focus order:** day strip → sport chips → hours → courts → Change links. Change returns focus to the control it names.
- **Expanding hour rows:** `aria-expanded` and `aria-controls`. Announce "3 of 5 courts available" in the accessible name.
- **Decorative elements:** SportMark and the photos are `aria-hidden` / `alt=""`, because the caption and the name carry the meaning.
- **Motion:** the sheet keeps `animate-sheet-up`. The hour expand is instant or 150ms, and respects reduced motion.

## 9. Open questions for the owner and the sports office

1. Confirm where each sport is played (`sportMeta.where`) and the photo captions, especially "Futsal is on the roof."
2. Can AU's media office share higher-resolution originals of the facility photos (or allow a shoot)?
3. Should the API carry `where` and `photo_url` on each sport, so the office can change them without a release?
4. Do we want a server-rendered `og:image` for invite links (the 1200×630 cards), or is the existing share-image PNG enough?
5. Desktop layout: restyle the courts × times board, or use the time list in a column with a photo? (See 4.5.)

## 10. Done when

- All six phone screens match `screens/0*.png` side by side at 390×844 (DevTools, iPhone 12/13/14 size).
- The invite card follows section 4.13.
- Every slot state in the table in 4.5 appears in a test fixture, and its words show up in a Testing Library assertion. Existing tests in `BookPage.test.tsx`, `slotStatus.test.ts` and `MyBookingsPage.test.tsx` are updated, not deleted.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` and the axe tests pass, and `check:budget` still passes with the new photos.
- It has been tested on a low-end Android phone (Galaxy A51 class) and on an iPhone.

## 11. Changes after the handoff (21–22 Dec 2026)

The owner reviewed the built screens against their own reference on 21 and 22 Dec 2026. These changes win over §1–§10; the reasons are in the [ADR-018 amendment](../../05-decisions/ADR-018-au-native-student-panel.md) and [ADR-020](../../05-decisions/ADR-020-official-logo-and-university-name.md).

- **Name and logo.** Never "AU" in anything users read: the app is "Ahmedabad University Sports Booking" ("Sports Booking" under the home-screen icon). The official logo replaces the "AU Sports" wordmark: full colour on light bars, all-white on AU Red and on the dark sign-in page, the mark alone in compact phone bars. The photo credit on "You're in!" reads "Photo: Ahmedabad University".
- **Corners and ground.** 6px corners (`--radius-au: 6px`) and a warm paper ground (`--color-paper`) inside the student and staff shells; 2px elsewhere. Titles are Playfair 400 in ink, not AU Red.
- **Sign in:** §4.10 as rewritten above.
- **Book a court:**
  - No eyebrow. The quota reads "**2** left today", "**Once** per court today" or "Limit reached for today". Since 23 Dec 2026 it names the sport, as the limit is per sport ("**1** Badminton booking left today", "Badminton: limit reached for today"), says the day on screen ("left on Sat 12 Dec"), and is not shown to a student who can't book yet (§12).
  - The selected day in the day strip is a solid ink chip.
  - Sport photo tiles (`SportTiles.tsx`) replace the chip row (§4.2): the sport's photo, its name and "N Avl" / "0 Avl" for the day on screen.
  - The venue line "University Centre, Level 1 · 4 courts · 11 Avl" replaces the venue header (§4.4).
  - The courts × hours board (`CourtsTimesBoard.tsx`) is the only time view on every screen size; the phone time list of §4.5 (`HourList`) is gone. Courts are rows and hours columns ("4 PM"); on phones it scrolls sideways with the court names pinned. Hours that are over fold behind "Earlier". A hours-down layout for small sports was tried and dropped: the owner kept courts as rows for every sport.
  - A slim scroll track under the sport row and under the board (`ScrollTrackBar.tsx`): its AU Red bar is the part in view; it is hidden when nothing overflows.
  - Board note: up to two closures in one sentence, then "Each slot is one hour." and "Choose an available time to book it." on every screen (it said "Tap" or "Click" by screen width until 23 Dec 2026, and touch iPads got "Click").
  - Cells: Avl is a white box, Yours ink, Booked / Closed / Over text only, the selected cell AU Red; a closed cell shows its reason on a second line. The key is "What the times mean".
- **Confirm sheet (§4.6):** eyebrow "Check and confirm"; the sport's photo with a location pill; the title in Playfair 400; a "Booking" row "The whole court, for you and your friends"; the note "Bring your Ahmedabad University ID card." with the quota sentence; one button that names the court and time ("Book Court 2, 6–7 PM"). No "Not now", no Where row when there is a photo, no sport mark. Detail labels are sentence case in slate; Change is bold AU Red.
- **"You're in!" (§4.7):** title in Playfair 400; secondary buttons with a light border.
- **My bookings (§4.8):** a chip-style Upcoming / Past switch; day headings in sentence case; each booking a white card with the sport's photo (greyed when cancelled); "Cancelled by the Sports Office"; the sign-off "Sports Office, 20 Dec".
- **Profile (§4.9):** white cards; the Bookings and Signed in rows are gone; the help panel as rewritten above.
- **Invite card (§4.13):** a ticket on warm paper: the sport's action photo inset, "You're invited to play", the sport in Playfair 400, Day / Time / Court between hairlines, who booked it and where, the official logo and the app's address. The server's landscape link preview keeps its layout with the new photos.
- **Photos (§7):** the University's own action photos (952 × 640 WebP, 480px copies for tiles) replace the 400 × 350 facility photos; sources in [README.md](./README.md#photo-credits). The Sports Office must agree to showing these students before launch.
- **Fonts as built (22 Dec 2026):** six latin woff2 files: Source Sans 3 400, 600 and 700, Playfair Display 400 and 700 (a 600 in this spec, e.g. the invite card's Day / Time / Court, is drawn with the 700 file), and, until 23 Dec 2026, Roboto 400 for the reading pages ([performance-budget.md](../../07-operations/performance-budget.md)). The student reading pages no longer load Roboto (§12).
- **Reading pages:** the terms and the privacy notice use Playfair headings and, since 23 Dec 2026, the app's body font (Source Sans 3) for the text, with "Last updated {date}"; the terms are numbered clauses. (Roboto, ahduni.edu.in's face, was loaded at 400 only, so its 600 headings were faux bold.)
- **Answers to §9:** where each sport is played and the captions are still our reading (open item 38); higher-resolution photos came from the University's own photos (question 2); the `og:image` preview was built on 20 Dec 2026 (question 4); the desktop keeps the restyled board (question 5).

## 12. Fixes after the live rater tests (23 Dec 2026)

Five raters tested the student panel on the live site on 22 Dec 2026 (small and large iPhones, iPad, Android, desktop, keyboard and screen reader). These changes win over §1–§11.

- **Sheets (`Sheet.tsx`, native variant).** The handle and the eyebrow/Close row stay at the top; the photo, the title and the details scroll in one body; the footer button is outside it and always on screen. The panel is at most 92dvh on phones and 100dvh − 3rem from 768px. The photo is left out on screens under 500px tall (the confirm sheet and "You're in!" leave theirs out under 640px), so in an iPhone held sideways (814 × 380) or at 200% zoom the Book button is reachable. The scroll body is a named region with `tabindex="0"`, so it scrolls from the keyboard. The sheet keeps clear of the notch and the home indicator (left, right and bottom `env(safe-area-inset-*)`; at least 1.5rem from 768px); a sheet with no footer pads below its body and its toasts instead, so both stay above the home indicator (24 Dec 2026).
- **Back closes sheets.** The booking, invite and cancel sheets add one history entry when they open (`useCloseOnBack`, `closeOnBack` prop); Back, Android's included, closes the sheet instead of leaving the page or the installed app. Closing another way takes the entry off again; "You're in!" takes over the confirm sheet's entry, so Back there returns to the board. A Back the sheet refuses (a booking or a cancel on its way) keeps the sheet and its entry, so a later Back still closes it instead of leaving the page; when two close at once (Undo in the toast while the Invite sheet is open on "You're in!") both entries come off; a link from "You're in!" or a sheet to another page replaces its entry, so Back from that page returns to the board once and the next Back leaves Book a court, and the Book tab or the wordmark on "You're in!" closes it like Done (review of #354, 24 Dec 2026). The page steps back off any sheet entry that no open sheet holds: after a reload, or a tab the phone discarded and restored (after Share in the Invite sheet, say), the entries the last page load left, so the first Back leaves Book a court; and since 24 Dec 2026 (round 4) also the entry of a sheet that has closed (by Back, Close or Done) when Forward lands on it, so Forward onto a closed sheet's entry changes nothing and the page's links keep working (before, they did nothing). These entries stay as Forward entries. Staff sheets keep their behaviour.
- **Toasts and sheets.** While a sheet is open a toast shows inside it, just above its buttons (`toastHost.ts`), never over them; it goes back to the bottom of the page when the sheet closes, with the time it had left. The page's two live regions stay in the page while a sheet is open, so a toast shown as a sheet closes (a booking, a cancel from the rail) is read out, and a toast that moves into or out of a sheet is not read out again (review of #354, 24 Dec 2026). Every open sheet keeps its own live regions, also under another sheet, so a toast shown as the top sheet closes is read out in the sheet underneath; a toast shown the moment a sheet opens waits 100 ms for that sheet's regions. A toast's **Dismiss message** puts focus back on the control it came from (in the same sheet), else on the sheet, else on the page heading, never on the page body; **Undo** in a toast inside a sheet keeps focus in that sheet. The booking toast's **Undo** moves focus as it is pressed: to the court it frees on Book a court, or, on another page the toast followed the student to, to that page's heading without scrolling; never to the page body (24 Dec 2026, round 5). The Undo toast shows for 10 seconds (it was 3 minutes and covered the student's own slot and the sheet buttons); for the rest of the undo window "You're in!" offers "Undo booking until 2:23 PM", and My bookings offers Cancel.
- **"You're in!".** No photo under 640px tall, so the title and the actions are on the first screen; 52px buttons; "You can book 1 more Badminton court today"; "Tennis Court" not "Tennis, Tennis Court". Done (or Back) puts focus on the booked cell, now "Yours", or on the page title.
- **Confirm sheet.** "Booking…" is said in a live region that is always in the page; the Book button keeps focus while it spins (`aria-disabled`, not `disabled`); an error scrolls into view. On a narrow screen with large text a "Change" link drops under its value instead of breaking the word ("Badminton").
- **Board.** One tab stop for the whole board; the arrow keys move between times and courts, Home/End to the row ends, Ctrl+Home/End to the corners (a roving tabindex; the table describes it). From 768px two round buttons beside the scroll track scroll most of a screen ("Scroll to earlier times", "Scroll to later times"), and the right edge fades while there are more hours. The page is up to 80rem wide from 1280px. Focus rings show whole (24 Dec 2026): from 768px the board reaches a few pixels past the column on both sides, so the last hour's and "Earlier"'s rings are not clipped; the first hour has room for its ring beside the pinned court names; and a focused cell is never drawn over those names. The board's scroller is positioned (`relative`), so the screen-reader words inside its cells never stretch the page sideways on a phone (24 Dec 2026).
- **Tablets (640–1023px).** The day's bookings and "What the times mean" show under the board in two columns (from 640px, so a Galaxy Tab S4 held upright, 712px, gets them too).
- **Day strip.** Each day is one `aria-label` that starts with the words on the button ("Today 11 December", "Fri 25 December, not open yet"; the comma after the weekday went on 23 Dec 2026, so a speech-input user can say what they see), with a space between the two stacked lines; days are at least 44px wide and the strip scrolls on a 320px phone; "Today" never wraps.
- **High contrast (forced colours).** The selected day uses the system highlight, the selected sport an outline, days not open yet are `GrayText`, and every filled button keeps a `ButtonText` border.
- **Sport tiles.** Names take two lines instead of an ellipsis.
- **Copy.** Booking another day says that day everywhere ("You've used all your bookings on Sat, 12 Dec.", "Your bookings on Sat 12 Dec" on the desktop rail). A student who can't book yet sees their stage: "Your ID is being checked", "Your ID check has ended", "Your photos weren't accepted" (with "Please visit the Sports Office to book again." when re-upload is off); no quota. Cancelling or undoing a booking the student already cancelled in another tab reads as done, "Your … booking is cancelled." or "Booking undone. The court is available again." (the API answers `200`, 23 Dec 2026); one the Sports Office cancelled meanwhile says "This booking is already cancelled." (`BOOKING_ALREADY_CANCELLED`, 409).
- **Terms page.** A rule with a very long word (a pasted link) wraps inside its clause instead of making the page scroll sideways (the clause column is `minmax(0, 1fr)`). A refresh that fails keeps the rules and the tick (24 Dec 2026); when the rules never loaded, **Try again** stays while it tries (and, since round 4, while they load again by themselves; since round 5 a failure from before the page opened shows as loading instead), says "The terms and conditions still didn't load." if it fails again, and moves focus to the heading when it works.
- **Privacy notice changed.** When only the notice changed, the agreement is at the top of /terms, above the rules the student already agreed to; when the rules changed too, a line at the top links to the agreement at the end. The copy says "agree to carry on: booking and your bookings open again once you do", not "before your next booking".
- **ID photos.** The fixed "Send for approval" bar pads the page by its real height (`scroll-padding-bottom`), and a missing photo or tick scrolls its error into view above it; on screens under 500px tall the bar is part of the page, without the note, and the header is not sticky. Picking a photo keeps focus on that tile ("Retake") and says "Front photo added."; "Added" is not shown on a photo the API refused; both tiles' labels and camera buttons line up. Photos under 400px on the short side, and JPEGs cut off before their end, are refused in the browser and by the API; an API refusal marks only the photo it names. The photos picked so far are kept on the device (IndexedDB) until they are sent, for the same student only, so a tab the browser discards while the camera is open does not lose them: only in the tab that picked them and for at most 1 hour after the last pick (a day until the review of #354, 23 Dec 2026; open item 54); a new tab or a reopened browser deletes the copy instead of showing it.
- **Small screens.** The My bookings picture column is in rem; the cancel panel takes the whole card width (under the picture too) and stacks its two buttons when it is narrow; Book a court, Profile and My bookings share one centred column below 1024px (`max-w-2xl`, so the title does not jump between the tabs; Book a court since 24 Dec 2026), and from 1024px Profile and My bookings keep it, from the left, while Book a court uses the full width; a long name breaks between words; one date style on Profile; inline links are at least 24px tall; the page bottom clears the home indicator; the privacy page and the onboarding header clear the status bar in the installed app.
