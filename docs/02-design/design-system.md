# Design System & Visual Guidelines (Ahmedabad University Brand)

> **Sources of truth:** the official **AU brand guidelines PDF** (colours, logo) and the **v2 Penpot wireframes** ([wireframes.md](./wireframes.md)). Brand asset, font and icon choices are recorded in [ADR-010](../05-decisions/ADR-010-brand-assets-fonts-icons.md). Logo files live in [`assets/brand/`](./assets/brand/README.md).

## 1. Visual Philosophy
- **Calm and institutional:** warm off-white canvas, white cards, thin warm-grey lines, and AU Red used sparingly for the header, the one primary button on each screen, and the current selection.
- **Words first:** every state is written as a word ("3 left", "Full", "You're in"). Colour and icons support the word; they never replace it.
- **Big and simple:** large tap targets and readable text for students on phones between lectures and for reception staff at the sports desk.

## 2. Colour Tokens

### 2.1 Brand colours (from the AU brand guidelines)
| Token | Hex | Use |
| :--- | :--- | :--- |
| `au-red` | `#801214` | Primary. App header background, primary buttons, selected sport chip, active nav item, selected slot border. White text on AU Red is 10.4:1. |
| `au-charcoal` | `#434747` | Strong secondary text and dark icons (9.4:1 on white). |
| `au-gold` | `#AE9562` | Accent only: small highlights (it was the "View only" role tag until that role was retired on 14 Dec 2026). **Never use gold for text on white** (2.9:1); put ink text on gold instead (5.6:1). |
| `au-grey` | `#939598` | Decorative only (illustration strokes, separators). Not for text (3.0:1 on white). |
| `au-offwhite` | `#F2EFEC` | Light brand surface; secondary text on the AU-red header (9.1:1). |

> The earlier draft used `#9E1B32` ("AU Crimson") and generic Tailwind greys. Those values were wrong and must not be used.

### 2.2 Neutrals
| Token | Hex | Use |
| :--- | :--- | :--- |
| `ink` | `#1E2222` | Body text and headings (16.1:1 on white). |
| `slate` | `#5F6566` | Secondary text, captions, timestamps (5.9:1 on white, 5.5:1 on canvas). Also the border colour for form inputs, so field edges meet the 3:1 non-text contrast rule. |
| `canvas` | `#F7F5F2` | Page background. |
| `surface` | `#FFFFFF` | Cards, sheets, dialogs, tables. |
| `line` | `#E4E0DB` | Dividers, card outlines, table rules. |
| `line-strong` | `#CCC6BF` | Stronger dividers, segmented-control track edges. Not for input borders. |
| `red-tint` | `#F8ECEC` | Selected slot and selected row background; active nav background. |
| `gold-tint` | `#F6F1E7` | Hint cards and the rules box. |

### 2.3 Status colours (always with an icon and a word)
| Status | Text / icon | Tint (fill) | Line (border) | Typical use |
| :--- | :--- | :--- | :--- | :--- |
| Success (green) | `#166534` | `#EEF9F1` | `#93D3A8` | Open slots, "Approved", "Approve ID" button (white on green 7.1:1) |
| Warning (amber) | `#8A5300` | `#FFF5DC` | `#EDC872` | Limit reached, expiring-soon notices ("Ends in 12 days") |
| Danger | `#B42318` | `#FEF1F0` | — | Errors, destructive buttons (white on danger 6.6:1), "Rejected" |
| Info (blue) | `#1D4ED8` | `#EEF3FF` | — | "You're in" (your own booking), information banners, focus ring |
| Booked / full | — | `#E9E6E2` | — | Booked slots (slate text 4.8:1, ink text 12.9:1) |
| Blocked / closed | — | `#EEF0F2` | `#9AA1A8` **dashed** | Admin blocks ("Closed · Practice") |

Contrast ratios above were checked against WCAG 2.2 AA (4.5:1 for normal text, 3:1 for large text and UI parts).

