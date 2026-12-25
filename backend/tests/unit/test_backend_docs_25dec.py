"""Two backend docs that said something the code does not (round 2 of the review, 25 Dec 2026).

b-6: the handover's error-code table listed sign-in, health and the scheduler tick as the only
sources of ``503 SERVICE_UNAVAILABLE``, so an on-call engineer seeing 503s on POST /me/onboarding
was not pointed at the ID photo decode slot. b-7: the ``one_line`` docstring said names and reasons
are refused with direction controls where they are typed, but only sport and court names and the
rules and privacy text are; staff reasons and Google names have them removed. Both tests failed
before the fix.
"""

import re
from pathlib import Path

import pytest

from app.schemas.admin_users import clean_reason
from app.schemas.text import clean_text_line
from app.services.auth import clean_full_name
from app.services.email.formatting import one_line

REPO = Path(__file__).resolve().parents[3]
APP = REPO / "backend" / "app"
OVERRIDE = "\u202e"  # RIGHT-TO-LEFT OVERRIDE


def _error_table_row(code: str) -> str:
    backend = (REPO / "handover" / "code-reference" / "backend.md").read_text(encoding="utf-8")
    return next(row for row in backend.splitlines() if row.startswith(f"| `{code}` |"))


def _modules_raising(code: str) -> set[str]:
    found = set()
    for path in APP.rglob("*.py"):
        if f"ErrorCode.{code}" in path.read_text(encoding="utf-8"):
            found.add(".".join(path.relative_to(APP).with_suffix("").parts))
    return found - {"core.errors"}  # defines the code and maps framework 503s to it


def test_the_error_table_names_every_module_that_answers_service_unavailable() -> None:
    raising = _modules_raising("SERVICE_UNAVAILABLE")
    assert "services.id_card_images" in raising  # the decode slot (IDPHOTO-0)
    named = set(re.findall(r"`([a-z_.0-9]+)`", _error_table_row("SERVICE_UNAVAILABLE")))
    assert raising <= named, raising - named


def test_the_one_line_docstring_says_what_each_entry_point_does_with_direction_controls() -> None:
    doc = " ".join((one_line.__doc__ or "").split())
    assert "Names and reasons are refused" not in doc
    for name in ("clean_text_line", "clean_reason", "clean_full_name"):
        assert name in doc
    # What it now says, checked against the code: refused only where clean_text_line is used ...
    with pytest.raises(ValueError):
        clean_text_line(f"Court {OVERRIDE}1")
    # ... removed from a staff reason and from a Google name.
    assert clean_reason(f"Photo {OVERRIDE}unclear") == "Photo unclear"
    assert clean_full_name(f"Asha {OVERRIDE}Patel") == "Asha Patel"
    assert one_line(f"Reason: {OVERRIDE}x") == "Reason: x"
