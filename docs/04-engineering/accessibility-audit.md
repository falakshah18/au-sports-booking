# Accessibility audit: WCAG 2.2 AA (#92)

Target: WCAG 2.2 AA ([design-system.md §8](../02-design/design-system.md), NFR-08). This file records what was checked, what failed, what was fixed, and what still needs a person with real assistive technology. Status key: **Pass**, **Fixed** (failed, fixed in the #92 PR), **Finding** (failed, not fixed here: see the list), **Pending (human)**.

## How it was run

- **Regression guard in CI:** `frontend/src/a11y.axe.test.tsx` runs axe-core (WCAG 2.0, 2.1 and 2.2 A/AA rules) in Vitest over every route for every persona (signed out, new, pending, rejected, expired and approved students, Super admin, Reception admin, View only) against the MSW mock backend, plus the confirm-booking sheet open. Any violation fails the test. jsdom has no layout, so colour contrast is off there and is checked in the browser scan below.
- **Real-browser scan (not committed, run by hand):** Chromium, axe-core with the same tag set including colour contrast, 49 route and persona pairs at three viewports (1280, 375 and 320 CSS px) = 147 page runs, in mock mode.
  - **Before:** run on a scratch integration branch (`origin/main` plus the open PRs #240, #241, #242, #243, #244, #245), so the staff screens were the real current UI. 292 violating nodes: `label-content-name-mismatch` 278, `color-contrast` 12, `scrollable-region-focusable` 2 (all serious). The Vitest scan found 0 because it cannot see layout or the label-in-name text join.
  - **After:** run on `origin/main` plus the fixes in this PR (the open-PR screens are not on that branch, so the after run does not cover `/privacy` or the changes in #240 to #243). 237 nodes: `label-content-name-mismatch` only. `color-contrast` and `scrollable-region-focusable` are 0.
  - Every violation found sits in a file that exists on `main`; none came from code that only exists in an open PR.
- **Not covered by the scan:** "real data" mode (needs the Docker stack and #91's fixture users; the mock data has the same shapes), `/onboarding/photos` for a new student (the guard redirects to details until details are saved), and screens with sheets open other than the confirm-booking sheet.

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

## Findings not fixed here

Follow-up issues (label `accessibility`, `P1`) are to be filed by a maintainer; the text for each is below.

1. **Slot and Today-board accessible names vs visible text (2.5.3, serious).** `SlotButton` shows `2:00 PM` then `1 left`; its name is `2:00 PM, Court 1, 1 left, last spot`, so axe sees the visible text as split. The Today board shows `1/4` but the name says `1 of 4 players booked`. Fix: visible text first (`2:00 PM, 1 left, Court 1, last spot`; include `1/4`). It changes the wording the #92 issue asks for ("Court 2, 5 PM, 1 left") and about 55 tests, so it needs a decision and one sweep after the open PRs merge. This is the 237 nodes still reported after the fixes.
2. **No error summary for multi-field forms** (onboarding details, block wizard, add staff). Fields link errors (`aria-describedby`, `aria-invalid`) but nothing takes focus with a list of errors on a failed submit. Add one shared component.
3. **Unavailable slots use `disabled`, not `aria-disabled`.** Screen readers still announce disabled buttons in browse mode, but they leave the tab order, so keyboard users cannot reach "Full" or "Closed" slots to hear why. The #92 issue asks for `aria-disabled`; needs click guards in `SlotButton` and its callers.
4. **History table student-name buttons are 24 px high** (`frontend/src/features/history/HistoryPage.tsx`, changed by open PR #243). Meets 2.5.8 (24 px minimum) but not our 44 px rule. Fix in #243 or after it merges.
5. **Logo link is 125x41 px** in all three headers: meets 2.5.8, 3 px under our rule.
6. **No Playwright axe spec yet.** `frontend/e2e/a11y.spec.ts` needs #91 (Playwright, fixture users, Docker stack). Until then the Vitest scan is the CI guard and the real-browser scan is manual (script in "How it was run").
7. **Charts have no data-table alternative** is not checked: the analytics screen is not wired (#73, no backend).
8. **Emails (#76, #77):** text part, 16 px text, link text and `lang` were not checked here.
9. After "Skip to main content" the URL becomes `#main` but `<main>` has no `tabindex="-1"`, so focus is not moved into it in browsers that do not set the sequential focus starting point (Chromium does; Safari historically did not). Add `tabIndex={-1}` to the four layouts' `<main id="main">`. Verify with VoiceOver first.

## Checklist (automated or scripted checks done here)

| Check                                                                                                                                                             | Result                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| axe, every route x persona, desktop, mobile, 320 px                                                                                                               | Fixed (see above); one open finding (#1)                                   |
| axe, confirm-booking sheet open                                                                                                                                   | Pass                                                                       |
| Skip link present, visible when focused, 3 px `#1D4ED8` ring                                                                                                      | Pass                                                                       |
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
| Toasts in a polite live region (`aria-live="polite"`, `role="status"`); error banners `role="alert"`; dialogs `role="dialog"` / `alertdialog` with `aria-modal`   | Pass (code and axe)                                                        |
| Page titles "<page> · AU Sports Booking" on each route                                                                                                            | Pass (router tests)                                                        |
| Forms: every field has a label; errors linked; required announced (Field.tsx)                                                                                     | Pass; error summary is finding 2                                           |
| Consistent help (3.2.6): Help & how-to in the same nav place for staff                                                                                            | Pass (staff nav, same slot on every staff page)                            |
| Accessible authentication (3.3.8): Google sign-in only, no puzzles                                                                                                | Pass                                                                       |

## Pending: needs a person with real assistive technology

Do not mark these done from a desktop emulation. Use the E2E fixture users only (no real student data).

1. **NVDA + Chrome (Windows reception PC), one full booking journey and one ID check.** Sign in as the approved student fixture. Open Book a court. Tab to a slot: it should read the court, time and spots left. Press Enter, read the sheet, confirm, and confirm "You're in" is announced once. Then as Reception admin: ID checks, open a student, press A and confirm it announces the result, press R and confirm the reason list is reachable; type in the search box and confirm A / R do nothing. Record pass or fail and what was heard.
2. **VoiceOver + Safari (iPhone), one booking journey.** Same steps; swipe through the grid, confirm full or closed slots are announced, the sheet traps the rotor, and the bottom tabs are not covered by focus. Check the skip-link finding (#9).
3. **TalkBack + Chrome (Android), one booking journey.** Same steps; check the Profile link name and the 44 px targets.
4. **Real-device zoom and text size:** 200 % browser zoom and the largest OS text size on a phone.
5. **Poll announcements:** with NVDA, leave /book open for three polls and confirm the grid does not announce every poll, only real changes.
