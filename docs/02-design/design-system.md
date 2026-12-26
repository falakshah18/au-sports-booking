# Design System & Visual Guidelines (Ahmedabad University Brand)

> **Sources of truth:** the official **AU brand guidelines PDF** (colours; the app does not use the AU logo, #107) and the **v2 Penpot wireframes** ([wireframes.md](./wireframes.md)). Brand asset, font and icon choices are recorded in [ADR-010](../05-decisions/ADR-010-brand-assets-fonts-icons.md). Logo files live in [`assets/brand/`](./assets/brand/README.md).

## 1. Visual Philosophy
> **Student pages (20 Dec 2026):** the student side now follows **AU Native** ([ADR-018](../05-decisions/ADR-018-au-native-student-panel.md), full spec in [au-native/SPEC.md](./au-native/SPEC.md)): white ground, 1px rules instead of cards, 2px corners, Playfair for names and numbers, AU's own captioned facility photos, sport marks. The rules below still hold for staff pages; where they differ for students, the AU Native spec wins.
>
> **21–22 Dec 2026 ([ADR-018](../05-decisions/ADR-018-au-native-student-panel.md) amendment, [ADR-020](../05-decisions/ADR-020-official-logo-and-university-name.md)):** the staff pages take the AU Native look too (the AU Red bar stays). Inside the student and staff shells the ground is warm paper (`--color-paper: #faf8f5`) and corners are 6px (`--radius-au: 6px`; 2px elsewhere); titles are Playfair Display 400 in ink, not AU Red; the University's own action photos replace the facility photos; the terms and privacy pages read in `--font-au-body` (Roboto 400, as on ahduni.edu.in, from 21 Dec 2026; the body font Source Sans 3 since 23 Dec 2026); the selected chip is solid ink. The app shows the official Ahmedabad University logo and never calls the University "AU" (section 5). The sign-in page has its own dark ground (`--color-signin: #0b0c0c`).

- **Calm and institutional:** warm off-white canvas, white cards, thin warm-grey lines, and AU Red used sparingly for the header, the one primary button on each screen, and the current selection.
- **Words first:** every state is written as a word ("Avl" / "Available", "Booked", "You're in"). Colour and icons support the word; they never replace it.
- **Big and simple:** large tap targets and readable text for students on phones between lectures and for reception staff at the sports desk.

## 2. Colour Tokens

### 2.1 Brand colours (from the AU brand guidelines)
| Token | Hex | Use |
| :--- | :--- | :--- |
| `au-red` | `#801214` | Primary. App header background, primary buttons, selected sport chip, active nav item, selected slot border. White text on AU Red is 10.4:1. Hover and pressed states use `au-red-dark` `#650E10`. |
| `charcoal` | `#434747` | Strong secondary text and dark icons (9.4:1 on white). |
| `gold` | `#AE9562` | Accent only: the staff role tag (gold pill), avatars and the "hint" banner tone, always as a tint (`gold-tint`) with `gold-dark` `#7D6A43` text. **Never use plain gold for text on white** (2.9:1). |
| `grey` | `#939598` | Decorative only (illustration strokes, separators). Not for text (3.0:1 on white). |
| `offwhite` | `#F2EFEC` | Light brand surface; secondary text on the AU-red header (9.1:1). |

> The earlier draft used `#9E1B32` ("AU Crimson") and generic Tailwind greys. Those values were wrong and must not be used. The app switches Tailwind's default palette off (`--color-*: initial`), so only the tokens in this section exist.

### 2.2 Neutrals
| Token | Hex | Use |
| :--- | :--- | :--- |
| `ink` | `#1E2222` | Body text and headings (16.1:1 on white). |
| `slate` | `#5F6566` | Secondary text, captions, timestamps (5.9:1 on white, 5.5:1 on canvas). |
| `control` | `#858A8B` | Borders of inputs, chips and toggles, so field edges meet the 3:1 non-text contrast rule on white, canvas and offwhite. |
| `canvas` | `#F7F5F2` | Page background. |
| `white` | `#FFFFFF` | Cards, sheets, dialogs, tables. |
| `line` | `#E4E0DB` | Dividers, card outlines, table rules. |
| `line-strong` | `#CCC6BF` | Decorative dividers only. Not for input borders. |
| `au-red-tint` | `#F8ECEC` | Selected slot and selected row background; active nav background. |
| `gold-tint` | `#F6F1E7` | Hint cards and the rules box. |

### 2.3 Status colours (always with an icon and a word)
| Status | Text / icon | Tint (fill) | Line (border) | Typical use |
| :--- | :--- | :--- | :--- | :--- |
| Success (`green`) | `#166534` | `#EEF9F1` | `#93D3A8` | Open slots, "Approved", "Approve ID" button (white on green 7.1:1) |
| Warning (`amber`) | `#8A5300` | `#FFF5DC` | `#EDC872` | Limit reached, expiring-soon notices ("Ends in 12 days") |
| Danger (`danger`) | `#B42318` | `#FEF1F0` | — | Errors, destructive buttons (white on danger 6.6:1), "Rejected" |
| Info (`blue`) | `#1D4ED8` | `#EEF3FF` | — | "You're in" (your own booking), information banners, focus ring |
| Booked (`booked`) | — | `#E9E6E2` | — | Booked slots (slate text 4.8:1, ink text 12.9:1) |
| Blocked / closed (`blocked`, `blocked-line`) | — | `#EEF0F2` | `#9AA1A8` **dashed** | Admin blocks ("Closed · Practice") |

Contrast ratios above were checked against WCAG 2.2 AA (4.5:1 for normal text, 3:1 for large text and UI parts).

## 3. Typography
| Role | Font | Weight | Size / line height | Notes |
| :--- | :--- | :--- | :--- | :--- |
| Page title, greeting | **Playfair Display** (stand-in for Zarah) | 700 (student and staff shells since 21 Dec 2026: 400, ink) | 28/34 mobile, 32/40 desktop (student pages: 31/34) | Page titles and greetings. On student pages (AU Native) also hours, dates in the day strip, venue names, the student's name and sport-mark initials, with lining numerals. Never for buttons or body text. |
| Section heading | Source Sans 3 | 700 | 18/24 | |
| Body | **Source Sans 3** (stand-in for Bliss 2) | 400 | 16/24 | Minimum 15 px for dense staff tables. |
| Labels, buttons, tabs | Source Sans 3 | 600 | 16/20 | Buttons start with a verb. |
| Emphasis, numbers | Source Sans 3 | 700 | as context | Stat tiles. |
| Caption | Source Sans 3 | 400 | 14/20 | Secondary metadata only; never the only place important information appears. |
| Reading text (terms, privacy notice) | Source Sans 3 (`--font-au-body`) | 400 | 16–17 / 1.6 | Headings there are Playfair. Roboto 400 from 21 to 23 Dec 2026, as on ahduni.edu.in; dropped because only 400 was loaded, so its 600 headings were faux bold (live rater tests; open item 50). |

- **Times and counts** use `font-variant-numeric: tabular-nums` so columns line up. Times are written 12-hour with AM/PM ("2:10 PM"), in IST.
- **Brand fonts:** AU's brand fonts are **Zarah** (headlines) and **Bliss 2** (secondary). The brand guidelines PDF has no embedded fonts (all text is converted to outlines), so the fonts **cannot be extracted** from it. Both are commercial fonts and need **AU web licences** before they can be used on the site. Until then we use the free stand-ins above (open question in [Open Items](../06-open-items.md)).
- **Self-hosted:** fonts are installed from npm with `@fontsource/playfair-display` (weights 600, 700; 600 replaced 500 for AU Native's hours and dates, keeping five font files) and `@fontsource/source-sans-3` (weights 400, 600, 700) and bundled by Vite. **No Google Fonts CDN** — it would send every visitor's IP address to Google and would need extra domains in our Content Security Policy. Fontsource files use `font-display: swap`, so text shows immediately in the fallback font.
- **Swapping in the licensed fonts later** means changing only the two `--font-*` tokens in §9 and the font files.

## 4. Icons
- **Library:** [Lucide](https://lucide.dev) via `lucide-react` (tree-shaken; only imported icons are bundled). Stroke width 2 px, 20 px in buttons and lists, 24 px in navigation.
- **Always labelled:** every icon sits next to a visible text label. No icon-only buttons, except the close (`x`) button in sheets and dialogs, which still has an `aria-label`. Icons next to a label are `aria-hidden="true"`.
- **Colour:** icons take the colour of their text.

| Meaning | Lucide name | Meaning | Lucide name |
| :--- | :--- | :--- | :--- |
| Book | `calendar-plus` | Undo / cancel | `undo-2` |
| My bookings | `calendar-check` | Invite friends | `share-2` |
| Profile | `circle-user` | Whole court | `land-plot` |
| Home | `house` | Super admin | `shield-user` (was `shield-check` until 22 Dec 2026) |
| Today | `calendar-clock` | Admin | `user-cog` (was `user-check`) |
| ID checks | `id-card` | Sports & courts | `land-plot` |
| Block courts | `ban` | Booking rules | `sliders-horizontal` |
| Players | `users` | History & export | `history` |
| Rules & regulations | `file-text` | Activity log | `list-checks` |
| Privacy notice (staff) | `shield-check` | Staff booking mark | `user-check` |
| Photo tips | `scan`, `scan-text`, `sun-dim` | — | — |
| Warning | `triangle-alert` | — | — |
| Success | `circle-check` | Time | `clock` |
| Court (block lists, confirm sheet) | `map-pin` | Photo | `camera` |

Retired on 14 Dec 2026 ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)): `eye` (View only), `user-x` (No-show), `graduation-cap` (Programmes), `circle-help` (Help & how-to).

Other icons used: `lock` (limit reached), `ellipsis` (More), `log-out` (Sign out), `download` (export), `info` (information banner), `x` (close).

## 5. Logo & Header
- **Official logo (22 Dec 2026, [ADR-020](../05-decisions/ADR-020-official-logo-and-university-name.md); supersedes the "no logo" rule of #107, 17 Dec 2026):** `<Wordmark>` shows Ahmedabad University's official logo as an image (`alt="Ahmedabad University"`): the all-white reverse version on AU Red and on the dark sign-in page, the full-colour version on light bars, the mark alone in compact phone bars. The app's name is **Ahmedabad University Sports Booking** ("Sports Booking" under the home-screen icon); nothing students or staff read says "AU". See [`assets/brand/README.md`](./assets/brand/README.md).
- *Before 22 Dec 2026:* the text wordmark "AU Sports Booking" (Source Sans 3, 700), never the logo.
- **Header:** AU Red bar with the white logo on the left (a link named "Ahmedabad University Sports Booking home"), and the user's avatar on the right. On phone app bars that also show a page title, only the University's mark is drawn next to the title. Staff headers also show their role tag (gold pill). Since 25 Dec 2026 the phone bars are at least 56px (`--spacing-appbar`) rather than exactly that: at 200% text they grow taller instead of spilling past the screen's edge (F-06); the New block wizard's bar too, since round 3 of the QA (26 Dec 2026). In the bars with the full logo (sign-up and status pages, with the account menu and no title; staff booking a court) the logo, a picture of text, is drawn at most 40px tall and shrinks beside large text. The staff phone bar draws the mark alone (2rem) in a 2.75rem home link (44px at normal text, 88px at 200%), then the page title and the role tag: the title wraps instead of being cut off, and when less than 8rem would be left for it (200% text on a phone, where it showed one letter and "…") it takes a row of its own under the mark and the role tag (round 2 of the 25 Dec QA). The role tag is left out where it cannot sit beside the mark (below 360px, and at 200% text on a 360 to 374px phone, where it took a row of its own; round 3): the role shows on More. That bar publishes its real height as `--staff-appbar-height`, which History's sticky column names and the page's scroll padding use; from lg the scroll padding keeps the 4rem desktop bar, and on History it also keeps the sticky column names' row, so keyboard focus never lands under either (round 3). The onboarding layout also has a titled bar (Back or the mark, a wrapping title, "Step X of Y" or Sign out), but no route uses it at present. **Student pages (AU Native, ADR-018):** no app bar on phones; on desktop a white bar with a bottom rule, the full-colour logo, text links with an AU-red underline and a square initials avatar.
- **Icons:** favicon, Apple touch icon and PWA icons are the University's mark on white (were the Lucide `calendar-plus` glyph on AU Red until 22 Dec 2026). `pnpm brand:build` rebuilds them from `frontend/scripts/brand/ahmedabad-university-mark.png`, including `frontend/public/favicon.ico` (the 32 px icon as an ICO, for browsers and bots that ask for `/favicon.ico`).
- **Emails:** no logo image (many mail apps block images); the header band reads "Ahmedabad University Sports Booking" in text.

## 6. Slot States

### 6.1 Student slot button (`<SlotButton>`, see [components.md](./components.md))
Driven by the slots API `state` field. One booking is the whole court ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)), so there are no spot counts, no dot meter and no "last spot". Each state has a word and an icon. The single source of the wording and styles is `frontend/src/components/ui/slotStatus.ts`.

