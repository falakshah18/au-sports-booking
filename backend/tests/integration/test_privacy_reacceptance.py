"""Agreeing again whenever the privacy notice or the terms change, against PostgreSQL (22 Dec 2026).

Product owner, 22 Dec 2026 (amends ADR-019): every time a Super admin publishes a new privacy
notice, or new terms, students (and staff who book for themselves) agree again on ``/terms``
before their next booking or photo upload. ``POST /me/terms`` now also takes ``privacy_version``
(the version the student was shown) and stores it with ``users.privacy_accepted_at`` (migration
0028). ``GET /me`` ``terms`` reports both versions; ``must_accept`` is true while either is owed.
The desk is never held up by it (open item 23).
"""

from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST
from app.models import AuditLog, TermsVersion
from app.models.enums import AuditAction, Role, VerificationStatus
from app.models.privacy_version import PrivacyVersion
from app.models.user import User
from app.repositories import personal_data
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.services.onboarding import PRIVACY_CHANGED_MESSAGE, TERMS_CHANGED_MESSAGE
from app.services.terms import TERMS_VERSION
from tests.conftest import ClientAs, FreezeTime, make_test_config
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-22T07:00:00+05:30"
ACCEPT = "/api/v1/me/terms"
BOOK = "/api/v1/bookings"
PUBLISH = "/api/v1/admin/privacy"
NEW = "2026-12-22"
TEXT = "## Who we are\nThe Sports Office runs the app.\n\n- Your name\n- Your email"
OWNER = "owner.personal@gmail.com"


@pytest.fixture
def test_config() -> AppConfig:
    # A personal-account Super admin (ADR-017) may only sign in while listed here.
    return make_test_config(SUPER_ADMIN_EMAILS=OWNER)


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


def _body(privacy: str = NEW, terms: str = TERMS_VERSION) -> dict[str, Any]:
    return {"terms_accepted": True, "terms_version": terms, "privacy_version": privacy}


async def _publish_privacy(db: AsyncSession, version: str = NEW, body: str = TEXT) -> None:
    db.add(PrivacyVersion(version=version, body=body))
    await db.flush()


async def _terms(client: httpx.AsyncClient) -> Any:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    return resp.json()["terms"]


