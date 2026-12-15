"""Version numbering and rule cleaning for published rules & regulations (R3, #89)."""

import pytest

from app.schemas.terms import TERMS_RULE_MAX_LENGTH, clean_rule
from app.services.admin_terms import next_version
from app.services.terms import TERMS_VERSION_MAX_LENGTH


def test_the_first_publication_of_a_day_is_the_date() -> None:
    assert next_version({"2026-12-14"}, "2026-12-15") == "2026-12-15"


def test_later_publications_of_the_same_day_are_numbered() -> None:
    assert next_version({"2026-12-15"}, "2026-12-15") == "2026-12-15.2"
    assert next_version({"2026-12-15", "2026-12-15.2"}, "2026-12-15") == "2026-12-15.3"


def test_the_longest_version_fits_the_column() -> None:
    assert len(
        next_version({f"2026-12-15.{n}" for n in range(2, 99)} | {"2026-12-15"}, "2026-12-15")
    ) <= (TERMS_VERSION_MAX_LENGTH)


def test_a_rule_is_trimmed_and_composed() -> None:
    assert clean_rule("  Wear sportswear.\u200b ") == "Wear sportswear."
    assert clean_rule("e\u0301") == "\u00e9"


@pytest.mark.parametrize("bad", ["", "   ", "\u200b", "a\x00b", "a\u202eb", "a\ud800b", "x" * 501])
def test_bad_rules_are_refused(bad: str) -> None:
    with pytest.raises(ValueError):
        clean_rule(bad)


def test_a_rule_at_the_limit_passes() -> None:
    assert len(clean_rule("x" * TERMS_RULE_MAX_LENGTH)) == TERMS_RULE_MAX_LENGTH


def test_a_hundredth_publication_on_one_day_still_gets_a_version() -> None:
    """No cap that turns into a ``500``: ``.100`` and beyond still fit ``VARCHAR(20)``."""
    taken = {"2026-12-15"} | {f"2026-12-15.{n}" for n in range(2, 100)}

    version = next_version(taken, "2026-12-15")

    assert version == "2026-12-15.100"
    assert len(version) <= TERMS_VERSION_MAX_LENGTH
