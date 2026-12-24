"""The roster response models and avatar initials, without a database (#55).

The key lists are written by hand from api-design.md ("Today & Bookings"), and the ```json
example under ``GET /admin/bookings/roster`` is parsed and validated against the models, so a key
added or renamed on one side only fails here. The frontend ``RosterSlot`` / ``RosterPlayer``
types are reconciled in #87.
"""

import json
import re
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from app.schemas.roster import RosterPlayer, RosterSlot
from app.services.roster import initials_for

SLOT_KEYS = [
    "venue_id",
    "venue_name",
    "sport_id",
    "sport_name",
    "start",
    "end",
    "capacity",
    "booked_count",
    "spots_left",
    "block_reason",
    "is_now",
    "is_past",
    "server_time",
    "outside_hours",
    "players",
]
PLAYER_KEYS = [
    "booking_id",
    "user_id",
    "full_name",
    "initials",
    "email",
    "spot_no",
    "player_count",
    "created_at",
    # A staff member's own booking (ADR-017, open item 35).
    "booked_by_staff",
]

MODELS = [
    pytest.param(RosterSlot, SLOT_KEYS, id="RosterSlot"),
    pytest.param(RosterPlayer, PLAYER_KEYS, id="RosterPlayer"),
]


@pytest.mark.parametrize(("model", "keys"), MODELS)
def test_keys_are_exactly_the_documented_ones(model: type[BaseModel], keys: list[str]) -> None:
    assert list(model.model_fields) == keys


@pytest.mark.parametrize(("model", "keys"), MODELS)
def test_every_key_is_always_present(model: type[BaseModel], keys: list[str]) -> None:
    assert [name for name, field in model.model_fields.items() if not field.is_required()] == []
    schema = model.model_json_schema(mode="serialization")
    assert sorted(schema["required"]) == sorted(keys)


def test_no_id_card_or_photo_field_exists() -> None:
    every_key = {*SLOT_KEYS, *PLAYER_KEYS}
    assert not {key for key in every_key if "card" in key or "photo" in key or "path" in key}


def test_no_programme_year_or_no_show_field_exists() -> None:
    """Retired by the sports office on 14 Dec 2026 (migration 0025)."""
    every_key = {*SLOT_KEYS, *PLAYER_KEYS}
    assert not {key for key in every_key if "program" in key or "admission" in key}
    assert not {key for key in every_key if "no_show" in key or key == "status"}


# --- The api-design.md example --------------------------------------------------------------

API_DESIGN_DOC = Path(__file__).resolve().parents[3] / "docs" / "03-architecture" / "api-design.md"
# The first ```json block after the roster entry (it follows the entry's sub-bullets).
_ROSTER_EXAMPLE = re.compile(
    r"^- \*\*\[All staff\]\*\* `GET /admin/bookings/roster\?.*?```json\n(?P<json>.*?)\n\s*```",
    re.M | re.S,
)


def _documented_example() -> dict[str, Any]:
    match = _ROSTER_EXAMPLE.search(API_DESIGN_DOC.read_text(encoding="utf-8"))
    assert match, "No ```json example under the GET /admin/bookings/roster entry"
    example: dict[str, Any] = json.loads(match["json"])
    return example


def test_the_api_design_example_has_the_model_keys() -> None:
    example = _documented_example()

    assert list(example) == SLOT_KEYS
    assert example["players"]
    assert all(list(player) == PLAYER_KEYS for player in example["players"])


def test_the_api_design_example_lists_every_counted_player() -> None:
    example = _documented_example()

    assert len(example["players"]) == example["booked_count"]
    assert example["spots_left"] == max(example["capacity"] - example["booked_count"], 0)
    spots = [player["spot_no"] for player in example["players"]]
    assert spots == sorted(spots)


def test_the_api_design_example_is_a_valid_response() -> None:
    example = _documented_example()

    assert RosterSlot.model_validate(example).model_dump(mode="json") == example


def test_unknown_and_retired_keys_are_refused() -> None:
    example = _documented_example()
    player = example["players"][0]

    with pytest.raises(ValidationError):
        RosterSlot.model_validate({**example, "id_card_front_path": "ab/cd.webp"})
    with pytest.raises(ValidationError):
        RosterPlayer.model_validate({**player, "status": "NO_SHOW"})
    with pytest.raises(ValidationError):
        RosterPlayer.model_validate({**player, "program": {"id": 1, "name": "B.Tech"}})


# --- initials_for -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("full_name", "email", "expected"),
    [
        ("Aarav Patel", "aarav.p@ahduni.edu.in", "AP"),
        ("aarav kumar patel", "aarav.p@ahduni.edu.in", "AP"),
        ("  Aarav \t  Patel  ", "aarav.p@ahduni.edu.in", "AP"),
        ("Madonna", "m@ahduni.edu.in", "M"),
        ("Élodie Ørsted", "e@ahduni.edu.in", "ÉØ"),
        (None, "kunal.shah@ahduni.edu.in", "K"),
        ("", "kunal.shah@ahduni.edu.in", "K"),
        ("   ", "kunal.shah@ahduni.edu.in", "K"),
        (None, "", "?"),
        # The same rules as frontend/src/lib/initials.ts: first code point of the first and last
        # whitespace-separated word, upper-cased.
        ("😀 Patel", "x@ahduni.edu.in", "😀P"),
        ("\U0001d49clice \U0001d4b5eta", "x@ahduni.edu.in", "\U0001d49c\U0001d4b5"),
        ("محمد علي", "x@ahduni.edu.in", "مع"),
        ("E\u0301lodie Ørsted", "x@ahduni.edu.in", "EØ"),
        ("\u00a0\u3000\t\n\r\x0b\x0c", "kunal.shah@ahduni.edu.in", "K"),
        ("anaïs\u3000de\u00a0la fontaine", "x@ahduni.edu.in", "AF"),
        ("O'Brien-Smith", "x@ahduni.edu.in", "O"),
        ("aarav", "x@ahduni.edu.in", "A"),
        (None, "Kunal@ahduni.edu.in", "K"),
        (None, "9kunal@ahduni.edu.in", "9"),
        ("", "", "?"),
        ("   ", "", "?"),
    ],
)
def test_initials(full_name: str | None, email: str, expected: str) -> None:
    assert initials_for(full_name, email) == expected


def test_initials_never_exceed_two_words_letters_for_long_names() -> None:
    name = " ".join(f"word{index}" for index in range(500))

    assert initials_for(name, "x@ahduni.edu.in") == "WW"
    assert initials_for("a " * 10_000 + "zed", "x@ahduni.edu.in") == "AZ"
