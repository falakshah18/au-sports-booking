# Accessibility audit: WCAG 2.2 AA (#92)

Target: WCAG 2.2 AA ([design-system.md §8](../02-design/design-system.md), NFR-08). This file records what was checked, what failed, what was fixed, and what still needs a person with real assistive technology. Status key: **Pass**, **Fixed** (failed, fixed in the #92 PR), **Finding** (failed, not fixed here: see the list), **Pending (human)**.

## How it was run

- **Regression guard in CI (route list read from the router):** `frontend/src/a11y.axe.test.tsx` walks `frontend/src/router.tsx` (`frontend/src/test/routeInventory.ts` reads each page and its `RequireStudent` / `RequireStaff` / `RedirectIfSignedIn` guards), so a new route is scanned without editing the test. For every page it scans every mock persona the guards let in (signed out; new, pending, rejected, expired and approved students; Super admin, Reception admin, View only), the staff without the page's permission (they get "You don't have access"), and the not-found page, on a phone (375 px) and a desktop (1280 px) viewport: `matchMedia` answers for that width and the Tailwind display utilities (`hidden lg:block`, `lg:hidden`) are applied, so axe sees what that viewport shows. The photos step is scanned for a new student with step 1 saved, so the terms tick is on screen; `/terms` is scanned for every student stage. Each scan checks it is still on the requested path (a guard redirect can't be scanned by mistake). Rules: WCAG 2.0/2.1/2.2 A and AA plus axe's heading and landmark rules (`heading-order`, `page-has-heading-one`, `empty-heading`, `landmark-one-main`, `landmark-unique`, `region`, ...), run on the whole document; any violation fails. jsdom has no layout, so colour contrast and target size are not measured there: `frontend/src/styles/contrast.test.ts` checks the token pairs the components use (4.5:1 text, 3:1 control borders and focus rings) and that no component sets text in the low-contrast tokens.
- **Interactions and keyboard (`frontend/src/a11y.interactions.test.tsx`, `frontend/src/components/ui/a11y.components.test.tsx`):** axe with the confirm-booking, cancel-your-spot, staff "Cancel a booking" (errors showing), reject and add-staff sheets open, the account menu open, a toast showing, and the details and photos steps with every error showing; keyboard-only booking (Tab stays in the sheet, Esc closes, focus returns to the slot), the skip link, cancelling a spot without losing focus, Esc in the account menu, and the shared components (field, checkbox and radio-group errors, toasts, unavailable slots, focus return).
- **Real-browser scan (not committed, run by hand):** Chromium, axe-core with the same tag set including colour contrast, 49 route and persona pairs at three viewports (1280, 375 and 320 CSS px) = 147 page runs, in mock mode.
  - **Before:** run on a scratch integration branch (`origin/main` plus the open PRs #240, #241, #242, #243, #244, #245), so the staff screens were the real current UI. 292 violating nodes: `label-content-name-mismatch` 278, `color-contrast` 12, `scrollable-region-focusable` 2 (all serious). The Vitest scan found 0 because it cannot see layout or the label-in-name text join.
  - **After:** run on `origin/main` plus the fixes in this PR (the open-PR screens are not on that branch, so the after run does not cover `/privacy` or the changes in #240 to #243). 237 nodes: `label-content-name-mismatch` only. `color-contrast` and `scrollable-region-focusable` are 0.
  - Every violation found sits in a file that exists on `main`; none came from code that only exists in an open PR.
- **Not covered by the Vitest scan:** "real data" mode (needs the Docker stack and #91's fixture users; the mock data has the same shapes), real rendering (contrast, target size, reflow: the browser scan and the human checks below).

## Fixes in this PR

| Criterion                 | Problem                                                                                                  | Fix                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1.4.3 Contrast            | "Empty" in past Today-board cells: grey `#939598` on `#f2efec` = 2.62:1                                  | `text-slate` (4.77:1). Same for the "Over" slot (grey on canvas)                                                                 |
| 1.4.3 Contrast            | Input placeholder grey on white = 3.0:1 (axe does not test placeholders)                                 | `placeholder:text-slate` (5.93:1)                                                                                                |
| 1.4.11 Non-text contrast  | Input, radio card, stepper, chip, secondary button and toggle-off track used `#ccc6bf` = 1.69:1 on white | New `--color-control: #858a8b` (3.50:1 white, 3.21:1 canvas, 3.05:1 offwhite); `line-strong` is now only for decorative dividers |
| 2.4.11 Focus not obscured | No `scroll-padding`: a focused element could sit under the app bar, bottom tabs or sticky save bar       | `scroll-padding-top/bottom` on `html` from the app bar and tab bar sizes                                                         |
| 2.1.1 Keyboard            | Role matrix scrolls sideways at 320 px but was not focusable (axe `scrollable-region-focusable`)         | `role="region"`, `aria-label`, `tabIndex=0` on the scroll wrapper                                                                |
| 2.5.3 Label in name       | Mobile Profile link: name "Profile" lacked its visible initials                                          | Name is `Profile, <initials>`                                                                                                    |
| 2.5.3 Label in name       | Today board "Empty" cells                                                                                | Name now starts `Empty, no players booked`                                                                                       |
| 2.5.8 / own 44 px rule    | Mobile Profile avatar link 40x40; skip link 32x24                                                        | `size-11`; skip link `min-h-11` when focused                                                                                     |

Fixed in the audit of the #92 PR (each with a failing test first):

| Criterion | Problem | Fix |
| --- | --- | --- |
| 2.4.1 Bypass blocks | "Skip to main content" only changed the URL: `<main>` was not focusable, so focus stayed on the link in Safari | The link moves focus into `<main>` (given `tabindex="-1"`) |
| 2.5.3 Label in name | Slot names put the court between the visible time and status ("2:00 PM, Court 1, 1 left") | Visible words first: "2:00 PM, 1 left, Court 1, last spot" (`slotAccessibleName`) |
| 4.1.2 / issue #92 | Full, closed, limit and past slots were `disabled`, so keyboard users could not reach them to hear why | `aria-disabled="true"`, still focusable; clicks and Enter do nothing. Same for the read-only grid of students not yet approved |
| 3.3.1 / 4.1.3 Errors | Field, checkbox and radio-group errors appeared silently when a form did not move focus (staff "Cancel a booking", add staff, sheets); checkbox errors (photo consent, terms tick) and radio-group errors were not in the control's description | Errors are `role="alert"` and in `aria-describedby`; radios in a group with an error are `aria-invalid` and described by it |
| 4.1.3 / 2.2.1 Toasts | Error toasts were polite and disappeared after 5 s | Two always-present live regions: errors assertive, others polite; an error toast stays until dismissed |
| 2.4.3 Focus order | Closing a sheet whose opener had gone (cancelled spot, removed row) dropped focus on `<body>`, also when the list refetched a moment later | Focus goes back to the opener, else to the page's `h1` in `<main>`; the opener is watched for 10 s after closing |
| 2.4.3 Focus order | Esc in the account menu closed it with focus inside, losing focus | Focus returns to the menu button |
| 1.3.1 Headings | My bookings: card headings were `h3` straight under the page `h1`; the not-found and "no access" pages had no heading | Cards are `h2`; those pages' titles are `h1` |
| Landmarks | The mobile View-only note was outside every landmark; the staff sidebar and the Today roster were two unnamed `aside`s | The note is an `aside` "View only"; the sidebar is "Sports office menu" |
| 1.4.10 Reflow | Long names and emails were cut off with an ellipsis (Profile heading, details step, More, account menu, Staff & roles, ID check manage panel) | They wrap (`wrap-anywhere`) |

## Findings not fixed here

Follow-up issues (label `accessibility`, `P1`) are to be filed by a maintainer; the text for each is below.

1. **Today-board cell names vs visible text (2.5.3).** A cell shows `1/4` but is named "1 of 4 players booked". Student slot names are fixed (see above); the board is being rewired in #242, so its wording is left for one sweep after that merges (`cellAccessibleName` in `frontend/src/features/today/boardModel.ts`).
2. **No error summary component for multi-field forms** (onboarding details, block wizard, add staff). Not required for AA: errors are now announced (`role="alert"`), tied to their controls, and the onboarding steps move focus to the first problem. A shared summary that takes focus is still the nicer pattern; follow-up, not a failure.
3. **History table student-name buttons are 24 px high** (`frontend/src/features/history/HistoryPage.tsx`, changed by open PR #243). Meets 2.5.8 (24 px minimum) but not our 44 px rule. Fix in #243 or after it merges.
4. **Logo link is 125x41 px** in all three headers: meets 2.5.8, 3 px under our rule.
5. **No Playwright axe spec yet.** `frontend/e2e/a11y.spec.ts` needs #91 (Playwright, fixture users, Docker stack). Until then the Vitest scan is the CI guard and the real-browser scan is manual.
6. **Charts have no data-table alternative** is not checked: the analytics screen is not wired (#73, no backend).
7. **Emails (#76, #77):** text part, 16 px text, link text and `lang` were not checked here.
8. **Names with right-to-left or direction-override characters.** A Google account name with U+202E (right-to-left override) can visually reverse the text after it where names sit inside sentences ("Rejected. … will get an email."). Reject reasons already have these characters removed (decision E2); `full_name` does not. Suggest stripping the override characters (U+202A–U+202E, U+2066–U+2069) from `full_name` at sign-in on the backend; isolating names in the UI (`<bdi>`) would also help genuine Arabic or Hebrew names. Needs a decision; not a WCAG failure.
9. **Route changes are not announced.** After a nav link, focus stays on the link and the new `<title>` is set, which meets 2.4.3; screen-reader users are not told the page changed. Check with NVDA (pending item 6) before adding focus-to-heading on navigation.

## Checklist (automated or scripted checks done here)

| Check                                                                                                                                                             | Result                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| axe, every route x persona (list read from the router), phone and desktop, in CI; 320 px in the browser scan | Fixed (see above); open finding 1 |
| axe with sheets, menu, toast and form errors open (confirm booking, cancel spot, staff cancel, reject, add staff, details, photos) | Pass after the fixes |
| Skip link present, visible when focused, 3 px `#1D4ED8` ring, moves focus into `<main>` | Fixed |
| Focus ring on AU-red header is white (`.on-dark`)                                                                                                                 | Pass (CSS); contrast white on `#801214` 10.42:1                            |
| Tab order on /book (sports, earlier times, slots in court then time order)                                                                                        | Pass                                                                       |
| Sheet: focus moves in, Tab stays inside for 12 presses, Esc closes, focus returns to the slot                                                                     | Pass                                                                       |
| ID check shortcuts A / R do not fire while typing in a field (`isTypingTarget`, and not while a modal is open)                                                    | Pass (typed "arR" in the search box: value kept, no action)                |
| Reduced motion                                                                                                                                                    | Pass (animation duration 0.00001 s with `prefers-reduced-motion: reduce`)  |
| 320 px reflow, 49 pages                                                                                                                                           | Pass (no horizontal page scroll; staff tables scroll inside their wrapper) |
| 200 % zoom (640x400 CSS px) on Home, Today, History, Staff, ID checks                                                                                             | Pass                                                                       |
| Text spacing override (1.4.12) on /book at 375 px                                                                                                                 | Pass (no overflow; one clipped element not investigated)                   |
| Contrast of tokens: status colours on their tints 5.8 to 6.6:1, slate on canvas 5.45:1, slate on booked 4.77:1, gold-dark on gold tint 4.65:1, ink on gold 5.57:1 | Pass                                                                       |
| Target size >= 24 px (2.5.8)                                                                                                                                      | Pass; below 44 px items listed in findings 4 and 5                         |
| Dragging (2.5.7)                                                                                                                                                  | Pass: no drag-only actions in the code                                     |
| Toasts: errors in an assertive live region and kept until dismissed, others polite; error banners and field errors `role="alert"`; dialogs `role="dialog"` / `alertdialog` with `aria-modal` | Fixed |
| Page titles "<page> · AU Sports Booking" on each route                                                                                                            | Pass (router tests)                                                        |
| Forms: every field has a label; errors in `aria-describedby` (fields, checkboxes, radio groups) and announced; required announced | Fixed; summary component is finding 2 |
| Consistent help (3.2.6): Help & how-to in the same nav place for staff                                                                                            | Pass (staff nav, same slot on every staff page)                            |
| Accessible authentication (3.3.8): Google sign-in only, no puzzles                                                                                                | Pass                                                                       |

## Pending: needs a person with real assistive technology

Do not mark these done from a desktop emulation. Use the E2E fixture users only (no real student data).

1. **NVDA + Chrome (Windows reception PC), one full booking journey and one ID check.** Sign in as the approved student fixture. Open Book a court. Tab to a slot: it should read the court, time and spots left. Press Enter, read the sheet, confirm, and confirm "You're in" is announced once. Then as Reception admin: ID checks, open a student, press A and confirm it announces the result, press R and confirm the reason list is reachable; type in the search box and confirm A / R do nothing. Record pass or fail and what was heard.
2. **VoiceOver + Safari (iPhone), one booking journey.** Same steps; swipe through the grid, confirm full or closed slots are announced, the sheet traps the rotor, and the bottom tabs are not covered by focus. Check the skip-link finding (#9).
3. **TalkBack + Chrome (Android), one booking journey.** Same steps; check the Profile link name and the 44 px targets.
4. **Real-device zoom and text size:** 200 % browser zoom and the largest OS text size on a phone.
5. **Poll announcements:** with NVDA, leave /book open for three polls and confirm the grid does not announce every poll, only real changes.
6. **Navigation and toasts with NVDA:** follow a bottom tab or sidebar link and note what is announced (finding 9); cancel a spot and confirm the polite toast is read, then trigger an error (cancel after the cut-off) and confirm the assertive one interrupts and stays until dismissed.
