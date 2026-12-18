"""How many whole courts a sport has: the arithmetic of Sports & courts (ADR-014, 18 Dec 2026).

A sport has one number, its open courts. ``plan_court_count`` turns "now these courts, I want
``target`` open" into what to do, with no database: raising the number reopens retired courts
first (lowest number first) and only then makes new ones; lowering it retires the open courts
with the highest numbers. Courts are never deleted, so a retired court keeps its name, its
bookings and its history. Pure functions, so the rules are tested without PostgreSQL.
"""

import re
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Final

__all__ = [
    "MAX_COURTS",
    "CourtPlan",
    "CourtRef",
    "court_names_phrase",
    "court_number",
    "plan_court_count",
]

MAX_COURTS: Final = 20
"""Most open courts one sport can have: a typo guard (``court_count`` above it is a ``422``)."""

DEFAULT_PREFIX: Final = "Court"
_NUMBERED: Final = re.compile(r"^(?P<prefix>.*?)\s*(?P<number>\d{1,6})$")
_LISTED_COURTS: Final = 3
"""Courts named one by one in an email; more are counted ("Court 1, Court 2 and 3 other courts")."""


@dataclass(frozen=True, slots=True)
class CourtRef:
    """What the plan needs of a court row."""

    id: int
    name: str
    is_active: bool


@dataclass(frozen=True, slots=True)
class CourtPlan:
    """What to do: reopen these court ids, retire these, create courts with these names.

    ``retire`` is highest number first, ``reactivate`` and ``create`` lowest first.
    """

    reactivate: tuple[int, ...] = ()
    retire: tuple[int, ...] = ()
    create: tuple[str, ...] = ()

    @property
    def changes_anything(self) -> bool:
        return bool(self.reactivate or self.retire or self.create)


def _fold(name: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", name).casefold().split())


def court_number(name: str) -> int:
    """The number a court is ordered by: its trailing digits, ``0`` for a name without any."""
    match = _NUMBERED.match(" ".join(name.split()))
    return int(match["number"]) if match else 0


def _order(court: CourtRef) -> tuple[int, str, int]:
    return (court_number(court.name), _fold(court.name), court.id)


def _prefix(courts: Sequence[CourtRef]) -> str:
    """The word before the number the sport's courts already share, else ``"Court"``.

    Courts made before the page was simplified are named like "Badminton Court 1"; a new one
    follows that style. Mixed or no prefixes mean the plain "Court N".
    """
    prefixes: set[str] = set()
    for court in courts:
        match = _NUMBERED.match(" ".join(court.name.split()))
        prefixes.add(match["prefix"].strip() if match else "")
    only = next(iter(prefixes)) if len(prefixes) == 1 else ""
    return only or DEFAULT_PREFIX


def plan_court_count(courts: Sequence[CourtRef], target: int) -> CourtPlan:
    """The changes that leave ``target`` of ``courts`` (a sport's courts, open or retired) open.

    Raises ``ValueError`` for ``target < 1`` (a sport with no court is closed instead).
    """
    if target < 1:
        raise ValueError("A sport needs at least 1 open court; close the sport instead.")
    active = sorted((c for c in courts if c.is_active), key=_order)
    retired = sorted((c for c in courts if not c.is_active), key=_order)
    missing = target - len(active)
    if missing < 0:
        return CourtPlan(retire=tuple(c.id for c in reversed(active[target:])))
    reopened = retired[:missing]
    to_create = missing - len(reopened)
    taken = {_fold(c.name) for c in courts}
    prefix = _prefix(courts)
    names: list[str] = []
    number = 0
    while len(names) < to_create:
        number += 1
        name = f"{prefix} {number}"
        if _fold(name) not in taken:
            names.append(name)
    return CourtPlan(reactivate=tuple(c.id for c in reopened), create=tuple(names))


def court_names_phrase(names: Iterable[str]) -> str:
    """Court names for a sentence, in order: "Court 3", "Court 3 and Court 4", and so on.

    More than three are shortened ("Court 1, Court 2 and 3 other courts") so the line stays short.
    """
    ordered = sorted(set(names), key=lambda name: (court_number(name), _fold(name)))
    if len(ordered) <= 1:
        return ordered[0] if ordered else "a court"
    if len(ordered) <= _LISTED_COURTS:
        return f"{', '.join(ordered[:-1])} and {ordered[-1]}"
    rest = len(ordered) - 2
    return f"{ordered[0]}, {ordered[1]} and {rest} other courts"