## 3. Typography
| Role | Font | Weight | Size / line height | Notes |
| :--- | :--- | :--- | :--- | :--- |
| Page title, greeting | **Playfair Display** (stand-in for Zarah) | 700 (500 for greetings) | 28/34 mobile, 32/40 desktop | Page titles and greetings only ("Book a court", "Good morning, Aarav"). Never for buttons, tables, numbers or body text. |
| Section heading | Source Sans 3 | 700 | 18/24 | |
| Body | **Source Sans 3** (stand-in for Bliss 2) | 400 | 16/24 | Minimum 15 px for dense staff tables. |
| Labels, buttons, tabs | Source Sans 3 | 600 | 16/20 | Buttons start with a verb. |
| Emphasis, numbers | Source Sans 3 | 700 | as context | Stat tiles. |
| Caption | Source Sans 3 | 400 | 14/20 | Secondary metadata only; never the only place important information appears. |

- **Times and counts** use `font-variant-numeric: tabular-nums` so columns line up. Times are written 12-hour with AM/PM ("2:10 PM"), in IST.
- **Brand fonts:** AU's brand fonts are **Zarah** (headlines) and **Bliss 2** (secondary). The brand guidelines PDF has no embedded fonts (all text is converted to outlines), so the fonts **cannot be extracted** from it. Both are commercial fonts and need **AU web licences** before they can be used on the site. Until then we use the free stand-ins above (open question in [Open Items](../06-open-items.md)).
- **Self-hosted:** fonts are installed from npm with `@fontsource/playfair-display` (weights 500, 700) and `@fontsource/source-sans-3` (weights 400, 600, 700) and bundled by Vite. **No Google Fonts CDN** — it would send every visitor's IP address to Google and would need extra domains in our Content Security Policy. Fontsource files use `font-display: swap`, so text shows immediately in the fallback font.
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
| Home | `house` | Super admin | `shield-check` |
| Today | `calendar-clock` | Admin | `user-check` |
| ID checks | `id-card` | — | — |
| Block courts | `ban` | Booking rules | `sliders-horizontal` |
| Players | `users` | History & export | `history` |
| — | — | Activity log | `list-checks` |
| Warning | `triangle-alert` | — | — |
| Success | `circle-check` | Time | `clock` |
| Court | `map-pin` | Photo | `camera` |

Retired on 14 Dec 2026 ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)): `eye` (View only), `user-x` (No-show), `graduation-cap` (Programmes), `circle-help` (Help & how-to).

Other icons used: `lock` (limit reached), `ellipsis` (More), `log-out` (Sign out), `download` (export), `info` (information banner), `x` (close).

## 5. Wordmark & Header
- **No logo (#107, decision of 17 Dec 2026):** the app shows the text wordmark **AU Sports Booking** (Source Sans 3, 700, `<Wordmark>`), never the AU logo. See [`assets/brand/README.md`](./assets/brand/README.md).
- **Header:** AU-red bar with the white wordmark on the left (a link named "AU Sports Booking home"), and the user's avatar on the right. On phone app bars that also show a page title, only "AU" is drawn and the full name stays for screen readers. Staff headers also show their role tag; View only users always see the gold "View only" tag.
- **Icons:** favicon, Apple touch icon and PWA icons are the Lucide `calendar-plus` glyph, white on AU Red.
- **Emails:** no logo; the header band shows the same text wordmark.

## 6. Slot States

### 6.1 Student slot button (`<SlotButton>`, see [components.md](./components.md))
Driven by the slots API `state` field. One booking is the whole court ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)), so there are no spot counts, no dot meter and no "last spot". Each state has a word and an icon. The single source of the wording and styles is `frontend/src/components/ui/slotStatus.ts`.

