"""Trying to break agreeing again to a new privacy notice (22 Dec 2026).

Each test is an attack or an edge someone could hit: spoofed, stale or odd versions, types and
fields, a body from an old tab, a notice published mid-request, a double submit, another user's
row, the photo form as a side door, the database as a backstop, and an emptied versions table.
The rule they defend: nobody books or sends photos on an agreement to a notice that is not the
current one, and nothing marks someone as agreed who did not tick the box for that version.
"""

import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST
from app.models import AuditLog, User
from app.models.enums import AuditAction, Role, VerificationStatus
from app.models.privacy_version import PrivacyVersion
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.services import onboarding
from app.services.onboarding import PRIVACY_CHANGED_MESSAGE, accept_terms
from app.services.terms import TERMS_VERSION
from tests.conftest import ClientAs, CommittedDb, FreezeTime, run_concurrently
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-22T07:00:00+05:30"
ACCEPT = "/api/v1/me/terms"
NEW = "2026-12-22"
TEXT = "## Who we are\nThe Sports Office runs the app."


@pytest.fixture(autouse=True)
async def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


@pytest.fixture
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


def _body(privacy: Any = NEW, **extra: Any) -> dict[str, Any]:
    return {"terms_accepted": True, "terms_version": TERMS_VERSION, "privacy_version": privacy} | (
        extra
    )


async def _publish(db: AsyncSession, version: str = NEW, body: str = TEXT) -> None:
    db.add(PrivacyVersion(version=version, body=body))
    await db.flush()


async def _audit_count(db: AsyncSession, user: User) -> int:
    stmt = (
        select(func.count())
        .select_from(AuditLog)
        .where(
            AuditLog.target_id == str(user.id),
            AuditLog.action_type == AuditAction.TERMS_ACCEPTED,
        )
    )
    return int((await db.execute(stmt)).scalar_one())


async def _must_accept(client: httpx.AsyncClient) -> bool:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    return bool(resp.json()["terms"]["must_accept"])


# --- Spoofed and stale versions ----------------------------------------------------------------


@pytest.mark.usefixtures("_settings")
@pytest.mark.parametrize(
    "spoof",
    [
        pytest.param(BUILT_IN_PRIVACY_VERSION, id="built-in-after-a-publication"),
        pytest.param("2026-12-21", id="an-older-published-version"),
        pytest.param("2099-01-01", id="a-future-version"),
        pytest.param("2026-12-22.2", id="a-version-not-published-yet"),
        pytest.param(TERMS_VERSION, id="the-terms-version"),
        pytest.param(" 2026-12-22", id="leading-space"),
        pytest.param("2026-12-22 ", id="trailing-space"),
        pytest.param("2026\u201012\u201022", id="unicode-hyphens"),
        pytest.param("\uff12\uff10\uff12\uff16-12-22", id="full-width-digits"),
        pytest.param("2026-12-22\u200b", id="zero-width-space"),
        pytest.param("BUILT-IN", id="case"),
        pytest.param("*", id="wildcard"),
        pytest.param("' OR '1'='1", id="sql"),
    ],
)
async def test_only_the_exact_current_version_is_an_agreement(
    db_session: AsyncSession, client_as: ClientAs, spoof: str
) -> None:
    await _publish(db_session, "2026-12-21", "Older notice.")
    await _publish(db_session)
    student = await make_student(db_session)
    client = client_as(student)

    resp = await client.post(ACCEPT, json=_body(spoof))

    assert resp.status_code in (400, 422), resp.text
    if resp.status_code == 400:
        assert resp.json()["message"] == PRIVACY_CHANGED_MESSAGE
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION
    assert await _audit_count(db_session, student) == 0
    assert await _must_accept(client) is True


