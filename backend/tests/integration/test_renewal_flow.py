"""The 6-month renewal end to end (ADR-012, #148): EXPIRED -> re-upload -> PENDING -> approved.

Business rules Rule 5 "Renewal": an ``EXPIRED`` student re-sends their ID photos (consent and two
photos; no programme or year since migration 0025), returns to ``PENDING`` and staff (an Admin or a
Super admin) approve them again for today + 6 months. The rules come first: they accept the
current terms before they send the photos (every renewal, ADR-014, 18 Dec 2026), and the approval
neither clears nor asks for them again.
"""

from datetime import date, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import now_utc
from app.models import AuditLog, EmailOutbox
from app.models.enums import Role, VerificationStatus
from app.models.user import User
from app.services.terms import TERMS_VERSION
from app.services.verification import assert_can_book
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, make_test_config
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
TODAY = date(2026, 12, 12)
NOW = "2026-12-12T11:00:00+05:30"
ONBOARDING = "/api/v1/me/onboarding"


@pytest.fixture
def test_config(tmp_path: Path) -> AppConfig:
    root = tmp_path / "id-cards"
    root.mkdir()
    return make_test_config(ID_CARD_STORAGE_DIR=root)


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)  # verification_validity_months = 6 (ADR-012)


def _photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
    }


async def _accept_terms(client: httpx.AsyncClient) -> None:
    """The rules step the re-verify screen shows before the photos."""
    resp = await client.post(
        "/api/v1/me/terms",
        json={
            "terms_accepted": True,
            "terms_version": TERMS_VERSION,
            "privacy_version": "built-in",
        },
    )
    assert resp.status_code == 200, resp.text


async def _resend(client: httpx.AsyncClient) -> httpx.Response:
    """What the re-verify screen sends: the rules accepted, then consent and the two photos."""
    await _accept_terms(client)
    return await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())


async def _expired_student(db: AsyncSession, **fields: Any) -> User:
    values: dict[str, Any] = {
        "status": S.EXPIRED,
        "verified_until": TODAY - timedelta(days=3),
        "expiry_reminder_sent_at": now_utc() - timedelta(days=40),
    }
    values.update(fields)
    return await make_student(db, **values)


async def _audits(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.target_id == str(student.id))
    return list((await db.scalars(stmt.order_by(AuditLog.created_at))).all())


async def _emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


@pytest.mark.parametrize("approver_role", [Role.ADMIN, Role.SUPER_ADMIN])
@pytest.mark.parametrize(
    "lapsed",
    [
        {"status": S.EXPIRED},
        # Stored APPROVED, but verified_until has passed and the nightly sweep has not run yet.
        {"status": S.APPROVED},
    ],
    ids=["swept", "not-swept"],
)
async def test_an_expired_student_renews_and_is_approved_for_six_more_months(
    db_session: AsyncSession, client_as: ClientAs, approver_role: Role, lapsed: dict[str, Any]
) -> None:
    approver = await make_staff(db_session, role=approver_role)
    student = await _expired_student(db_session, **lapsed)
    me_client = client_as(student)

    before = (await me_client.get("/api/v1/me")).json()
    sent = await _resend(me_client)
    after = (await me_client.get("/api/v1/me")).json()

    assert before["verification_status"] == "EXPIRED"
    assert sent.status_code == 200, sent.text
    assert after["verification_status"] == "PENDING"
    assert after["onboarding_complete"] is True
    assert after["terms"]["must_accept"] is False  # nothing to accept while they wait

    staff = client_as(approver)
    queue = (await staff.get("/api/v1/admin/users", params={"q": student.email})).json()
    (item,) = queue["items"]
    assert item["id"] == str(student.id)
    assert item["verification_status"] == "PENDING"
    assert item["proposed_verified_until"] == "2027-06-12"

    approved = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={
            "status": "APPROVED",
            "verified_until": None,
            "expected_status": "PENDING",
            "expected_id_card_uploaded_at": item["id_card_uploaded_at"],
        },
    )

    assert approved.status_code == 200, approved.text
    assert approved.json()["verification_status"] == "APPROVED"
    assert approved.json()["verified_until"] == "2027-06-12"
    await db_session.refresh(student)
    assert student.verification_status == S.APPROVED
    assert student.verified_until == date(2027, 6, 12)
    assert student.approved_by == approver.id
    # A new reminder is due before the new date.
    assert student.expiry_reminder_sent_at is None
    assert_can_book(student, date(2027, 6, 12), today=TODAY)
    (audit,) = [
        row for row in await _audits(db_session, student) if row.action_type == "ID_APPROVED"
    ]
    assert audit.details["before"]["verification_status"] == "PENDING"
    assert audit.details["after"]["verified_until"] == "2027-06-12"
    assert audit.details["source"] == "validity_months"
    assert [email.template for email in await _emails(db_session, student)] == [
        "VERIFICATION_APPROVED"
    ]
    me = (await me_client.get("/api/v1/me")).json()
    assert (me["verification_status"], me["verified_until"]) == ("APPROVED", "2027-06-12")
    # The rules were accepted for this renewal, before the photos: the approval keeps them and
    # asks for nothing more (ADR-014).
    assert student.terms_version == TERMS_VERSION and student.terms_accepted_at is not None
    assert me["terms"]["must_accept"] is False


