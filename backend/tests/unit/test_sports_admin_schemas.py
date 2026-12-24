"""Request bodies of ``/admin/sports``: names and the number of courts (ADR-014, 18 Dec 2026)."""

import pytest
from pydantic import ValidationError

from app.schemas.sports_admin import (
    SPORT_NAME_MAX_LENGTH,
    CreateSportRequest,
    UpdateSportRequest,
    clean_sport_name,
    sport_name_key,
)
from app.services.court_plan import MAX_COURTS


def test_a_name_is_trimmed_and_its_spaces_made_single() -> None:
    body = CreateSportRequest(name="  Table \u00a0 Tennis ", court_count=2)

    assert body.name == "Table Tennis"


def test_a_name_is_composed_so_two_spellings_store_alike() -> None:
    assert clean_sport_name("Cafe\u0301 Squash") == "Caf\u00e9 Squash"


def test_names_keep_other_scripts_and_joiners_inside() -> None:
    assert clean_sport_name("બેડમિન્ટન") == "બેડમિન્ટન"
    assert clean_sport_name("Hockey \U0001f3d1") == "Hockey \U0001f3d1"


@pytest.mark.parametrize("name", ["", "   ", "\u200b", "\u3164", "\u00a0\u2800"])
def test_a_blank_or_invisible_name_is_refused(name: str) -> None:
    with pytest.raises(ValidationError, match="Give the sport a name"):
        CreateSportRequest(name=name, court_count=1)


def test_the_longest_name_is_50_characters() -> None:
    assert clean_sport_name("a" * SPORT_NAME_MAX_LENGTH) == "a" * 50
    with pytest.raises(ValidationError, match="50 characters or fewer"):
        CreateSportRequest(name="a" * 51, court_count=1)


def test_the_length_is_checked_after_trimming() -> None:
    assert clean_sport_name(" " * 30 + "b" * 50 + " " * 30) == "b" * 50


@pytest.mark.parametrize(
    "name",
    [
        "Bad\u202eminton",  # direction override
        "Bad\u2066minton",  # direction isolate
        "Bad\nminton",
        "Bad\x00minton",
        "Bad\x07minton",
        "Bad\ud800minton",  # a lone surrogate (JSON escape)
    ],
)
def test_direction_controls_and_control_characters_are_refused(name: str) -> None:
    with pytest.raises(ValidationError, match="plain text"):
        CreateSportRequest(name=name, court_count=1)


@pytest.mark.parametrize("name", ["B\u0430dminton", "Bad\u03b1minton"])
def test_latin_mixed_with_cyrillic_or_greek_lookalikes_is_refused(name: str) -> None:
    with pytest.raises(ValidationError, match="one writing system"):
        CreateSportRequest(name=name, court_count=1)


def test_a_name_wholly_in_another_script_is_fine() -> None:
    assert clean_sport_name("Бадминтон") == "Бадминтон"


@pytest.mark.parametrize(
    "name", ["\U0001f3be\U0001f3be", "123", "\u0967\u0968", "--- !!", "\u2764\ufe0f"]
)
def test_a_name_with_no_letter_is_refused(name: str) -> None:
    """Raters, 22 Dec 2026: "🎾🎾" was saved as a sport nobody could read out or search for."""
    with pytest.raises(ValidationError, match="at least one letter"):
        CreateSportRequest(name=name, court_count=1)


@pytest.mark.parametrize(
    "name",
    ["3x3 Basketball", "Archery \U0001f3f9", "\u0ab8\u0acd\u0a95\u0acd\u0ab5\u0acb\u0ab6", "<b>"],
)
def test_one_letter_in_any_script_is_enough(name: str) -> None:
    assert clean_sport_name(name) == name


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("Badminton", "BADMINTON"),
        ("Table Tennis", "table  tennis"),
        ("Bad\u200bminton", "Badminton"),  # a zero-width space inside
        ("\uff22adminton", "Badminton"),  # fullwidth B
        ("Stra\u00dfe Ball", "STRASSE ball"),
        ("Tab\u00a0le", "Tab le"),
    ],
)
def test_names_that_look_the_same_have_the_same_key(one: str, other: str) -> None:
    assert sport_name_key(one) == sport_name_key(other)


def test_different_names_have_different_keys() -> None:
    assert sport_name_key("Squash") != sport_name_key("Squash 2")
    assert sport_name_key("\u0130") != sport_name_key("I")  # dotted capital I is another letter


@pytest.mark.parametrize("count", [1, 4, MAX_COURTS])
def test_court_counts_from_1_to_the_maximum_are_accepted(count: int) -> None:
    assert CreateSportRequest(name="Squash", court_count=count).court_count == count


@pytest.mark.parametrize("count", [0, -1, MAX_COURTS + 1, 10**9, 2**63, 1.5, "3", True, None])
def test_other_court_counts_are_refused(count: object) -> None:
    with pytest.raises(ValidationError):
        CreateSportRequest(name="Squash", court_count=count)


def test_a_new_sport_needs_both_fields_and_nothing_else() -> None:
    with pytest.raises(ValidationError):
        CreateSportRequest.model_validate({"name": "Squash"})
    with pytest.raises(ValidationError):
        CreateSportRequest.model_validate({"court_count": 2})
    with pytest.raises(ValidationError, match="Extra inputs"):
        CreateSportRequest.model_validate({"name": "Squash", "court_count": 2, "capacity": 4})


def test_an_update_may_send_any_one_field() -> None:
    assert UpdateSportRequest.model_validate({"name": "Squash"}).model_fields_set == {"name"}
    assert UpdateSportRequest.model_validate({"court_count": 3}).court_count == 3
    assert UpdateSportRequest.model_validate({"is_active": False}).is_active is False


def test_an_empty_update_is_refused() -> None:
    with pytest.raises(ValidationError, match="at least one"):
        UpdateSportRequest.model_validate({})


@pytest.mark.parametrize("key", ["name", "court_count", "is_active"])
def test_an_update_never_takes_null(key: str) -> None:
    with pytest.raises(ValidationError, match="instead of sending null"):
        UpdateSportRequest.model_validate({key: None})


@pytest.mark.parametrize("value", [0, "true", 1, "yes"])
def test_is_active_is_a_real_boolean(value: object) -> None:
    with pytest.raises(ValidationError):
        UpdateSportRequest.model_validate({"is_active": value})


@pytest.mark.parametrize("key", ["capacity", "venues", "spots", "programme", "id"])
def test_an_update_has_no_other_fields(key: str) -> None:
    with pytest.raises(ValidationError, match="Extra inputs"):
        UpdateSportRequest.model_validate({"name": "Squash", key: 1})
