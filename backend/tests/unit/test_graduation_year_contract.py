"""The graduation year rule is the same in the API, the frontend and its MSW mocks (13 Dec 2026).

The frontend has no generated client, so these tests read its TypeScript as text: the bound and
the error message the onboarding form and the mock use must be the API's, and every response type
that carries ``admission_year`` must carry ``graduation_year`` too.
"""

import re
from pathlib import Path

import pytest

from app.services.onboarding import (
    GRADUATION_YEAR_MAX_AHEAD_YEARS,
    INVALID_GRADUATION_YEAR_MESSAGE,
)

FRONTEND_SRC = Path(__file__).resolve().parents[3] / "frontend" / "src"
TYPES = FRONTEND_SRC / "lib" / "api" / "types.ts"
DRAFT = FRONTEND_SRC / "features" / "onboarding" / "draft.ts"
STUDENT_MOCKS = FRONTEND_SRC / "mocks" / "handlers" / "student.ts"


def _interface(name: str) -> str:
    source = TYPES.read_text(encoding="utf-8")
    pattern = rf"^export interface {name} (?:extends [^{{]+)?\{{\n(.*?)^\}}"
    match = re.search(pattern, source, re.M | re.S)
    assert match, f"no interface {name} in types.ts"
    return match.group(1)


def test_the_frontend_bound_is_the_api_bound() -> None:
    assert re.search(
        rf"export const GRADUATION_YEAR_MAX_AHEAD_YEARS = {GRADUATION_YEAR_MAX_AHEAD_YEARS};",
        DRAFT.read_text(encoding="utf-8"),
    )


def test_the_mock_answers_with_the_api_message() -> None:
    prefix, _, suffix = INVALID_GRADUATION_YEAR_MESSAGE.partition("{newest}")
    mocks = STUDENT_MOCKS.read_text(encoding="utf-8")

    assert f"`{prefix}${{" in mocks, "the mock must build the API's message with the newest year"
    assert f"}}{suffix}`" in mocks


@pytest.mark.parametrize("name", ["Me", "AdminStudent", "RosterPlayer"])
def test_every_type_with_the_admission_year_has_the_graduation_year(name: str) -> None:
    body = _interface(name)

    assert "  admission_year: number | null;" in body
    assert re.search(r"^  graduation_year: number \| null;$", body, re.M)


def test_the_onboarding_input_requires_the_graduation_year() -> None:
    body = _interface("OnboardingInput")

    assert re.search(r"^  graduation_year: number;$", body, re.M)