| State | API `state` | Text shown | Icon | Look | Can tap? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Free | `open` (and `last`, which looks the same) | "Free" | `circle-check` | Green tint, green line, green text | Yes |
| Booked | `full` | "Booked" (screen readers add "by someone else") | `users` | Booked fill `#E9E6E2`, slate text | No |
| You booked | `mine` | "You booked" | `check` | AU-red fill, white text | Yes — opens your booking (Invite friends, Cancel) |
| Closed | `blocked` | Block reason ("Practice"), or "Closed" | `ban` | Blocked fill `#EEF0F2`, dashed `#9AA1A8` border, slate text | No |
| Limit reached | `limit` | "Limit reached" | `lock` | Amber tint, amber line, amber text | No — the quota line above the grid says why ("You've used your 2 bookings today") |
| Over | `past` | "Over" | `clock` | Canvas fill, grey text; folded away under "Show earlier times" | No |
| Selected | client-side | "Free" (screen readers add "selected") | `check` | White fill, AU-red border and text | Confirm sheet/dialog is open |

- Students never see who booked another court.
- Non-tappable states are buttons with `aria-disabled="true"` (not `disabled`): they stay in the tab order, so keyboard and screen reader users reach them and hear why, e.g. "4:00 PM, Booked, Court 2"; a click or Enter does nothing. The name starts with the visible words (time, then status) so speech users can say what they see (WCAG 2.5.3).
- *Until 14 Dec 2026 this table had "N left" with a dot meter, an amber "Last spot" state and whole-court "Available". They were removed with shared courts.*

### 6.2 Staff "Today" board cell
| Cell | Shows | Look |
| :--- | :--- | :--- |
| Booked | The booker's short name ("Aisha V.") | Booked fill |
| Free | "Free" | Green tint, green line |
| Blocked | `ban` + reason ("Practice") | Blocked fill, dashed border |
| Current hour | Column header labelled **"Now"** | AU-red header marker |
| Past hours | Muted | Muted |
| Selected | Roster panel open for this cell | 2 px AU-red border |

The board key (`<BoardKey>`) reads "Free — students can book", "Booked — shows who booked the court" and "Closed by the office". There are no player counts, bars or no-shows (removed 14 Dec 2026).

