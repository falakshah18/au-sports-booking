"""#43: the frontend types carry what GET /me and the ID checks item send (read as text).

``expired_on`` and ``cancelled_after_expiry_count`` are always present on ``GET /me`` now, so the
``Me`` type has them as required fields; the ID checks item carries ``previous_rejection``
(decision G16), the earlier reason of a student who re-applied.
"""

import re
from pathlib import Path

from app.schemas.admin_users import AdminStudent
from app.schemas.me import MeResponse

TYPES = Path(__file__).resolve().parents[3] / "frontend" / "src" / "lib" / "api" / "types.ts"


def _interface(name: str) -> str:
    source = TYPES.read_text(encoding="utf-8")
    pattern = rf"^export interface {name} (?:extends [^{{]+)?\{{\n(.*?)^\}}"
    match = re.search(pattern, source, re.M | re.S)
    assert match, f"no interface {name} in types.ts"
    return match.group(1)


def test_me_has_the_re_verify_fields_as_always_present() -> None:
    body = _interface("Me")

    assert {"expired_on", "cancelled_after_expiry_count"} <= set(MeResponse.model_fields)
    assert re.search(r"^  expired_on: IsoDate \| null;$", body, re.M)
    assert re.search(r"^  cancelled_after_expiry_count: number;$", body, re.M)


def test_the_student_item_has_the_previous_rejection() -> None:
    assert "previous_rejection" in AdminStudent.model_fields
    assert re.search(
        r"^  previous_rejection: StudentRejection \| null;$", _interface("AdminStudent"), re.M
    )