async def _book(db: AsyncSession, client: httpx.AsyncClient) -> httpx.Response:
    venue = await make_venue(db, await make_sport(db))
    start = datetime(2026, 12, 22, 9, tzinfo=IST)
    return await client.post(
        BOOK,
        json={
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )


async def _audits(db: AsyncSession, user: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(user.id),
        AuditLog.action_type == AuditAction.TERMS_ACCEPTED,
    )
    return list((await db.scalars(stmt.order_by(AuditLog.created_at))).all())


# --- GET /me -------------------------------------------------------------------------------


async def test_me_reports_the_privacy_version_agreed_to_and_the_current_one(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)  # approved; agreed to both built-in versions

    terms = await _terms(client_as(student))

    assert terms["privacy_current_version"] == BUILT_IN_PRIVACY_VERSION
    assert terms["privacy_accepted_version"] == BUILT_IN_PRIVACY_VERSION
    assert terms["privacy_accepted_at"] is not None
    assert terms["privacy_accepted_at"].endswith("+05:30")
    assert terms["must_accept"] is False


async def test_a_published_privacy_notice_asks_an_approved_student_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    client = client_as(student)
    await _publish_privacy(db_session)

    terms = await _terms(client)

    assert terms["privacy_current_version"] == NEW
    assert terms["privacy_accepted_version"] == BUILT_IN_PRIVACY_VERSION
    assert terms["must_accept"] is True
    # The terms themselves did not change.
    assert terms["current_version"] == terms["accepted_version"] == TERMS_VERSION


async def test_a_super_admin_publishing_through_the_api_asks_everyone_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    waiting = await make_student(db_session, status=S.PENDING)
    admin = client_as(await make_staff(db_session))

    resp = await admin.post(PUBLISH, json={"based_on_version": "built-in", "body": TEXT})

    assert resp.status_code == 201, resp.text
    assert (await _terms(client_as(student)))["must_accept"] is True
    assert (await _terms(client_as(waiting)))["must_accept"] is True


async def test_an_account_from_before_migration_0028_agrees_once(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The new columns start NULL: everyone who agreed to the terms before is asked once."""
    student = await make_student(db_session, privacy_accepted_at=None, privacy_version=None)
    client = client_as(student)

    terms = await _terms(client)
    assert terms["must_accept"] is True
    assert terms["privacy_accepted_version"] is None
    assert terms["privacy_accepted_at"] is None

    resp = await client.post(ACCEPT, json=_body(privacy=BUILT_IN_PRIVACY_VERSION))

    assert resp.status_code == 200, resp.text
    assert resp.json()["terms"]["must_accept"] is False
    assert resp.json()["terms"]["privacy_accepted_version"] == BUILT_IN_PRIVACY_VERSION


async def test_a_republished_identical_notice_asks_nobody(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Text identical to the current notice publishes nothing (200 no-op), so nobody is asked."""
    student = await make_student(db_session)
    await _publish_privacy(db_session)
    client = client_as(student)
    assert (await client.post(ACCEPT, json=_body())).status_code == 200
    admin = client_as(await make_staff(db_session))

    resp = await admin.post(PUBLISH, json={"based_on_version": NEW, "body": TEXT})

    assert resp.status_code == 200, resp.text
    assert (await _terms(client))["must_accept"] is False


# --- POST /me/terms ---------------------------------------------------------------------------


async def test_agreeing_records_the_privacy_version_and_one_audit_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    await _publish_privacy(db_session)
    client = client_as(student)

    resp = await client.post(ACCEPT, json=_body())

    assert resp.status_code == 200, resp.text
    terms = resp.json()["terms"]
    assert (terms["privacy_accepted_version"], terms["must_accept"]) == (NEW, False)
    assert resp.json()["verification_status"] == "APPROVED"
    await db_session.refresh(student)
    assert student.privacy_version == NEW
    assert student.privacy_accepted_at is not None
    (audit,) = await _audits(db_session, student)
    assert audit.actor_id == student.id
    assert audit.details["before"] == {
        "terms_version": TERMS_VERSION,
        "privacy_version": "built-in",
    }
    assert audit.details["after"] == {"terms_version": TERMS_VERSION, "privacy_version": NEW}


async def test_a_repeat_when_nothing_is_owed_writes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    await _publish_privacy(db_session)
    client = client_as(student)
    assert (await client.post(ACCEPT, json=_body())).status_code == 200
    await db_session.refresh(student)
    first = student.privacy_accepted_at

    again = await client.post(ACCEPT, json=_body())

    assert again.status_code == 200, again.text
    await db_session.refresh(student)
    assert student.privacy_accepted_at == first
    assert len(await _audits(db_session, student)) == 1


async def test_a_stale_privacy_version_is_refused_and_nothing_is_written(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    await _publish_privacy(db_session)
    client = client_as(student)

    resp = await client.post(ACCEPT, json=_body(privacy=BUILT_IN_PRIVACY_VERSION))

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    assert resp.json()["message"] == PRIVACY_CHANGED_MESSAGE
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION
    assert await _audits(db_session, student) == []


async def test_stale_terms_with_a_current_privacy_version_are_still_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    db_session.add(TermsVersion(version="2026-12-22", rules=["Be kind."]))
    await db_session.flush()

    resp = await client_as(student).post(ACCEPT, json=_body(privacy=BUILT_IN_PRIVACY_VERSION))

    assert resp.status_code == 400, resp.text
    assert resp.json()["message"] == TERMS_CHANGED_MESSAGE
    await db_session.refresh(student)
    assert student.terms_version == TERMS_VERSION


async def test_a_body_without_the_privacy_version_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A tab still running the app from before this change sends only the terms version."""
    student = await make_student(db_session, privacy_accepted_at=None, privacy_version=None)

    resp = await client_as(student).post(
        ACCEPT, json={"terms_accepted": True, "terms_version": TERMS_VERSION}
    )

    assert resp.status_code == 422, resp.text
    await db_session.refresh(student)
    assert student.privacy_version is None


async def test_new_terms_alone_still_ask_again_and_restamp_both(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The existing rule is unchanged: a new terms version asks everyone again. The tick covers
    both texts, so both are stamped."""
    student = await make_student(db_session)
    client = client_as(student)
    db_session.add(TermsVersion(version="2026-12-22", rules=["Be kind."]))
    await db_session.flush()
    assert (await _terms(client))["must_accept"] is True

    resp = await client.post(
        ACCEPT, json=_body(privacy=BUILT_IN_PRIVACY_VERSION, terms="2026-12-22")
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["terms"]["must_accept"] is False
    await db_session.refresh(student)
    assert student.terms_version == "2026-12-22"
    assert student.privacy_accepted_at == student.terms_accepted_at


# --- What a pending agreement holds back -------------------------------------------------


async def test_booking_is_refused_until_the_new_privacy_notice_is_agreed_to(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    client = client_as(student)
    await _publish_privacy(db_session)

    refused = await _book(db_session, client)
    assert refused.status_code == 403, refused.text
    assert refused.json()["error_code"] == "TERMS_NOT_ACCEPTED"

    assert (await client.post(ACCEPT, json=_body())).status_code == 200
    booked = await _book(db_session, client)
    assert booked.status_code == 201, booked.text


async def test_photo_upload_is_refused_while_the_privacy_notice_is_owed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A new student agreed to the terms, then a new notice was published: no photos until they
    agree again (nothing is stored)."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    await _publish_privacy(db_session)

    resp = await client_as(student).post(
        "/api/v1/me/onboarding",
        data={"consent": "true"},
        files={
            "front_image": ("f.jpg", b"\xff\xd8\xff", "image/jpeg"),
            "back_image": ("b.jpg", b"\xff\xd8\xff", "image/jpeg"),
        },
    )

    assert resp.status_code == 403, resp.text
    assert resp.json()["error_code"] == "TERMS_NOT_ACCEPTED"
    await db_session.refresh(student)
    assert student.id_card_uploaded_at is None


async def test_a_waiting_student_agrees_and_keeps_their_photos_and_place(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.PENDING)
    uploaded_at = student.id_card_uploaded_at
    await _publish_privacy(db_session)

    resp = await client_as(student).post(ACCEPT, json=_body())

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "PENDING"
    await db_session.refresh(student)
    assert student.id_card_uploaded_at == uploaded_at


async def test_the_desk_approves_a_student_who_owes_the_new_notice(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Open item 23 holds for the privacy notice too: staff never wait for it."""
    student = await make_student(db_session, status=S.PENDING)
    await _publish_privacy(db_session)
    admin = client_as(await make_staff(db_session))

    resp = await admin.patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )

    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_who_book_agree_to_a_new_notice_before_their_next_booking(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(
        db_session,
        role=role,
        terms_accepted_at=datetime(2026, 12, 21, 9, tzinfo=IST),
        terms_version=TERMS_VERSION,
        privacy_accepted_at=datetime(2026, 12, 21, 9, tzinfo=IST),
        privacy_version=BUILT_IN_PRIVACY_VERSION,
    )
    client = client_as(staff)
    assert (await _terms(client))["must_accept"] is False
    await _publish_privacy(db_session)

    assert (await _terms(client))["must_accept"] is True
    refused = await _book(db_session, client)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await client.post(ACCEPT, json=_body())).status_code == 200
    assert (await _book(db_session, client)).status_code == 201


async def test_a_personal_account_super_admin_still_has_nothing_to_agree_to(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    owner = await make_staff(db_session, email=OWNER)
    await _publish_privacy(db_session)
    client = client_as(owner)

    resp = await client.get("/api/v1/me")

    assert resp.json()["terms"] is None
    refused = await client.post(ACCEPT, json=_body())
    assert (refused.status_code, refused.json()["error_code"]) == (403, "FORBIDDEN_ROLE")


# --- Personal data deletion -------------------------------------------------------------------


async def test_deleting_personal_data_clears_the_privacy_acceptance(
    db_session: AsyncSession,
) -> None:
    student = await make_student(db_session, status=S.EXPIRED)

    assert await personal_data.clear_profiles(db_session, [student.id]) == 1

    await db_session.refresh(student)
    assert student.privacy_accepted_at is None
    assert student.privacy_version is None
