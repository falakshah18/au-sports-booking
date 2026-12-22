# Brand Assets

The app uses **Ahmedabad University's official logo** (decision of the product owner, 22 Dec 2026, [ADR-020](../../../05-decisions/ADR-020-official-logo-and-university-name.md), superseding the 17 Dec 2026 "no logo, text wordmark" decision of [#107](https://github.com/falakshah18/au-sports-booking/issues/107) and [ADR-010](../../../05-decisions/ADR-010-brand-assets-fonts-icons.md)). The University is always "Ahmedabad University" in what users read, never "AU". The app's name is **Ahmedabad University Sports Booking**; under the home-screen icon it is **Sports Booking**.

| Where | What it shows |
| :--- | :--- |
| AU Red bars (the staff bars and the bar over the ID-check and terms pages), dark sign-in page on phones | The all-white ("reverse") official logo, `au-logo-reverse.webp`, which the University's brand guide allows on dark grounds. |
| Light bars (student top bar), sign-in page on desktop | The full-colour official logo (red mark, charcoal name), `au-logo.webp`. |
| Phone app bars that also show a page title | The mark alone, `au-mark-reverse.webp`, on the red bar (`au-mark.webp` is its full-colour twin for light grounds). The link around it is named "Ahmedabad University Sports Booking home". |
| Favicon, Apple touch icon, PWA icons | The official mark on white (`icon.svg`, `icons/*.png`). |
| Emails | No image. The header band shows the app's name, "Ahmedabad University Sports Booking", as text, because many mail clients block images. |
| Invite card (drawn in the browser) | The official logo. The server's 1200 × 630 link preview keeps a text header ("Sports Booking", "AHMEDABAD UNIVERSITY"). |

The logo files are in `frontend/src/assets/brand/` (lossless WebP, from ahduni.edu.in; the file names keep the code prefix `au-`). `Wordmark` (`frontend/src/components/brand/Wordmark.tsx`) picks the version; its image's alt text is "Ahmedabad University". The tab and home-screen icons (`icon.svg` and `icons/*.png` in the same folder) were made from the official mark and committed as files. `pnpm brand:build` (`frontend/scripts/build-brand-assets.mjs`) rebuilds them from `frontend/scripts/brand/ahmedabad-university-mark.png`, the mark cut from the official logo; run it only after replacing that file (for example with a larger original from the University).

The icons stay PNG and SVG (Apple touch icons and the web manifest need PNG); every other picture in the build is WebP. `pnpm check:dist` fails the build if `dist/assets` holds a JPEG, GIF, BMP or TIFF, or a PNG that is not one of the icons `index.html` and the manifest name ([performance-budget.md](../../../07-operations/performance-budget.md#performance-and-cost-22-dec-2026)). The old rule that no logo file may be added to `src/`, `public/` or this folder is withdrawn.

Code names such as `au-red`, `rounded-au` and the `au-logo*` file names stay: users never read them.
