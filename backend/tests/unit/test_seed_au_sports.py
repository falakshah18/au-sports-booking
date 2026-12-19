"""AU's real sports and courts (open item 21, answered 19 Dec 2026), without a database.

The expected list is written out from the sports office's paper (18 Dec 2026) with cricket at 2
nets and lawn tennis and pickleball as one sport on their shared 2 courts (open item 33, product
owner, 19 Dec 2026), not imported from the seed, so a change to the seed has to change this test
too.
"""

import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.schemas.sports_admin import CreateSportRequest, sport_name_key
from app.seed.cli import build_parser
from app.seed.courts import AU_SPORTS, AuSport
from app.services.court_plan import MAX_COURTS, CourtRef, plan_court_count

REPO_DIR = Path(__file__).resolve().parents[3]

PAPER_LIST = {
    "Badminton": ["Court 1", "Court 2", "Court 3", "Court 4", "Court 5"],
    "Squash": ["Court 1", "Court 2"],
    "Table Tennis": ["Table 1", "Table 2"],
    "Futsal": ["Court 1"],
    "Football": ["Ground 1"],
    "Basketball": ["Court 1"],
    "Tennis / Pickleball": ["Court 1", "Court 2"],
    "Cricket": ["Net 1", "Net 2"],
    "Volleyball": ["Court 1", "Court 2"],
}


def test_the_list_is_the_paper_list_with_two_cricket_nets() -> None:
    assert {sport.name: list(sport.court_names) for sport in AU_SPORTS} == PAPER_LIST
    assert len(AU_SPORTS) == 9
    assert sum(sport.court_count for sport in AU_SPORTS) == 18
    cricket = next(sport for sport in AU_SPORTS if sport.name == "Cricket")
    assert cricket.court_count == 2


def test_lawn_tennis_and_pickleball_are_one_sport_on_the_shared_courts() -> None:
    # Open item 33 (product owner, 19 Dec 2026): both games are played on the same 2 tennis
    # courts. As one sport with 2 whole courts, a booking for either game takes the court, so
    # nobody can book pickleball on a court someone else has for lawn tennis at the same time.
    names = {s.name.casefold(): s for s in AU_SPORTS}
    shared = [s for key, s in names.items() if "tennis" in key and "table" not in key]
    assert [s.name for s in shared] == ["Tennis / Pickleball"]
    assert shared[0].court_count == 2
    assert [s.name for key, s in names.items() if "pickleball" in key] == ["Tennis / Pickleball"]
    keys = {sport_name_key(s.name) for s in AU_SPORTS}
    assert sport_name_key("Lawn Tennis") not in keys
    assert sport_name_key("Pickleball") not in keys


@pytest.mark.parametrize(
    ("sport_name", "label"),
    [
        ("Badminton", "Badminton · Court 1"),
        ("Squash", "Squash · Court 2"),
        ("Table Tennis", "Table Tennis · Table 1"),
        ("Futsal", "Futsal · Court 1"),
        ("Football", "Football · Ground 1"),
        ("Basketball", "Basketball · Court 1"),
        ("Tennis / Pickleball", "Tennis / Pickleball · Court 2"),
        ("Cricket", "Cricket · Net 1"),
        ("Volleyball", "Volleyball · Court 2"),
    ],
)
def test_sport_and_court_read_naturally_together(sport_name: str, label: str) -> None:
    # Every screen and email names a court as "<sport> · <court>" (booking confirmation, My
    # bookings, history, staff Today, the invite card), so the pair must read as the place.
    sport = next(s for s in AU_SPORTS if s.name == sport_name)
    assert label in {f"{sport.name} · {court}" for court in sport.court_names}


@pytest.mark.parametrize("sport", AU_SPORTS, ids=lambda sport: sport.name)
def test_every_sport_is_one_the_sports_page_would_accept(sport: AuSport) -> None:
    # The same rules as "Add a sport" (POST /admin/sports): a clean name of 1 to 50 characters
    # and 1 to MAX_COURTS courts. A name the page would change on save is not allowed either.
    body = CreateSportRequest(name=sport.name, court_count=sport.court_count)
    assert body.name == sport.name
    assert 1 <= sport.court_count <= MAX_COURTS


def test_no_two_sports_clash_by_name() -> None:
    # The page refuses a second sport whose name matches in any case or spacing.
    keys = [sport_name_key(sport.name) for sport in AU_SPORTS]
    assert len(set(keys)) == len(keys)


def test_court_names_follow_the_pages_numbering() -> None:
    for sport in AU_SPORTS:
        names = sport.court_names
        assert len(set(names)) == len(names)
        for number, name in enumerate(names, start=1):
            assert re.fullmatch(rf"{re.escape(sport.court_word)} {number}", name)


@pytest.mark.parametrize(
    ("sport_name", "next_court"),
    [
        ("Cricket", "Net 3"),
        ("Table Tennis", "Table 3"),
        ("Football", "Ground 2"),
        ("Squash", "Court 3"),
        ("Tennis / Pickleball", "Court 3"),
    ],
)
def test_one_more_court_on_the_page_keeps_the_sports_word(sport_name: str, next_court: str) -> None:
    # A Super admin raising the number later gets "Net 3", not a "Court 1" next to "Net 2".
    sport = next(s for s in AU_SPORTS if s.name == sport_name)
    courts = [CourtRef(i, name, True) for i, name in enumerate(sport.court_names, start=1)]
    plan = plan_court_count(courts, sport.court_count + 1)
    assert plan.create == (next_court,)


def test_a_bad_entry_would_be_refused_like_on_the_page() -> None:
    # Guard for the test above: the request model really refuses what the page refuses.
    with pytest.raises(ValidationError):
        CreateSportRequest(name="Badminton", court_count=MAX_COURTS + 1)
    with pytest.raises(ValidationError):
        CreateSportRequest(name="   ", court_count=1)


# --- It runs where the migrate job runs -------------------------------------------------------


def test_the_migrate_job_runs_the_seed_without_dev() -> None:
    # deploy.sh (Cloud Run job "migrate") and docker-compose.yml run the plain seed after the
    # migrations, so the production seed (and these courts) run on every deploy.
    deploy = (REPO_DIR / "deploy" / "gcp" / "deploy.sh").read_text(encoding="utf-8")
    compose = (REPO_DIR / "docker-compose.yml").read_text(encoding="utf-8")
    assert 'alembic upgrade head && python -m app.seed"' in deploy
    assert '"alembic upgrade head && python -m app.seed"' in compose
    assert "app.seed --dev" not in deploy


def test_the_seed_help_names_the_real_sports() -> None:
    help_text = " ".join(build_parser().format_help().split())
    assert "AU's sports and courts" in help_text
