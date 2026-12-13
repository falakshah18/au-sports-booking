"""Adversarial inputs and legacy rows for ``graduation_year`` (13 Dec 2026 decision).

At first verification students give both their admission (enrolment) year and their graduation
year. The graduation year is required by ``POST /me/onboarding`` (from the admission year to this
IST year + 10), informational only (it never sets or moves ``verified_until``, ADR-012), and
``NULL`` for everyone who onboarded before migration 0014: those students must still be shown,
approved and able to re-verify.
"""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST, today_ist
from app.models.enums import Role, VerificationStatus
from app.models.program import Program
from app.services.terms import TERMS_VERSION
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, MakeUser, make_test_config
from tests.factories import make_booking, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
PATH = "/api/v1/me/onboarding"


def _message() -> str:
    return f"Pick your graduation year: from your enrolment year to {today_ist().year + 10}."


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


@pytest.fixture
async def program(db_session: AsyncSession) -> Program:
    program = Program(name="BTech")
    db_session.add(program)
    await db_session.flush()
    return program


def stored_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


def fields(program: Program, **overrides: Any) -> dict[str, Any]:
    values: dict[str, Any] = {
        "program_id": str(program.id),
        "admission_year": str(today_ist().year - 1),
        "graduation_year": str(today_ist().year + 3),
        "consent": "true",
        "terms_accepted": "true",
        "terms_version": TERMS_VERSION,
    }
    values.update(overrides)
    return values


def photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
    }


async def _refused(client: httpx.AsyncClient, data: Any, files: Any = None) -> dict[str, Any]:
    resp = await client.post(PATH, data=data, files=files if files is not None else photos())
    assert resp.status_code == 400, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == "INVALID_ONBOARDING"
    return body


# --- Hostile values --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    [
        "true",
        "True",
        "false",
        "1",  # a bool-ish 1 is a year long before any admission year
        "",
        "   ",
        "abc",
        "2030.0",
        "2.03e3",
        "1e4",
        "+2030",
        "-2030",
        "0",
        "-0",
        "0x7ea",
        "2_030",
        "20 30",
        "2030\x00",
        "\u0662\u0660\u0663\u0660",  # Arabic-Indic digits: isdecimal() but not ASCII
        "\uff12\uff10\uff13\uff10",  # full-width digits
        "32768",  # just past SMALLINT: refused by the range, never a DataError (500)
        "65535",
        "999999999",  # nine digits: the longest number _int_field reads
        "1000000000",
        "99999999999999999999",
        "9" * 5000,  # past Python's int-from-str digit limit
        "null",
        "None",
        "[2030]",
        '{"year": 2030}',
    ],
)
async def test_a_hostile_graduation_year_is_refused_and_nothing_is_written(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    program: Program,
    storage: Path,
    value: str,
) -> None:
    student = await make_user()

    body = await _refused(client_as(student), fields(program, graduation_year=value))

    assert body["message"] == _message()
    assert stored_files(storage) == []
    await db_session.refresh(student)
    assert (student.program_id, student.admission_year, student.graduation_year) == (
        None,
        None,
        None,
    )
    assert student.id_card_front_path is None


@pytest.mark.parametrize("before", [1, 2, 10])
async def test_a_year_before_the_admission_year_is_refused(
    make_user: MakeUser, client_as: ClientAs, program: Program, storage: Path, before: int
) -> None:
    admission = today_ist().year - 1
    data = fields(program, admission_year=str(admission), graduation_year=str(admission - before))

    body = await _refused(client_as(await make_user()), data)

    assert body["message"] == _message()
    assert stored_files(storage) == []


@pytest.mark.parametrize("ahead", [11, 12, 100, 7000])
async def test_a_far_future_year_is_refused(
    make_user: MakeUser, client_as: ClientAs, program: Program, ahead: int
) -> None:
    data = fields(program, graduation_year=str(today_ist().year + ahead))

    body = await _refused(client_as(await make_user()), data)

    assert body["message"] == _message()