@pytest.mark.usefixtures("_settings")
@pytest.mark.parametrize(
    "body",
    [
        pytest.param(_body(None), id="null"),
        pytest.param(_body(20261222), id="number"),
        pytest.param(_body(True), id="bool"),
        pytest.param(_body([NEW]), id="list"),
        pytest.param(_body({"version": NEW}), id="object"),
        pytest.param(_body(""), id="empty"),
        pytest.param(_body("x" * 21), id="one-over-the-column"),
        pytest.param(_body("x" * 10_000), id="huge"),
        pytest.param(_body(privacy_accepted=True), id="extra-field"),
        pytest.param(_body(user_id=str(uuid.uuid4())), id="someone-elses-id"),
        pytest.param(_body(privacy_accepted_at="2020-01-01T00:00:00+05:30"), id="backdated"),
        pytest.param({"terms_accepted": True, "terms_version": TERMS_VERSION}, id="old-tab-body"),
        pytest.param(
            {"terms_accepted": "true", "terms_version": TERMS_VERSION, "privacy_version": NEW},
            id="string-tick",
        ),
    ],
)
async def test_malformed_bodies_are_refused_without_writing(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    await _publish(db_session)
    student = await make_student(db_session)

    resp = await client_as(student).post(ACCEPT, json=body)

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR"), resp.text
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION
    assert await _audit_count(db_session, student) == 0


# --- Side doors ----------------------------------------------------------------------------------


@pytest.mark.usefixtures("_settings")
async def test_the_photo_form_cannot_carry_a_privacy_agreement(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Extra form fields are read past: sending ``privacy_version`` with the photos records
    nothing and the upload is still refused. The student agreed to the rules, so only the new
    notice is owed."""
    student = await make_student(
        db_session,
        status=S.PENDING,
        with_id_card=False,
        terms_accepted_at=datetime(2026, 12, 1, 10, tzinfo=IST),
    )
    await _publish(db_session)

    resp = await client_as(student).post(
        "/api/v1/me/onboarding",
        data={"consent": "true", "privacy_version": NEW, "terms_accepted": "true"},
        files={
            "front_image": ("f.jpg", b"\xff\xd8\xff", "image/jpeg"),
            "back_image": ("b.jpg", b"\xff\xd8\xff", "image/jpeg"),
        },
    )

    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION


@pytest.mark.usefixtures("_settings")
async def test_staff_agreeing_never_touches_a_students_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await _publish(db_session)
    student = await make_student(db_session)
    admin = await make_staff(db_session, role=Role.ADMIN)

    resp = await client_as(admin).post(ACCEPT, json=_body())

    assert resp.status_code == 200, resp.text
    assert resp.json()["id"] == str(admin.id)
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION


@pytest.mark.usefixtures("_settings")
async def test_signed_out_and_tokenless_requests_are_refused(
    db_session: AsyncSession,
    client_as: ClientAs,
    client: httpx.AsyncClient,
    test_config: AppConfig,
) -> None:
    await _publish(db_session)
    student = await make_student(db_session)
    no_csrf = client_as(student)
    del no_csrf.headers["X-CSRF-Token"]

    signed_out = await client.post(
        ACCEPT, json=_body(), headers={"Origin": test_config.CORS_ORIGINS[0]}
    )
    without_token = await no_csrf.post(ACCEPT, json=_body())

    assert (signed_out.status_code, signed_out.json()["error_code"]) == (401, "UNAUTHENTICATED")
    assert (without_token.status_code, without_token.json()["error_code"]) == (403, "CSRF_FAILED")
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION


@pytest.mark.usefixtures("_settings")
async def test_publishing_never_rewrites_anyones_stored_agreement(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A Super admin's publication asks again by comparison only: no mass update that could mark
    people as agreed (or wipe what they agreed to)."""
    student = await make_student(db_session)
    accepted_at = student.privacy_accepted_at
    admin = client_as(await make_staff(db_session))

    resp = await admin.post(
        "/api/v1/admin/privacy", json={"based_on_version": "built-in", "body": TEXT}
    )

    assert resp.status_code == 201, resp.text
    await db_session.refresh(student)
    assert (student.privacy_version, student.privacy_accepted_at) == (
        BUILT_IN_PRIVACY_VERSION,
        accepted_at,
    )


@pytest.mark.usefixtures("_settings")
async def test_the_desk_booking_is_not_held_up_by_a_new_notice(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Staff booking for a student at the desk skip the agreement check (as for the terms)."""
    student = await make_student(db_session)
    await _publish(db_session)
    venue = await make_venue(db_session, await make_sport(db_session))
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))
    start = datetime(2026, 12, 22, 10, tzinfo=IST)

    resp = await admin.post(
        "/api/v1/admin/bookings/manual",
        json={
            "user_id": str(student.id),
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )

    assert resp.status_code == 201, resp.text


# --- Races and backstops -------------------------------------------------------------------------


@pytest.mark.usefixtures("_settings")
async def test_a_notice_published_mid_request_leaves_the_student_still_owing(
    db_session: AsyncSession, client_as: ClientAs, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The version is checked before the row lock. If a new notice lands in between, the student
    is stamped with the version they were shown, which is no longer current: they are asked again,
    never marked as agreeing to text they did not see."""
    student = await make_student(db_session, privacy_accepted_at=None, privacy_version=None)
    await _publish(db_session)

    async def shown_before_the_publication(_session: AsyncSession) -> str:
        return BUILT_IN_PRIVACY_VERSION

    monkeypatch.setattr(onboarding, "load_current_privacy_version", shown_before_the_publication)
    resp = await client_as(student).post(ACCEPT, json=_body(BUILT_IN_PRIVACY_VERSION))
    monkeypatch.undo()

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.privacy_version == BUILT_IN_PRIVACY_VERSION
    assert await _must_accept(client_as(student)) is True


async def test_the_database_refuses_half_an_agreement(db_session: AsyncSession) -> None:
    student = await make_student(db_session)
    student.privacy_accepted_at = None  # version kept

    with pytest.raises(IntegrityError) as half:
        await db_session.flush()

    assert "privacy_accepted_together" in str(half.value)


@pytest.mark.usefixtures("_settings")
async def test_an_emptied_versions_table_asks_everyone_again_rather_than_letting_them_through(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """After a restore without ``privacy_versions`` the current version is ``built-in`` again, so
    an agreement to a published version no longer counts: safe, never silently current."""
    await _publish(db_session)
    student = await make_student(db_session, privacy_version=NEW)
    client = client_as(student)
    assert await _must_accept(client) is False

    await db_session.execute(delete(PrivacyVersion))
    await db_session.flush()

    assert await _must_accept(client) is True


@pytest.mark.slow
async def test_two_simultaneous_agreements_record_one_audit_row(
    committed_db: CommittedDb,
) -> None:
    """A double tap after a new notice: the row lock makes the second call see nothing is owed."""
    async with committed_db.session() as session:
        await make_settings(session)
        student = await make_student(session)
        session.add(PrivacyVersion(version=NEW, body=TEXT))
        await session.commit()
        student_id = student.id

    async def agree() -> User:
        async with committed_db.session() as session:
            user = await session.get(User, student_id)
            assert user is not None
            return await accept_terms(session, user, version=TERMS_VERSION, privacy_version=NEW)

    results = await run_concurrently(agree(), agree())

    assert all(isinstance(r, User) for r in results), results
    async with committed_db.session() as session:
        user = await session.get(User, student_id)
        assert user is not None
        assert user.privacy_version == NEW
        assert await _audit_count(session, user) == 1
