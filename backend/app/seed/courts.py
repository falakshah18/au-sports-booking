"""AU's real sports and courts, added by ``python -m app.seed`` to a database that has no sports.

Open item 21, answered 19 Dec 2026: the sports office's paper list of 18 Dec, with cricket at 2
nets. The ``migrate`` job (``alembic upgrade head && python -m app.seed``) runs on every deploy,
so production gets exactly this list once, reproducibly, without a Super admin typing it in.

Hands off as soon as any sport exists, open or closed: the Super admin owns Sports & courts
(``/admin/sports``, ADR-014), so a rename, a different number of courts or a closed sport is
never overwritten, and a re-run creates nothing. A sport the Super admin added before this seed
first ran also means hands off (the list is never merged into theirs).

Every court is a whole court (capacity 1, open), named like the Sports & courts page names them:
a word and a number. Most are "Court 1" to "Court N"; cricket has "Net 1" and "Net 2", table
tennis "Table 1" and "Table 2" and football "Ground 1", as the paper calls them. The page keeps
a sport's word when the Super admin later raises the number ("Net 3",
``app.services.court_plan``).

Lawn tennis and pickleball are played on the same 2 courts (bracketed "same 2 courts" on the
paper; product owner, 19 Dec 2026, open item 33). They are one sport, "Tennis / Pickleball", with
2 whole courts, so a booking for either game takes the court and nobody can book the other game
on it at the same time. Screens and emails name a court "<sport> · <court>", so every name reads
as the place: "Tennis / Pickleball · Court 1", "Cricket · Net 2", "Table Tennis · Table 1",
"Football · Ground 1".

Writes no audit rows (the seed has no actor; the base and dev seeds write none for their rows
either) and no emails. Never commits: ``app.seed.cli.run_seed`` owns the transaction.
"""

from dataclasses import dataclass
from typing import Final

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.sport import Sport
from app.repositories import sports as sports_repo

__all__ = ["AU_SPORTS", "AuSport", "AuSportsSeedResult", "seed_au_sports"]


@dataclass(frozen=True, slots=True)
class AuSport:
    """One sport of the list: its name, how many whole courts, and the word before each number."""

    name: str
    court_count: int
    court_word: str = "Court"

    @property
    def court_names(self) -> tuple[str, ...]:
        """``"Court 1"`` to ``"Court N"`` (or ``"Net 1"``, ...), lowest number first."""
        return tuple(f"{self.court_word} {n}" for n in range(1, self.court_count + 1))


AU_SPORTS: Final[tuple[AuSport, ...]] = (
    AuSport("Badminton", 5),
    AuSport("Squash", 2),
    AuSport("Table Tennis", 2, "Table"),
    AuSport("Futsal", 1),
    AuSport("Football", 1, "Ground"),
    AuSport("Basketball", 1),
    AuSport("Tennis / Pickleball", 2),
    AuSport("Cricket", 2, "Net"),
    AuSport("Volleyball", 2),
)
"""The sports office's list (18 Dec 2026; per 19 Dec cricket has 2 nets and lawn tennis and
pickleball are one sport on their shared 2 courts): 9 sports, 18 courts."""


@dataclass(frozen=True, slots=True)
class AuSportsSeedResult:
    """What one run added."""

    sports_created: int = 0
    courts_created: int = 0

    @property
    def changed(self) -> bool:
        """True when the run inserted anything."""
        return self.sports_created > 0


async def seed_au_sports(session: AsyncSession) -> AuSportsSeedResult:
    """Add ``AU_SPORTS`` and their courts while there are no sports at all; else do nothing.

    Takes the sport-name advisory lock first, as adding a sport on the page does
    (``app.services.sports_admin.create_sport``), so a Super admin adding a sport at the same
    moment either finishes first (and this run adds nothing) or waits until this run commits.
    Flushes, never commits.
    """
    await sports_repo.lock_sport_names(session)
    if await session.scalar(select(Sport.id).limit(1)) is not None:
        return AuSportsSeedResult()
    courts = 0
    for entry in AU_SPORTS:
        sport = await sports_repo.add_sport(
            session,
            name=entry.name,
            daily_quota_override=None,
            slot_duration_override=None,
            is_active=True,
        )
        created = await sports_repo.add_venues(session, sport_id=sport.id, names=entry.court_names)
        courts += len(created)
    return AuSportsSeedResult(sports_created=len(AU_SPORTS), courts_created=courts)