| State | API `state` | Text shown | Icon | Look | Can tap? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Available | `open` (and `last`, which looks the same) | "Avl" (grid cell) / "Available" (legend) | `circle-check` | White, 1px ink border, ink "Avl" (AU Native court cell) | Yes |
| Booked | `full` | "Booked" (screen readers add "by someone else") | `users` | Stone fill `#F2EFEC`, line border, slate text | No |
| Yours | `mine` | "Yours" | `check` | Ink fill, white text | Yes — opens your booking (Invite friends, Cancel) |
| Closed | `blocked` | "Closed · {reason}" ("Closed · Practice"), or "Closed" | `ban` | White, dashed `#A9A39C` border, slate text | No |
| Limit reached | `limit` | "Limit reached" | `lock` | Amber tint, amber line, amber text | No — the quota line above the grid says why ("You've used your 2 bookings today") |
| Over | `past` | "Over" | `clock` | On phones the whole hour is a dim row reading "Over"; earlier ones fold under "Earlier times" | No |
| Selected | client-side | "Selected" | `check` | AU-red fill, white text | Confirm sheet/dialog is open |

- On phones the student picks an hour first: each hour is a row ("7:00 PM · 3 of 5 Avl") that opens in place to show every court as a cell with its state in words (AU Native, `HourList`). Desktop keeps the courts x times board with the same cell looks.
- Students never see who booked another court.
- Non-tappable states are buttons with `aria-disabled="true"` (not `disabled`): they stay in the tab order, so keyboard and screen reader users reach them and hear why, e.g. "4:00 PM, Booked, Court 2"; a click or Enter does nothing. The name starts with the visible words (time, then status) so speech users can say what they see (WCAG 2.5.3).
- *Until 14 Dec 2026 this table had "N left" with a dot meter, an amber "Last spot" state and whole-court "Available". They were removed with shared courts.*