async def test_a_renewed_student_lapses_again_after_the_new_date(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    approver = await make_staff(db_session, role=Role.ADMIN)
    student = await _expired_student(db_session)
    assert (await _resend(client_as(student))).status_code == 200
    resp = await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )
    assert resp.status_code == 200, resp.text

    frozen_time("2027-06-12T23:59:00+05:30")
    last_day = (await client_as(student).get("/api/v1/me")).json()
    frozen_time("2027-06-13T00:00:30+05:30")
    next_day = (await client_as(student).get("/api/v1/me")).json()

    assert last_day["verification_status"] == "APPROVED"
    assert next_day["verification_status"] == "EXPIRED"


async def test_a_student_cannot_re_approve(db_session: AsyncSession, client_as: ClientAs) -> None:
    student = await _expired_student(db_session)
    assert (await _resend(client_as(student))).status_code == 200
    caller = await make_student(db_session)

    resp = await client_as(caller).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")
    await db_session.refresh(student)
    assert student.verification_status == S.PENDING


async def test_a_programme_stored_before_0025_is_kept_but_never_asked_for(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Renewal no longer re-checks a programme: a closed one stored long ago changes nothing."""
    await db_session.execute(
        text("INSERT INTO programs (id, name, is_active) VALUES (77, 'Closed', false)")
    )
    student = await _expired_student(db_session, program_id=77, admission_year=2021)

    sent = await _resend(client_as(student))

    assert sent.status_code == 200, sent.text
    assert sent.json()["verification_status"] == "PENDING"
    await db_session.refresh(student)
    assert (student.program_id, student.admission_year) == (77, 2021)


async def test_the_approver_can_still_pick_a_one_off_date_at_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.ADMIN)
    student = await _expired_student(db_session)
    assert (await _resend(client_as(student))).status_code == 200

    resp = await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "APPROVED", "verified_until": "2027-01-31"},
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verified_until"] == "2027-01-31"
    (audit,) = [
        row for row in await _audits(db_session, student) if row.action_type == "ID_APPROVED"
    ]
    assert audit.details["source"] == "manual"


async def test_a_renewal_upload_needs_the_terms_accepted_first(
    db_session: AsyncSession, client_as: ClientAs, test_config: AppConfig
) -> None:
    student = await _expired_student(
        db_session, terms_accepted_at=now_utc() - timedelta(days=190), terms_version=TERMS_VERSION
    )
    client = client_as(student)
    assert (await client.get("/api/v1/me")).json()["terms"]["must_accept"] is True

    refused = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    await db_session.refresh(student)
    assert student.verification_status == S.EXPIRED
    assert list(test_config.ID_CARD_STORAGE_DIR.iterdir()) == []
    await _accept_terms(client)
    sent = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())
    assert sent.status_code == 200, sent.text
    await db_session.refresh(student)
    assert (student.terms_version, student.verification_status) == (TERMS_VERSION, S.PENDING)
    assert [
        a for a in await _audits(db_session, student) if a.action_type == "TERMS_ACCEPTED"
    ] != []
    assert (await client.get("/api/v1/me")).json()["terms"]["must_accept"] is False


async def test_a_renewed_student_is_not_asked_for_the_terms_after_the_approval(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.ADMIN)
    student = await _expired_student(
        db_session, terms_accepted_at=now_utc() - timedelta(days=190), terms_version=TERMS_VERSION
    )
    client = client_as(student)
    assert (await _resend(client)).status_code == 200
    approved = await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )
    assert approved.status_code == 200, approved.text

    me = (await client.get("/api/v1/me")).json()

    assert me["verification_status"] == "APPROVED"
    assert me["terms"] == {
        "current_version": TERMS_VERSION,
        "accepted_version": TERMS_VERSION,
        "accepted_at": me["terms"]["accepted_at"],
        "privacy_current_version": "built-in",
        "privacy_accepted_version": "built-in",
        "privacy_accepted_at": me["terms"]["privacy_accepted_at"],
        "must_accept": False,
    }
    assert me["terms"]["accepted_at"] is not None
