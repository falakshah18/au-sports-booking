# AU Native handoff kit (Ahmedabad University Sports Booking)

This kit holds the chosen design direction (**AU Native**, direction 01 of 13) for the student panel of the Ahmedabad University Sports Booking web app, and everything needed to rebuild it in the app.

It was chosen on 19 Dec 2026. Three earlier rounds (riso and illustration) were rejected as looking AI-made. AU Native came out of a research round of 289 references, covering Behance, Dribbble, Awwwards, 48 shipped booking apps and UX research. It was picked from 13 directions.

## What's inside

| Path | What it is |
|---|---|
| `SPEC.md` | **Start here.** The build spec: tokens, every component with exact sizes, each screen mapped to the real files in `frontend/src`, exact copy, accessibility checks, open questions and what "done" means |
| `screens/` | 2× PNGs of every phone screen (`01-sign-in` … `06-profile`), the whole board (`00-board.png`) and the invite card for all 10 sports (`share-*.png`, 1200×630 at 2×) |
| `prototype/` | The working HTML prototype, which works offline. `prototype/d/au-native.html` is the source of truth for every measurement. `prototype/research.html` is the research board (reference images need internet) |
| `code/SportMark.tsx`, `code/sportMeta.ts` | Ready-to-drop React code for the sport marks and the sport → initials/place/photo lookup |
| `code/tokens.css` | The few additions to `frontend/src/styles/index.css` |
| `assets/photos/` | AU's own facility photos, renamed by sport (from ahduni.edu.in; 400×350) |
| `assets/sport-marks/` | 30 SVGs (10 sports × line/on/off) plus `_all-marks.png` |
| `prototype/research/*.json` | The research data. `synthesis.json` holds the conclusions every decision rests on |

## View the prototype

Fonts don't load from `file://` in some browsers, so serve the folder:

```powershell
cd prototype; python -m http.server 8080
```

Then open http://localhost:8080/ and choose **AU Native**.

## Build order (suggested PRs)

1. Tokens + `SportMark` + `sportMeta` + photos (no screen changes yet).
2. Buttons, chips, sheet and tabs restyled (2px corners, rules, AU Red signal).
3. Book screen: day strip, venue header, time list with hours that open in place.
4. Confirm sheet and "You're in!" (plus Add to calendar).
5. My bookings (inline cancel, office cancellation) and Profile.
6. Sign in, and the invite card (canvas).

Each PR should follow the repo's usual rules: tests in the same PR, and axe and contrast tests passing.

## Things to confirm before building

These are listed in `SPEC.md` section 9:
- where each sport is played,
- the photo captions,
- higher-resolution photos from AU's media office,
- whether to add an `og:image` link preview,
- the desktop layout.

## Later changes (21–22 Dec 2026)

The built app has moved on from this kit in places: the student panel was rebuilt from the owner's own reference, the staff panel took the same look, and the official Ahmedabad University logo replaced the "AU Sports" wordmark. `SPEC.md` §11 lists what changed, and the decisions are in the [ADR-018 amendment](../../05-decisions/ADR-018-au-native-student-panel.md) and [ADR-020](../../05-decisions/ADR-020-official-logo-and-university-name.md). The kit's 400 × 350 photos in `assets/photos/` are no longer the app's photos (see below).

## Photo credits

Since 21 Dec 2026 the app shows the University's own **action photos** of each sport, not the 400 × 350 facility photos in `assets/photos/`. They are in `frontend/src/assets/invite/` as WebP (952px wide, plus a 480px copy for tiles), framed per photo in `frontend/src/components/brand/sportMeta.ts`, and as JPEG copies for the server's link-preview card in `backend/app/assets/invite/photos/`.

| Sport | Source |
| --- | --- |
| Badminton | Sports Handbook 2026-27, image sh-019 |
| Cricket | Sports Handbook 2026-27, image sh-047 |
| Basketball | The University's sports photos, P0231 |
| Football | The University's sports photos, P0379 |
| Futsal | The University's sports photos, P0380 (was P0384) |
| Lawn tennis | The University's sports photos, P0383 |
| Pickleball | The University's sports photos, P0234 |
| Squash | The University's sports photos, P0233 |
| Table tennis | The University's sports photos, P0382 |
| Volleyball | The University's sports photos, P0161 |
| Sign-in hero (and the generic link-preview card) | The University Centre from above, from the architects' photo shoot commissioned by the University |

"Tennis / Pickleball" and "Tennis" use the lawn tennis photo. A sport the office adds later has no photo and shows its sport mark instead.

**Before launch, the Sports Office must agree to showing these students** in the app (sign-in page, sport tiles, the confirm sheet, "You're in!", My bookings and the invite cards), because the photos show identifiable students ([open items](../../06-open-items.md), item 41). If it does not, replace the photo in `frontend/src/assets/invite/` and its JPEG copy in `backend/app/assets/invite/photos/` (a test keeps `sportMeta.ts` and `backend/app/services/invite_card.py` in step).