### 6.2 Staff "Today" board cell
| Cell | Shows | Look |
| :--- | :--- | :--- |
| Booked | The booker's short name ("Aisha V.") | Booked fill |
| Available | "Avl" (desktop cell) / "Available" (mobile & legend) | White with a charcoal border |
| Blocked | `ban` + reason ("Practice") | Blocked fill, dashed border |
| Current hour | Column header labelled **"Now"** | AU-red header marker |
| Past hours | Muted | Muted |
| Selected | Roster panel open for this cell | 2 px AU-red border |

The board key (`<BoardKey>`) reads "Available — students can book", "Booked — shows who booked the court" and "Closed by the office". There are no player counts, bars or no-shows (removed 14 Dec 2026).

## 7. Spacing, Radius & Elevation
- **Spacing:** 4 px base (Tailwind's default `--spacing: 0.25rem`). Common steps: 4, 8, 12, 16, 24, 32, 48. Mobile screen padding 16 px; card padding 16 px; desktop page padding 32 px.
- **Radius:** buttons and every student-page element (chips, court cells, sheets, photos, panels) use **2 px** (`rounded-au`, AU Native). Staff pages otherwise keep: 8 px (`rounded-lg`) inputs and slot buttons; 12 px (`rounded-xl`) cards and panels; 16 px (`rounded-2xl`) top corners of bottom sheets and all corners of dialogs; fully round for chips, pills and tags.
- **Elevation:** flat by default (cards use a `line` border, not a shadow). Shadows only for things that float above the page: bottom sheets, dialogs, toasts and the sticky save bar (Tailwind `shadow-lg` / `shadow-xl`). Sheets and dialogs dim the page with ink at 55% opacity.

## 8. Accessibility Rules
- **Target:** WCAG 2.2 AA.
- **Tap targets:** at least **44 × 44 px** (48 px for primary actions on mobile, e.g. Approve / Reject, slot buttons, bottom tabs). At least 8 px between neighbouring targets; on mobile, Approve and Reject are kept apart.
- **Text size:** body text **16 px** (minimum 15 px in dense staff tables); nothing below 14 px. Layout must survive 200% zoom and text-only zoom.
- **Colour is never the only signal:** every state has a word, plus an icon or meter. Errors say what went wrong and how to fix it.
- **Contrast:** 4.5:1 for normal text, 3:1 for large text, icons and input borders (see §2).
- **Every icon has a visible text label** (see §4).
- **Keyboard (desktop):** everything reachable with Tab, in a logical order; visible focus ring (3 px `#1D4ED8` outline with 2 px offset; white on the AU-red header). The browser's own date and time fields get the same ring while any of their parts has focus (`:focus-within`), including Chrome's AM/PM and a date's calendar button; one rule in `index.css` covers every such field (25 Dec 2026, F-10). Sheets and dialogs trap focus, close with Esc and return focus to what opened them. ID checks also support **A** (approve), **R** (reject) and **→** (next student).
- **Screen readers:** semantic HTML first (`button`, `nav`, `table`, headings in order). Grid refreshes and toasts are announced through a polite live region; errors through an assertive one. Error toasts stay until dismissed. Field, checkbox and radio-group errors are `role="alert"` and in the control's `aria-describedby`. When a sheet closes, focus returns to what opened it; if that is gone, or focus was nowhere when the sheet opened, it goes to the sheet still open underneath, else to the page heading (24 Dec 2026). In Safari and Firefox on a Mac, which do not focus a tapped button, the control tapped counts as what opened the sheet, and the return never scrolls the page (24 Dec 2026, round 4). After a move to a different page (not the first load, a query-only change or the same path) `RouteAnnouncer` announces the page heading (or the route title) politely and moves focus to the heading, or to `<main>` when there is none, unless something has taken focus since the move: the page placed it inside `<main>` (#283), the student moved it (Tab to a toast's Undo), or a sheet or dialog is open, and focus is never moved behind one (25 Dec 2026: a sheet opened within the 150 ms the announcer waits lost what the student typed to the heading behind it). A form that fails to submit shows an `<ErrorSummary>` that takes focus, with a link to each problem field (#278).
- **Time limits:** undo toasts are not the only way to undo — the same action stays available in the roster row or in My bookings while it is still allowed.
- **Motion:** keep animation short; respect `prefers-reduced-motion`.

## 9. Tailwind CSS v4 Tokens
All brand values live in one `@theme` block (`frontend/src/styles/index.css`, imported by `frontend/src/main.tsx`). Tailwind generates utilities from it, e.g. `bg-au-red`, `text-ink`, `border-line`, `bg-green-tint`, `font-display`. Tailwind's default colour palette is switched off (`--color-*: initial`); radius and shadow use Tailwind's defaults (`rounded-lg` 8 px, `rounded-xl` 12 px, `shadow-sm`, `shadow-xl`), not custom tokens.

```ts
// frontend/src/main.tsx — self-hosted fonts (no Google Fonts CDN)
import '@fontsource/playfair-display/latin-500.css';
import '@fontsource/playfair-display/latin-700.css';
import '@fontsource/source-sans-3/latin-400.css';
import '@fontsource/source-sans-3/latin-600.css';
import '@fontsource/source-sans-3/latin-700.css';
```

```css
/* frontend/src/styles/index.css (abridged) */
@import 'tailwindcss';

@theme {
  --color-*: initial; /* only the tokens below exist */
  --color-white: #ffffff;
  --color-black: #000000;

  /* Brand */
  --color-au-red: #801214;
  --color-au-red-dark: #650e10; /* hover / pressed */
  --color-au-red-tint: #f8ecec;
  --color-charcoal: #434747;
  --color-gold: #ae9562;
  --color-gold-dark: #7d6a43;
  --color-gold-tint: #f6f1e7;
  --color-grey: #939598;
  --color-offwhite: #f2efec;

  /* Neutrals */
  --color-ink: #1e2222;
  --color-slate: #5f6566;
  --color-canvas: #f7f5f2;
  --color-line: #e4e0db;
  --color-line-strong: #ccc6bf; /* decorative dividers only */
  --color-control: #858a8b;     /* input, chip and toggle borders (3:1) */

  /* Status: always paired with an icon and a word */
  --color-green: #166534;  --color-green-tint: #eef9f1;  --color-green-line: #93d3a8;
  --color-amber: #8a5300;  --color-amber-tint: #fff5dc;  --color-amber-line: #edc872;
  --color-danger: #b42318; --color-danger-tint: #fef1f0;
  --color-blue: #1d4ed8;   --color-blue-tint: #eef3ff;

  /* Slot fills */
  --color-booked: #e9e6e2;
  --color-blocked: #eef0f2;
  --color-blocked-line: #9aa1a8;

  /* Fonts: stand-ins until AU licenses Zarah and Bliss 2 */
  --font-display: 'Playfair Display', Georgia, 'Times New Roman', serif;
  --font-sans: 'Source Sans 3', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;

  /* Layout */
  --spacing-sidebar: 248px;
  --spacing-appbar: 56px;
  --spacing-tabbar: 64px;
}
```

The AU-red hover and pressed colour is its own token (`au-red-dark`), not a new brand colour. The focus ring is a 3 px `blue` outline (white on the AU-red header).

## 10. Responsive Layout
- **Mobile (< 768 px):** single column; bottom tabs; sport chips scroll sideways; court cards with a 3-column time grid; sheets slide up from the bottom; staff tables scroll sideways with a sticky first column.
- **Desktop (>= 768 px):** students get a top bar and a courts × times board (courts as columns, times as rows) with a right rail; staff get a left sidebar and a courts × hours board (courts as rows, hours as columns, current hour labelled "Now") with a roster side panel. Dialogs replace bottom sheets.
