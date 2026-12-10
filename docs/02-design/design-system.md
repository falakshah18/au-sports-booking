# Design System & Visual Guidelines (Ahmedabad University Theme)

## 1. Visual Philosophy
> **Branding source of truth:** The UI follows the **official Ahmedabad University brand guidelines**. The official logo files (SVG/PNG) and brand guidelines PDF are still to be provided (see [Open Items](../06-open-items.md)); until then the header uses a text-only "Ahmedabad University" wordmark, and the color tokens below must be verified against the guidelines once received.

Aligned with **Ahmedabad University institutional design language**—clean editorial surfaces, crisp hairline borders, authoritative AU Crimson accents, and high-contrast BookMyShow-style slot pills for instant scanning on mobile phones and reception terminals.

## 2. Color Tokens
| Token | Hex | Usage |
| :--- | :--- | :--- |
| `--au-crimson` | `#9E1B32` | Top header accent, active sport tabs, primary CTA buttons (`Confirm Booking`, `Bulk Approve`) |
| `--au-crimson-dark` | `#7A1224` | Button hover states and active navigation indicators |
| `--au-crimson-tint` | `#FDF2F4` | Subtle highlight for active student quota badges and selected table rows |
| `--au-charcoal` | `#1F2937` | Primary headings, court titles, and body text |
| `--au-slate` | `#6B7280` | Secondary labels, timestamps, and helper captions |
| `--au-surface` | `#FFFFFF` | Court cards, modals, and admin data tables |
| `--au-canvas` | `#F8F9FA` | Page background canvas |
| `--au-border` | `#E5E7EB` | Card outlines, grid dividers, and input borders |
| `--slot-available` | `#15803D` / `#F0FDF4` | Available slot text & soft green fill with `#86EFAC` border |
| `--slot-booked` | `#B91C1C` / `#FEF2F2` | Reserved by another student (muted red fill, non-clickable) |
| `--slot-mine` | `#1D4ED8` / `#EFF6FF` | Current student's own confirmed booking (blue badge) |
| `--slot-blocked` | `#475569` / `#F1F5F9` | Admin / WSP / Sonia ma'am team training block (slate grey) |
| `--slot-quota-locked` | `#B45309` / `#FFFBEB` | Daily quota for this sport/court already reached per active `system_settings` (amber fill, `#FDE68A` border, disabled with tooltip) |
| `--slot-past` | `#9CA3AF` / `#F9FAFB` | Elapsed slots (< `walk_in_cutoff_mins` remaining, disabled) |

## 3. Typography & Brand Header
- **Header Bar:** Clean white or deep charcoal top bar with the official **Ahmedabad University** logo (text wordmark until assets arrive) on the left, *"Sports Facility Booking"* subtitle, and the student's `@ahduni.edu.in` profile pill on the right.
- **Font Family:** `Inter`, `Plus Jakarta Sans`, system-ui, `-apple-system`, sans-serif.
- **Slot Time Labels:** `14px` SemiBold with `font-variant-numeric: tabular-nums`.
- **Card & Button Radius:** `8px` for court cards and modals; `6px` for slot pills and action buttons.

## 4. Styling Implementation
- Tailwind CSS v4 with the tokens above defined as theme variables (`@theme`), so brand colors live in one place.

## 5. Responsive Layout & Table Guidelines
- **Mobile (< 768px):** Horizontally scrollable AU Crimson sport pill bar; stacked court cards with 3-column slot grids; horizontal scroll with sticky first column on admin tables.
- **Desktop (>= 768px):** Matrix grid with Courts as columns and Time Slots as rows.
