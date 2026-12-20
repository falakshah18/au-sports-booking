# ADR-018: AU Native Look for the Student Panel

- **Status:** Accepted (direction chosen by the product owner, 2026-12-19; built 2026-12-20). Amends the student-facing parts of the [design system](../02-design/design-system.md). Staff pages keep their look except for the shared buttons and bottom tabs.
- **Context:** The owner asked for a new look for the student side. Three rounds of riso and illustration mockups (16 to 19 Dec) were rejected as looking AI-made. A research round (289 references: Behance, Dribbble, Awwwards, 48 shipped booking apps, UX research) produced 13 HTML directions; the owner picked **direction 01, AU Native**: the app as a sibling of ahduni.edu.in.
- **Decision:** rebuild sign in, Book a court, the confirm sheet, "You're in!", My bookings, Profile and the invite card to the handoff spec ([au-native-spec.md](../02-design/au-native-spec.md)):
  - Playfair Display (600, 700) for titles, names and numbers in AU Red; Source Sans 3 for everything read. Playfair 500 is replaced by 600 so the app still ships five font files (performance budget, #93).
  - White and stone grounds, 1px rules instead of cards and shadows, **2px corners** everywhere (`rounded-au`), one brand colour (AU Red); gold only as the hairline inside a selected sport mark.
  - **Sport marks** (`SportMark`): chamfered plaques with the sport's initials, drawn in code, always decorative.
  - **AU's own facility photos** (ahduni.edu.in, 400x350) with a caption and "Photo: AU", never filtered. `sportMeta()` holds the place, photo and caption per sport until the API carries them.
  - **Time first:** on phones the Book screen is a day strip and a list of hours; an hour opens in place to show every court with its state in words. Desktop keeps the courts x times board, restyled.
  - Phones: students get no red app bar; each page starts with its own eyebrow and title. Desktop keeps the red top bar.
  - New: a 7-day strip (days beyond the booking window are "Not open yet"), a venue header, Change links in the confirm sheet, **Add to calendar** (an `.ics` file made in the browser), an inline cancel panel in My bookings.
  - Shared components get AU Native **variants** (`Chip variant="native"`, `Sheet variant="native"`) so staff screens keep their look; buttons (2px, 52/44px) and bottom tabs (bar on top) change for everyone, for one consistent system.
- **Alternatives considered:** the 12 other directions and the riso/illustration rounds (rejected by the owner); keeping the old card-based look with new colours (did not answer the request).
- **Consequences:**
  - Words still carry every state; contrast and axe tests still apply. Past hours use #ADA8A2 text only because they are not controls and say "Over".
  - Photo captions and where each sport is played are our best reading of AU's site and need the sports office's check (open item 38). Higher-resolution photos would help the sign-in hero and the invite card.
  - Open with the owner: an `og:image` link preview for invite links (server-rendered, optional) and whether the API should carry `where` and `photo_url` per sport.
