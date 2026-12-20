# AU Sports: AU Native handoff

This kit holds the chosen design direction (**AU Native**, direction 01 of 13) for the student panel of the AU Sports booking webapp, and everything needed to rebuild it in the app.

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