## 7. Spacing, Radius & Elevation
- **Spacing:** 4 px base (Tailwind's default `--spacing: 0.25rem`). Common steps: 4, 8, 12, 16, 24, 32, 48. Mobile screen padding 16 px; card padding 16 px; desktop page padding 32 px.
- **Radius:** 6 px inputs and small buttons, 8 px slot buttons and buttons, 12 px cards and panels, 16 px top corners of bottom sheets and dialogs, fully round for chips, pills and tags.
- **Elevation:** flat by default (cards use a `line` border, not a shadow). Shadows only for things that float above the page: bottom sheets, dialogs, toasts and the sticky save bar (`0 8px 24px rgb(0 0 0 / 0.10)`). Sheets and dialogs dim the page with ink at ~40% opacity.

## 8. Accessibility Rules
- **Target:** WCAG 2.2 AA.
- **Tap targets:** at least **44 × 44 px** (48 px for primary actions on mobile, e.g. Approve / Reject, slot buttons, bottom tabs). At least 8 px between neighbouring targets; on mobile, Approve and Reject are kept apart.
- **Text size:** body text **16 px** (minimum 15 px in dense staff tables); nothing below 14 px. Layout must survive 200% zoom and text-only zoom.
- **Colour is never the only signal:** every state has a word, plus an icon or meter. Errors say what went wrong and how to fix it.
- **Contrast:** 4.5:1 for normal text, 3:1 for large text, icons and input borders (see §2).
- **Every icon has a visible text label** (see §4).
- **Keyboard (desktop):** everything reachable with Tab, in a logical order; visible focus ring (3 px `#1D4ED8` outline with 2 px offset; white on the AU-red header). Sheets and dialogs trap focus, close with Esc and return focus to what opened them. ID checks also support **A** (approve), **R** (reject) and **→** (next student).
- **Screen readers:** semantic HTML first (`button`, `nav`, `table`, headings in order). Grid refreshes and toasts are announced through a polite live region; errors through an assertive one. Error toasts stay until dismissed. Field, checkbox and radio-group errors are `role="alert"` and in the control's `aria-describedby`. When a sheet closes, focus returns to what opened it, or to the page heading if that is gone. After a move to a different page (not the first load, a query-only change or the same path) `RouteAnnouncer` announces the page heading (or the route title) politely and moves focus to the heading, or to `<main>` when there is none, unless the page has already placed focus inside it (#283). A form that fails to submit shows an `<ErrorSummary>` that takes focus, with a link to each problem field (#278).
- **Time limits:** undo toasts are not the only way to undo — the same action stays available in the roster row or in My bookings while it is still allowed.
- **Motion:** keep animation short; respect `prefers-reduced-motion`.

## 9. Tailwind CSS v4 Tokens
All brand values live in one `@theme` block (`frontend/src/index.css`). Tailwind generates utilities from it, e.g. `bg-au-red`, `text-ink`, `border-line`, `bg-success-tint`, `font-heading`, `rounded-lg`, `shadow-sheet`.

```ts
// frontend/src/main.tsx — self-hosted fonts (no Google Fonts CDN)
import "@fontsource/playfair-display/500.css";
import "@fontsource/playfair-display/700.css";
import "@fontsource/source-sans-3/400.css";
import "@fontsource/source-sans-3/600.css";
import "@fontsource/source-sans-3/700.css";
```

```css
/* frontend/src/index.css */
@import "tailwindcss";

@theme {
  /* Fonts — stand-ins until AU licenses Zarah and Bliss 2 */
  --font-heading: "Playfair Display", Georgia, "Times New Roman", serif;
  --font-sans: "Source Sans 3", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;

  /* AU brand */
  --color-au-red: #801214;
  --color-au-charcoal: #434747;
  --color-au-gold: #AE9562;
  --color-au-grey: #939598;
  --color-au-offwhite: #F2EFEC;

  /* Neutrals */
  --color-ink: #1E2222;
  --color-slate: #5F6566;
  --color-canvas: #F7F5F2;
  --color-surface: #FFFFFF;
  --color-line: #E4E0DB;
  --color-line-strong: #CCC6BF;
  --color-red-tint: #F8ECEC;
  --color-gold-tint: #F6F1E7;

  /* Status — always paired with an icon and a word */
  --color-success: #166534;
  --color-success-tint: #EEF9F1;
  --color-success-line: #93D3A8;
  --color-warning: #8A5300;
  --color-warning-tint: #FFF5DC;
  --color-warning-line: #EDC872;
  --color-danger: #B42318;
  --color-danger-tint: #FEF1F0;
  --color-info: #1D4ED8;
  --color-info-tint: #EEF3FF;

  /* Slot fills */
  --color-slot-full: #E9E6E2;
  --color-slot-blocked: #EEF0F2;
  --color-slot-blocked-line: #9AA1A8;

  /* Radius */
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;

  /* Elevation */
  --shadow-sheet: 0 8px 24px rgb(0 0 0 / 0.10);
}
```

Hover and pressed states for AU-red buttons are derived from the token (for example `color-mix(in oklab, var(--color-au-red) 85%, black)`), not new brand colours.

## 10. Responsive Layout
- **Mobile (< 768 px):** single column; bottom tabs; sport chips scroll sideways; court cards with a 3-column time grid; sheets slide up from the bottom; staff tables scroll sideways with a sticky first column.
- **Desktop (>= 768 px):** students get a top bar and a courts × times board (courts as columns, times as rows) with a right rail; staff get a left sidebar and a courts × hours board (courts as rows, hours as columns, current hour labelled "Now") with a roster side panel. Dialogs replace bottom sheets.