async def test_leading_zeros_and_whitespace_are_read_like_the_admission_year(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, program: Program
) -> None:
    student = await make_user()
    graduation = today_ist().year + 2

    resp = await client_as(student).post(
        PATH, data=fields(program, graduation_year=f" \t0{graduation}\n"), files=photos()
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.graduation_year == graduation


@pytest.mark.parametrize(
    ("values", "accepted"),
    [
        (lambda y: [str(y + 3), "1900"], False),  # the last value wins, as for every field
        (lambda y: ["1900", str(y + 3)], True),
        (lambda y: [str(y + 3), ""], False),
    ],
    ids=["good-then-bad", "bad-then-good", "good-then-empty"],
)
async def test_a_repeated_graduation_year_uses_the_last_value(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    program: Program,
    storage: Path,
    values: Any,
    accepted: bool,
) -> None:
    student = await make_user()
    data = fields(program, graduation_year=values(today_ist().year))

    resp = await client_as(student).post(PATH, data=data, files=photos())

    if accepted:
        assert resp.status_code == 200, resp.text
        await db_session.refresh(student)
        assert student.graduation_year == today_ist().year + 3
    else:
        assert resp.status_code == 400, resp.text
        assert resp.json()["message"] == _message()
        assert stored_files(storage) == []


async def test_a_graduation_year_sent_as_a_file_is_refused(
    make_user: MakeUser, client_as: ClientAs, program: Program, storage: Path
) -> None:
    """A file part is never a number (``_int_field``); with both photos it is a third file, so
    the form is refused as unreadable before any field is read."""
    data = fields(program)
    del data["graduation_year"]
    files = [
        ("front_image", photos()["front_image"]),
        ("back_image", photos()["back_image"]),
        ("graduation_year", ("y.txt", str(today_ist().year + 3).encode(), "text/plain")),
    ]

    body = await _refused(client_as(await make_user()), data, files)

    assert body["message"] == "We couldn't read that form. Please try again."
    assert stored_files(storage) == []


async def test_a_bad_graduation_year_is_reported_before_the_photos_are_read(
    make_user: MakeUser, client_as: ClientAs, program: Program, storage: Path
) -> None:
    """Details are cheap and checked first: a broken photo does not hide the year message."""
    files = {
        "front_image": ("front.jpg", b"not a photo", "image/jpeg"),
        "back_image": ("back.jpg", b"not a photo", "image/jpeg"),
    }

    body = await _refused(
        client_as(await make_user()), fields(program, graduation_year="abc"), files
    )

    assert body["message"] == _message()
    assert stored_files(storage) == []


async def test_the_six_fields_still_fit_the_field_limit_with_one_to_spare(
    make_user: MakeUser, client_as: ClientAs, program: Program
) -> None:
    """``max_fields=7`` counts text fields only: the six real ones plus one unknown parse."""
    resp = await client_as(await make_user()).post(
        PATH, data=fields(program, phone="9999999999"), files=photos()
    )

    assert resp.status_code == 200, resp.text
    assert "phone" not in resp.json()  # never collected, never echoed


async def test_staff_cannot_set_a_graduation_year_through_onboarding(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    staff = await make_staff(db_session, role=Role.RECEPTION_ADMIN)

    resp = await client_as(staff).post(PATH, data=fields(program), files=photos())

    assert resp.status_code == 403
    await db_session.refresh(staff)
    assert staff.graduation_year is None


# --- Informational only: never touches verified_until ------------------------------------------


@pytest.mark.parametrize("graduation_offset", [0, 10])
async def test_approval_ignores_the_graduation_year(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    graduation_offset: int,
) -> None:
    """Graduating this year does not cap the six-month approval, and ten years out does not
    stretch it (ADR-012)."""
    frozen_time(datetime(2026, 12, 13, 10, 0, tzinfo=IST))
    admin = await make_staff(db_session)
    student = await make_student(
        db_session, status=S.PENDING, admission_year=2023, graduation_year=2026 + graduation_offset
    )

    detail = await client_as(admin).get(f"/api/v1/admin/users/{student.id}")
    approved = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )

    assert detail.json()["proposed_verified_until"] == "2027-06-13"
    assert approved.status_code == 200, approved.text
    assert approved.json()["verified_until"] == "2027-06-13"
    assert approved.json()["graduation_year"] == 2026 + graduation_offset


# --- Students who onboarded before the decision (graduation_year NULL) -------------------------


async def test_a_legacy_student_is_shown_and_approved_with_a_null_graduation_year(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    legacy = await make_student(db_session, status=S.PENDING, graduation_year=None)
    client = client_as(admin)

    queue = await client.get("/api/v1/admin/users", params={"q": legacy.email})
    approved = await client.patch(
        f"/api/v1/admin/users/{legacy.id}/status", json={"status": "APPROVED"}
    )

    assert queue.status_code == 200, queue.text
    (item,) = queue.json()["items"]
    assert item["verification_status"] == "PENDING"  # in the waiting queue, not on onboarding
    assert item["graduation_year"] is None
    assert approved.status_code == 200, approved.text
    assert approved.json()["verification_status"] == "APPROVED"
    assert approved.json()["graduation_year"] is None


async def test_a_legacy_student_can_be_bulk_approved(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    legacy = await make_student(db_session, status=S.PENDING, graduation_year=None)
    assert legacy.id_card_uploaded_at is not None

    resp = await client_as(admin).post(
        "/api/v1/admin/users/bulk-approve",
        json={
            "students": [
                {
                    "user_id": str(legacy.id),
                    "expected_id_card_uploaded_at": legacy.id_card_uploaded_at.isoformat(),
                }
            ]
        },
    )

    assert resp.status_code == 200, resp.text
    assert [row["id"] for row in resp.json()["approved"]] == [str(legacy.id)]


async def test_a_legacy_student_can_still_book_and_shows_null_on_the_roster(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(datetime(2026, 12, 14, 10, 50, tzinfo=UTC))  # 16:20 IST
    staff = await make_staff(db_session, role=Role.VIEW_ONLY)
    venue = await make_venue(db_session, await make_sport(db_session, name="Badminton"))
    legacy = await make_student(db_session, graduation_year=None)
    current = await make_student(db_session, admission_year=2025, graduation_year=2029)
    start = datetime(2026, 12, 14, 16, 0, tzinfo=IST)
    await make_booking(db_session, legacy, venue, start, spot_no=1)
    await make_booking(db_session, current, venue, start, spot_no=2)

    resp = await client_as(staff).get(
        "/api/v1/admin/bookings/roster",
        params={"venue_id": venue.id, "start": start.isoformat()},
    )

    assert resp.status_code == 200, resp.text
    years = [(p["admission_year"], p["graduation_year"]) for p in resp.json()["players"]]
    assert years == [(legacy.admission_year, None), (2025, 2029)]


async def test_a_legacy_expired_student_must_add_the_year_to_re_verify(
    db_session: AsyncSession, client_as: ClientAs, program: Program, storage: Path
) -> None:
    """``/reverify`` pre-fills from ``GET /me``, where the year is null: sending the old details
    alone is refused with the year message, and adding it re-queues them without touching the
    lapsed ``verified_until``."""
    lapsed = today_ist() - timedelta(days=3)
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        program=program,
        admission_year=2024,
        graduation_year=None,
        verified_until=lapsed,
    )
    client = client_as(student)
    me = (await client.get("/api/v1/me")).json()
    assert me["verification_status"] == "EXPIRED"
    assert me["graduation_year"] is None
    old = {"program_id": str(program.id), "admission_year": "2024", "consent": "true"}
    old["terms_accepted"] = "true"
    old["terms_version"] = TERMS_VERSION

    refused = await client.post(PATH, data=old, files=photos())
    await db_session.refresh(student)
    status_after_refusal = student.verification_status
    sent = await client.post(PATH, data={**old, "graduation_year": "2028"}, files=photos())

    assert refused.status_code == 400
    assert refused.json()["message"] == _message()
    assert status_after_refusal == S.EXPIRED
    assert sent.status_code == 200, sent.text
    assert sent.json()["verification_status"] == "PENDING"
    assert sent.json()["graduation_year"] == 2028
    await db_session.refresh(student)
    assert student.graduation_year == 2028
    assert student.verified_until == lapsed


async def test_re_verifying_can_change_the_graduation_year(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, program: Program
) -> None:
    student = await make_user()
    client = client_as(student)
    first = await client.post(PATH, data=fields(program), files=photos())
    second = await client.post(
        PATH, data=fields(program, graduation_year=str(today_ist().year + 5)), files=photos()
    )

    assert first.status_code == second.status_code == 200
    await db_session.refresh(student)
    assert student.graduation_year == today_ist().year + 5


async def test_a_student_whose_stored_years_break_the_new_rule_can_fix_them(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, program: Program
) -> None:
    """A graduation year stored long ago may now be in the past or too far ahead; it does not
    block anything, and the next upload replaces it with a valid one."""
    student = await make_user(
        admission_year=today_ist().year - 9, graduation_year=today_ist().year - 5
    )
    resp = await client_as(student).post(PATH, data=fields(program), files=photos())

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert (student.admission_year, student.graduation_year) == (
        today_ist().year - 1,
        today_ist().year + 3,
    )


async def test_the_graduation_year_is_never_logged(
    make_user: MakeUser,
    client_as: ClientAs,
    program: Program,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("DEBUG")
    odd_year = str(today_ist().year + 7)

    resp = await client_as(await make_user()).post(
        PATH, data=fields(program, graduation_year=odd_year), files=photos()
    )
    refused = await client_as(await make_user()).post(
        PATH, data=fields(program, graduation_year="31337"), files=photos()
    )

    assert resp.status_code == 200
    assert refused.status_code == 400
    assert odd_year not in caplog.text
    assert "31337" not in caplog.text


async def test_an_unrelated_user_row_never_gets_a_graduation_year(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, program: Program
) -> None:
    other = await make_user()
    student = await make_user()

    resp = await client_as(student).post(PATH, data=fields(program), files=photos())

    assert resp.status_code == 200
    await db_session.refresh(other)
    assert other.graduation_year is None


async def test_the_api_date_window_moves_with_the_ist_new_year(
    make_user: MakeUser, client_as: ClientAs, program: Program, frozen_time: FreezeTime
) -> None:
    """31 Dec 19:00 UTC is 1 Jan in IST: this year + 10 is computed from the IST date."""
    frozen_time(datetime(2026, 12, 31, 19, 0, tzinfo=UTC))
    assert today_ist() == date(2027, 1, 1)

    ok = await client_as(await make_user()).post(
        PATH, data=fields(program, graduation_year="2037"), files=photos()
    )
    too_far = await client_as(await make_user()).post(
        PATH, data=fields(program, graduation_year="2038"), files=photos()
    )

    assert ok.status_code == 200, ok.text
    assert too_far.status_code == 400
    assert too_far.json()["message"] == (
        "Pick your graduation year: from your enrolment year to 2037."
    )


async def test_a_promoted_student_keeps_the_year_on_the_row_but_staff_endpoints_ignore_it(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """``GET /me`` returns the column as stored for staff too, like ``admission_year``."""
    row = await make_student(db_session, graduation_year=2028)
    row.role = Role.RECEPTION_ADMIN
    row.verified_until = None
    row.verification_status = S.APPROVED
    await db_session.flush()

    body = (await client_as(row).get("/api/v1/me")).json()

    assert body["role"] == "reception_admin"
    assert body["graduation_year"] == 2028
    assert body["onboarding_complete"] is True
