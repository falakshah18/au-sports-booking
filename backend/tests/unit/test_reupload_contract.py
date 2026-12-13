"""#42 / H16: the API, the frontend types and its MSW mocks agree (read as text, no generated
client), so the ID checks page and the student status pages work the same on the mock and the API.
"""

import re
from pathlib import Path

from app.services.admin_users import ACCESS_REVOKED_BOOKING_REASON
from app.services.onboarding import REUPLOAD_NOT_ALLOWED_MESSAGE

FRONTEND_SRC = Path(__file__).resolve().parents[3] / "frontend" / "src"
TYPES = FRONTEND_SRC / "lib" / "api" / "types.ts"
STUDENT_MOCKS = FRONTEND_SRC / "mocks" / "handlers" / "student.ts"
MOCK_RULES = FRONTEND_SRC / "mocks" / "rules.ts"


def _interface(name: str) -> str:
    source = TYPES.read_text(encoding="utf-8")
    pattern = rf"^export interface {name} (?:extends [^{{]+)?\{{\n(.*?)^\}}"
    match = re.search(pattern, source, re.M | re.S)
    assert match, f"no interface {name} in types.ts"
    return match.group(1)


def test_the_reject_body_carries_allow_reupload() -> None:
    assert re.search(r"^  allow_reupload\?: boolean \| null;$", _interface("RejectUserInput"), re.M)


def test_the_rejection_says_whether_new_photos_may_be_sent() -> None:
    assert re.search(r"^  allow_reupload: boolean;$", _interface("MeRejection"), re.M)


def test_the_correction_body_carries_the_graduation_year() -> None:
    assert re.search(r"^  graduation_year\?: number;$", _interface("UpdateVerificationInput"), re.M)


def test_the_mock_refuses_a_re_upload_with_the_api_message() -> None:
    mocks = STUDENT_MOCKS.read_text(encoding="utf-8")
    quoted = (f'"{REUPLOAD_NOT_ALLOWED_MESSAGE}"', f"'{REUPLOAD_NOT_ALLOWED_MESSAGE}'")

    assert any(text in mocks for text in quoted)


def test_the_mock_cancels_with_the_api_revocation_reason() -> None:
    assert f"accessRevoked: '{ACCESS_REVOKED_BOOKING_REASON}'" in MOCK_RULES.read_text(
        encoding="utf-8"
    )
