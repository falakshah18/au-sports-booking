"""The arithmetic behind "number of courts" on Sports & courts (ADR-014, decision of 18 Dec).

A sport has one number: how many whole courts are open. Raising it reopens retired courts
(lowest number first) before it makes new ones; lowering it retires the highest-numbered open
courts. ``plan_court_count`` is pure, so every case is checked here without a database.
"""

import pytest

from app.services.court_plan import CourtRef, court_names_phrase, plan_court_count


def _courts(*specs: tuple[str, bool]) -> list[CourtRef]:
    return [
        CourtRef(id=i, name=name, is_active=active) for i, (name, active) in enumerate(specs, 1)
    ]


def test_a_new_sport_gets_court_1_to_n() -> None:
    plan = plan_court_count([], 4)

    assert plan.create == ("Court 1", "Court 2", "Court 3", "Court 4")
    assert plan.reactivate == ()
    assert plan.retire == ()


def test_raising_the_number_creates_the_next_courts() -> None:
    courts = _courts(("Court 1", True), ("Court 2", True))

    plan = plan_court_count(courts, 5)

    assert plan.create == ("Court 3", "Court 4", "Court 5")
    assert plan.retire == ()


def test_lowering_the_number_retires_the_highest_numbered_courts() -> None:
    courts = _courts(("Court 1", True), ("Court 2", True), ("Court 3", True), ("Court 4", True))

    plan = plan_court_count(courts, 2)

    assert plan.retire == (4, 3)  # ids of Court 4 and Court 3
    assert plan.create == ()


def test_the_numbers_are_compared_as_numbers_not_as_text() -> None:
    courts = _courts(*((f"Court {n}", True) for n in range(1, 12)))

    plan = plan_court_count(courts, 9)

    assert plan.retire == (11, 10)  # Court 11 and Court 10, not Court 9 ("Court 9" > "Court 11")


def test_raising_reopens_retired_courts_lowest_number_first_then_creates() -> None:
    courts = _courts(("Court 1", True), ("Court 2", False), ("Court 3", False), ("Court 4", False))

    plan = plan_court_count(courts, 3)

    assert plan.reactivate == (2, 3)  # ids of Court 2 and Court 3; Court 4 stays retired
    assert plan.create == ()


def test_the_number_already_reached_changes_nothing() -> None:
    courts = _courts(("Court 1", True), ("Court 2", True))

    plan = plan_court_count(courts, 2)

    assert not plan.reactivate
    assert not plan.retire
    assert not plan.create
    assert not plan.changes_anything


def test_retired_courts_keep_their_names_so_a_new_court_never_clashes() -> None:
    courts = _courts(("Court 1", True), ("Court 2", False))

    plan = plan_court_count(courts, 3)

    assert plan.reactivate == (2,)
    assert plan.create == ("Court 3",)


def test_a_gap_in_the_numbers_is_filled_before_counting_on() -> None:
    courts = _courts(("Court 1", True), ("Court 3", True))

    plan = plan_court_count(courts, 3)

    assert plan.create == ("Court 2",)


def test_names_in_another_case_or_spacing_count_as_taken() -> None:
    courts = _courts(("court 1", True), ("COURT  2", True))

    assert plan_court_count(courts, 3).create == ("Court 3",)


def test_courts_with_a_shared_prefix_keep_it() -> None:
    """Courts made before the page was simplified ("Badminton Court 1") keep their style."""
    courts = _courts(("Badminton Court 1", True), ("Badminton Court 2", True))

    assert plan_court_count(courts, 3).create == ("Badminton Court 3",)


def test_mixed_prefixes_fall_back_to_court_n() -> None:
    courts = _courts(("Table 1", True), ("Pit 2", True))

    assert plan_court_count(courts, 3).create == ("Court 1",)


def test_a_court_without_a_number_is_retired_last() -> None:
    courts = _courts(("Tennis Court", True), ("Court 2", True))

    plan = plan_court_count(courts, 1)

    assert plan.retire == (2,)


@pytest.mark.parametrize("target", [0, -1])
def test_a_target_below_one_is_a_programming_error(target: int) -> None:
    with pytest.raises(ValueError, match="at least 1"):
        plan_court_count([], target)


def test_the_plan_never_touches_a_court_twice() -> None:
    courts = _courts(*((f"Court {n}", n % 2 == 0) for n in range(1, 9)))

    for target in range(1, 13):
        plan = plan_court_count(courts, target)
        touched = [*plan.reactivate, *plan.retire]
        assert len(touched) == len(set(touched))
        opened = sum(c.is_active for c in courts) + len(plan.reactivate) - len(plan.retire)
        assert opened + len(plan.create) == target


@pytest.mark.parametrize(
    ("names", "phrase"),
    [
        (["Court 2"], "Court 2"),
        (["Court 4", "Court 3"], "Court 3 and Court 4"),
        (["Court 5", "Court 3", "Court 4"], "Court 3, Court 4 and Court 5"),
        (
            ["Court 1", "Court 2", "Court 3", "Court 4", "Court 5"],
            "Court 1, Court 2 and 3 other courts",
        ),
    ],
)
def test_the_courts_in_an_email_are_named_in_order_and_kept_short(
    names: list[str], phrase: str
) -> None:
    assert court_names_phrase(names) == phrase
