"""Terms and conditions after every ID approval, against PostgreSQL (#150, G27, R3, ADR-014).

Nobody accepts at registration or while waiting for the ID check: ``POST /me/onboarding`` neither
asks for nor records the terms. Every approval (one at a time, in bulk, again after a rejection or
stopped access) clears the acceptance on file (``users.terms_accepted_at`` and
``users.terms_version`` together), and the approved student then accepts the current version with
``POST /me/terms``. ``GET /me`` ``terms`` says which applies and ``GET /terms`` serves the
versioned text. A new published version asks every approved student again.
"""

from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.models import AuditLog, TermsVersion
from app.models.enums import Role, VerificationStatus
from app.models.user import User
from app.repositories import users as users_repo
from app.services.terms import current_terms
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, make_test_config
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T11:00:00+05:30"
TODAY = date(2026, 12, 14)
VERSION = "2026-12-17"  # the built-in version, written by hand
ONBOARDING = "/api/v1/me/onboarding"
ACCEPT = "/api/v1/me/terms"
ACCEPT_BODY = {"terms_accepted": True, "terms_version": VERSION}
# The approval that started the student's last access period (well before NOW).
APPROVED_AT = datetime.fromisoformat("2026-06-10T10:00:00+05:30")


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


def _photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((64, 48), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((64, 48), "PNG"), "image/png"),
    }


async def _audits(db: AsyncSession, user: User, action: str) -> list[AuditLog]:
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(user.id), AuditLog.action_type == action
    )
    return list((await db.scalars(stmt.order_by(AuditLog.created_at))).all())


async def _me(client: httpx.AsyncClient) -> Any:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _me_terms(client: httpx.AsyncClient) -> Any:
    return (await _me(client))["terms"]


async def _approve(
    db: AsyncSession, client_as: ClientAs, student: User, **body: Any
) -> httpx.Response:
    approver = await make_staff(db, role=Role.ADMIN)
    return await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED", **body}
    )


# --- Registration does not ask -----------------------------------------------


async def test_first_registration_neither_asks_for_nor_records_the_terms(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    assert await _me_terms(client) == {
        "current_version": VERSION,
        "accepted_version": None,
        "accepted_at": None,
        "must_accept": False,
    }

    resp = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert resp.status_code == 200, resp.text
    assert resp.json()["terms"]["must_accept"] is False
    assert resp.json()["terms"]["accepted_version"] is None
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)
    assert await _audits(db_session, student, "TERMS_ACCEPTED") == []


@pytest.mark.parametrize(
    "extra",
    [
        {"terms_accepted": "true", "terms_version": VERSION},
        {"terms_accepted": "true", "terms_version": "1999-01-01"},
        {"terms_accepted": "banana"},
    ],
)
async def test_a_stale_client_sending_terms_fields_is_ignored(
    db_session: AsyncSession, client_as: ClientAs, extra: dict[str, str]
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)

    resp = await client_as(student).post(
        ONBOARDING, data={"consent": "true", **extra}, files=_photos()
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)
    assert await _audits(db_session, student, "TERMS_ACCEPTED") == []


@pytest.mark.parametrize("status", [S.PENDING, S.REVOKED])
async def test_a_waiting_or_rejected_student_is_not_asked_and_sending_photos_asks_nothing(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    student = await make_student(db_session, status=status)
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is False

    resp = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert resp.status_code == 200, resp.text
    assert resp.json()["terms"]["must_accept"] is False
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)


async def test_an_expired_student_is_not_asked_until_the_next_approval(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        verified_until=TODAY - timedelta(days=4),
        approved_at=APPROVED_AT,
        terms_accepted_at=APPROVED_AT,
        terms_version=VERSION,
    )
    client = client_as(student)

    assert (await _me_terms(client))["must_accept"] is False
    refused = await client.post(ACCEPT, json=ACCEPT_BODY)
    assert (refused.status_code, refused.json()["error_code"]) == (
        409,
        "INVALID_STATUS_TRANSITION",
    )


# --- Every approval uses up the acceptance -----------------------------------------------


async def test_approval_leaves_the_student_to_accept_and_records_the_used_up_version(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=APPROVED_AT, terms_version=VERSION
    )

    resp = await _approve(db_session, client_as, student)

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)
    (audit,) = await _audits(db_session, student, "ID_APPROVED")
    assert audit.details["before"]["terms_version"] == VERSION
    assert audit.details["after"]["terms_version"] is None
    assert await _me_terms(client_as(student)) == {
        "current_version": VERSION,
        "accepted_version": None,
        "accepted_at": None,
        "must_accept": True,
    }


async def test_approving_a_student_with_nothing_on_file_records_no_terms_change(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.PENDING)

    resp = await _approve(db_session, client_as, student)

    assert resp.status_code == 200, resp.text
    (audit,) = await _audits(db_session, student, "ID_APPROVED")
    assert "terms_version" not in audit.details["before"]
    assert "terms_version" not in audit.details["after"]


async def test_approval_is_never_refused_for_the_terms(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    never = await make_student(db_session, status=S.PENDING)
    old = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=APPROVED_AT, terms_version="2026-01-01"
    )

    for student in (never, old):
        resp = await _approve(db_session, client_as, student)
        assert resp.status_code == 200, resp.text


