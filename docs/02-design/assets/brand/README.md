# AU Brand Assets

Official Ahmedabad University logo files, **extracted as vectors** from the AU brand guidelines PDF (pages 4–7). Do not edit these files; if the logo needs to change, extract it again from the guidelines. Decision record: [ADR-010](../../../05-decisions/ADR-010-brand-assets-fonts-icons.md).

> Use in the app still needs a final OK from AU's branding / communications office (see [Open Items](../../../06-open-items.md)).

## Files
| File | What it is | Colours | Use it for |
| :--- | :--- | :--- | :--- |
| [`au-logo-horizontal.svg`](./au-logo-horizontal.svg) | Mark + wordmark side by side | Mark `#801214`, wordmark `#434747` | White or off-white backgrounds: sign-in page, emails, printouts |
| [`au-logo-horizontal-white.svg`](./au-logo-horizontal-white.svg) | Same, white reversal | All `#FFFFFF` | **The app header on AU Red** |
| [`au-logo-vertical.svg`](./au-logo-vertical.svg) | Mark above the wordmark | Mark `#801214`, wordmark `#434747` | Light backgrounds with more height than width (e.g. sign-in card, empty states) |
| [`au-logo-vertical-white.svg`](./au-logo-vertical-white.svg) | Same, white reversal | All `#FFFFFF` | AU-red panels with more height than width |
| [`au-mark.svg`](./au-mark.svg) | Mark only, no wordmark | `#801214` | Very small spaces on light backgrounds, e.g. favicon / app icon |
| [`au-mark-white.svg`](./au-mark-white.svg) | Mark only, white reversal | `#FFFFFF` | Very small spaces on AU Red |

The app does not load these files directly. `pnpm brand:build` (in `frontend/`) turns them into the optimized SVGs, favicon, Apple touch icon and PWA icons under `frontend/src/assets/brand/`; run it and commit the output whenever a logo here changes. The icons use the white mark on AU Red, as the usage rules below require.

All files are plain SVG with a `viewBox`, so they scale cleanly. Set the width in CSS and keep the height `auto`.

## Usage Rules
- **Minimum width on web:** horizontal logo **125 px**, vertical logo **75 px**. If the horizontal logo would be smaller, use the vertical logo or the mark.
- **On AU Red** (`#801214`), use only the white versions. On white or off-white (`#F2EFEC`), use the full-colour versions.
- **Clear space:** leave empty space around the logo as the AU guidelines show; don't crowd it with text, buttons or edges.
- **Accessible name:** when the logo is a link or the only page title, give it `alt="Ahmedabad University"`; when the same text is next to it, use `alt=""`.
- **Don't:**
  - add shadows, glows or outlines;
  - place it on photos, patterns or busy backgrounds;
  - stretch, squash or crop it;
  - rotate it;
  - recolour it (the official white reversal is the only alternative);
  - rebuild the wordmark with a font, or rearrange the mark and wordmark.