async def test_bulk_approval_clears_every_approved_students_acceptance(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.ADMIN)
    first = await make_student(db_session, status=S.PENDING)
    second = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=APPROVED_AT, terms_version="2026-01-01"
    )
    body = {
        "students": [
            {
                "user_id": str(s.id),
                "expected_id_card_uploaded_at": s.id_card_uploaded_at.isoformat(),  # type: ignore[union-attr]
            }
            for s in (first, second)
        ]
    }

    resp = await client_as(approver).post("/api/v1/admin/users/bulk-approve", json=body)

    assert resp.status_code == 200, resp.text
    assert [item["id"] for item in resp.json()["approved"]] == [str(first.id), str(second.id)]
    assert resp.json()["skipped"] == []
    for student in (first, second):
        await db_session.refresh(student)
        assert (student.terms_accepted_at, student.terms_version) == (None, None)
        assert (await _me_terms(client_as(student)))["must_accept"] is True


async def test_a_re_approval_after_rejection_asks_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session,
        status=S.REVOKED,
        approved_at=APPROVED_AT,
        terms_accepted_at=APPROVED_AT,
        terms_version=VERSION,
        rejection_code="PHOTO_UNCLEAR",
        rejection_message="Please retake the photo.",
    )

    resp = await _approve(db_session, client_as, student, expected_status="REVOKED")

    assert resp.status_code == 200, resp.text
    assert (await _me_terms(client_as(student)))["must_accept"] is True


async def test_an_approved_student_who_accepted_is_not_asked_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    accepted = APPROVED_AT + timedelta(minutes=5)
    student = await make_student(
        db_session,
        status=S.APPROVED,
        approved_at=APPROVED_AT,
        terms_accepted_at=accepted,
        terms_version=VERSION,
    )

    assert await _me_terms(client_as(student)) == {
        "current_version": VERSION,
        "accepted_version": VERSION,
        "accepted_at": "2026-06-10T10:05:00+05:30",
        "must_accept": False,
    }


# --- A new published version -----------------------------------------------


async def test_a_newly_published_version_asks_every_approved_student_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)  # approved, accepted the built-in version
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is False
    db_session.add(TermsVersion(version="2026-12-14.2", rules=["Be kind.", "Be on time."]))
    await db_session.flush()

    terms = await _me_terms(client)

    assert terms == {
        "current_version": "2026-12-14.2",
        "accepted_version": VERSION,
        "accepted_at": terms["accepted_at"],
        "must_accept": True,
    }
    stale = await client.post(ACCEPT, json=ACCEPT_BODY)
    assert (stale.status_code, stale.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    fresh = await client.post(
        ACCEPT, json={"terms_accepted": True, "terms_version": "2026-12-14.2"}
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["terms"]["must_accept"] is False
    assert fresh.json()["terms"]["accepted_version"] == "2026-12-14.2"


async def test_a_new_version_does_not_ask_a_waiting_student(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.PENDING)
    db_session.add(TermsVersion(version="2026-12-14.2", rules=["Be kind."]))
    await db_session.flush()

    terms = await _me_terms(client_as(student))

    assert (terms["current_version"], terms["must_accept"]) == ("2026-12-14.2", False)


# --- The row lock -----------------------------------------------


async def test_accepting_is_checked_again_under_the_row_lock(
    db_session: AsyncSession, client_as: ClientAs, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Access stopped between the first read and the lock: the acceptance is refused."""
    student = await make_student(db_session, terms_accepted_at=None)
    real = users_repo.get_for_update

    async def revoked_meanwhile(session: AsyncSession, user_id: Any) -> User | None:
        locked = await real(session, user_id)
        assert locked is not None
        locked.verification_status = S.REVOKED
        return locked

    monkeypatch.setattr(users_repo, "get_for_update", revoked_meanwhile)

    resp = await client_as(student).post(ACCEPT, json=ACCEPT_BODY)

    assert (resp.status_code, resp.json()["error_code"]) == (409, "INVALID_STATUS_TRANSITION")
    assert await _audits(db_session, student, "TERMS_ACCEPTED") == []


# --- GET /me and GET /terms -----------------------------------------------


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_have_no_terms_in_me(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)
    assert await _me_terms(client_as(staff)) is None


@pytest.mark.parametrize("role", [Role.STUDENT, Role.SUPER_ADMIN, Role.ADMIN])
async def test_get_terms_serves_the_current_version_to_anyone_signed_in(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    user = (
        await make_student(db_session, status=S.PENDING, with_id_card=False)
        if role == Role.STUDENT
        else await make_staff(db_session, role=role)
    )

    resp = await client_as(user).get("/api/v1/terms")

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    current = current_terms()
    assert resp.json() == {"version": VERSION, "rules": list(current.rules)}
    assert "no-show" not in " ".join(resp.json()["rules"]).lower()


async def test_get_terms_needs_a_session(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/terms")
    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("method", ["post", "put", "patch", "delete"])
async def test_get_terms_is_read_only(
    db_session: AsyncSession, client_as: ClientAs, method: str
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    resp = await getattr(client_as(student), method)("/api/v1/terms")
    assert resp.status_code == 405
