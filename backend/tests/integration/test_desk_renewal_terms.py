"""A renewal done at the desk asks for the terms again (decision R6, 14 Dec 2026; #42, #150).

Approving an ``EXPIRED`` student directly, or "Extend access" (``PATCH /admin/users/{id}/
verification`` with a date), is an approval like any other: it clears the terms acceptance on file
(``users.terms_accepted_at`` and ``users.terms_version``), so the student owes a fresh one:
``GET /me`` ``terms.must_accept`` is ``true`` and ``POST /bookings`` refuses with ``403
TERMS_NOT_ACCEPTED`` until they accept the current terms (``POST /me/terms``). Changing the date of
a student who is still approved is not a renewal and asks nothing.
"""

from datetime import date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST, now_utc
from app.models import AuditLog
from app.models.enums import Role, VerificationStatus
from app.models.user import User
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T07:00:00+05:30"
TERMS_FIRST = "Please accept the current terms and conditions before you book."
VERSION = "2026-12-17"  # the built-in version (app/services/terms.py), written by hand


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _expired(db: AsyncSession, **fields: Any) -> User:
    values: dict[str, Any] = {"terms_accepted_at": now_utc() - timedelta(days=200)}
    if fields.get("terms_accepted_at", values["terms_accepted_at"]) is not None:
        values["terms_version"] = VERSION
    values.update(fields)
    return await make_student(db, status=S.EXPIRED, verified_until=date(2026, 12, 10), **values)


def _extend(student: User) -> tuple[str, dict[str, Any]]:
    return (
        f"/api/v1/admin/users/{student.id}/verification",
        {"verified_until": "2027-03-31"},
    )


def _approve(student: User) -> tuple[str, dict[str, Any]]:
    return f"/api/v1/admin/users/{student.id}/status", {"status": "APPROVED"}


RENEWALS = [pytest.param(_extend, id="extend-access"), pytest.param(_approve, id="approve")]


async def _book(client: httpx.AsyncClient, venue_id: int) -> httpx.Response:
    start = datetime(2026, 12, 14, 9, tzinfo=IST)
    return await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": venue_id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
        },
    )


async def _terms(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()["terms"]
    return body


async def _accept(client: httpx.AsyncClient, version: object = VERSION) -> httpx.Response:
    return await client.post(
        "/api/v1/me/terms", json={"terms_accepted": True, "terms_version": version}
    )


async def _terms_audits(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(student.id), AuditLog.action_type == "TERMS_ACCEPTED"
    )
    return list((await db.scalars(stmt)).all())


# --- a desk renewal never waits for the terms -----------------------------------------------


@pytest.mark.parametrize("renewal", RENEWALS)
@pytest.mark.parametrize(
    "terms",
    [
        pytest.param({"terms_accepted_at": None, "terms_version": None}, id="never-accepted"),
        pytest.param({"terms_version": "2026-01-01"}, id="older-version"),
        pytest.param({}, id="current-version"),
    ],
)
async def test_a_desk_renewal_goes_ahead_whatever_acceptance_is_on_file_and_clears_it(
    db_session: AsyncSession, client_as: ClientAs, renewal: Any, terms: dict[str, Any]
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session, **terms)
    url, body = renewal(student)

    resp = await staff.patch(url, json=body)

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "APPROVED"
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)
    me_client = client_as(student)
    assert (await _terms(me_client))["must_accept"] is True
    refused = await _book(me_client, venue.id)
    assert (refused.status_code, refused.json()["message"]) == (403, TERMS_FIRST)
    assert (await _accept(me_client)).status_code == 200
    assert (await _book(me_client, venue.id)).status_code == 201


async def test_bulk_approve_leaves_an_expired_student_to_a_desk_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Bulk approve is for the waiting queue (#41): an ``EXPIRED`` student is ``NOT_PENDING``."""
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session, terms_version="2026-01-01")

    bulk = await staff.post(
        "/api/v1/admin/users/bulk-approve",
        json={
            "students": [
                {
                    "user_id": str(student.id),
                    "expected_id_card_uploaded_at": student.id_card_uploaded_at.isoformat(),  # type: ignore[union-attr]
                }
            ]
        },
    )
    desk = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )

    assert bulk.json()["skipped"] == [{"id": str(student.id), "reason": "NOT_PENDING"}]
    assert desk.status_code == 200, desk.text


# --- R6: accept again before booking -----------------------------------------------


@pytest.mark.parametrize("renewal", RENEWALS)
async def test_after_a_desk_renewal_the_student_must_accept_again_before_booking(
    db_session: AsyncSession, client_as: ClientAs, renewal: Any
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session)
    me_client = client_as(student)
    # EXPIRED: not asked yet, the renewal approval is what asks.
    assert (await _terms(me_client))["must_accept"] is False
    url, body = renewal(student)

    renewed = await staff.patch(url, json=body)

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"
    me = (await me_client.get("/api/v1/me")).json()
    assert me["verification_status"] == "APPROVED"
    assert me["terms"]["must_accept"] is True
    refused = await _book(me_client, venue.id)
    assert refused.status_code == 403, refused.text
    assert refused.json()["error_code"] == "TERMS_NOT_ACCEPTED"
    assert refused.json()["message"] == TERMS_FIRST

    accepted = await _accept(me_client)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["terms"]["must_accept"] is False
    assert accepted.json()["terms"]["accepted_version"] == VERSION
    (audit,) = await _terms_audits(db_session, student)
    assert audit.actor_id == student.id
    assert audit.details["after"] == {"terms_version": VERSION}
    booked = await _book(me_client, venue.id)
    assert booked.status_code == 201, booked.text


async def test_changing_the_date_of_an_approved_student_is_not_a_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.APPROVED, verified_until=date(2027, 6, 30))

    for until in ("2027-03-31", "2027-12-31"):
        resp = await staff.patch(
            f"/api/v1/admin/users/{student.id}/verification", json={"verified_until": until}
        )
        assert resp.status_code == 200, resp.text

    me_client = client_as(student)
    assert (await _terms(me_client))["must_accept"] is False
    assert (await _book(me_client, venue.id)).status_code == 201


async def test_a_normal_approval_asks_too(db_session: AsyncSession, client_as: ClientAs) -> None:
    """Every approval, the first included, leaves the student to accept before booking."""
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.PENDING)

    approved = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )

    assert approved.status_code == 200, approved.text
    me_client = client_as(student)
    assert (await _terms(me_client))["must_accept"] is True
    refused = await _book(me_client, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await _accept(me_client)).status_code == 200
    assert (await _book(me_client, venue.id)).status_code == 201


async def test_a_lapsed_approval_not_yet_swept_counts_as_a_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.APPROVED, verified_until=date(2026, 12, 10))

    resp = await staff.patch(
        f"/api/v1/admin/users/{student.id}/verification", json={"verified_until": "2027-01-31"}
    )

    assert resp.status_code == 200, resp.text
    assert (await _terms(client_as(student)))["must_accept"] is True
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)


async def test_the_renewal_audit_row_records_the_used_up_acceptance(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session))
    student = await _expired(db_session)

    resp = await staff.patch(
        f"/api/v1/admin/users/{student.id}/verification", json={"verified_until": "2027-01-31"}
    )

    assert resp.status_code == 200, resp.text
    (audit,) = (
        await db_session.scalars(
            select(AuditLog).where(
                AuditLog.target_id == str(student.id),
                AuditLog.action_type == "VERIFICATION_UPDATED",
            )
        )
    ).all()
    assert audit.details["before"]["terms_version"] == VERSION
    assert audit.details["after"]["terms_version"] is None


# --- POST /me/terms -----------------------------------------------


async def test_accepting_an_older_version_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session, status=S.APPROVED, terms_accepted_at=None, terms_version=None
    )
    client = client_as(student)

    resp = await _accept(client, "2026-01-01")

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    assert resp.json()["message"] == (
        "The terms and conditions have changed. Please read them again and tick the box."
    )
    assert (await _terms(client))["must_accept"] is True
    assert await _terms_audits(db_session, student) == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"terms_accepted": False, "terms_version": VERSION},
        {"terms_accepted": "true", "terms_version": VERSION},
        {"terms_accepted": 1, "terms_version": VERSION},
        {"terms_accepted": True},
        {"terms_accepted": True, "terms_version": ""},
        {"terms_accepted": True, "terms_version": "x" * 21},
        {"terms_accepted": True, "terms_version": 20261214},
        {"terms_accepted": True, "terms_version": VERSION, "extra": 1},
    ],
    ids=repr,
)
async def test_a_bad_acceptance_body_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    student = await make_student(
        db_session, status=S.APPROVED, terms_accepted_at=None, terms_version=None
    )

    resp = await client_as(student).post("/api/v1/me/terms", json=body)

    assert resp.status_code == 422, resp.text
    await db_session.refresh(student)
    assert student.terms_version is None


async def test_only_signed_in_students_with_a_csrf_token_can_accept(
    db_session: AsyncSession,
    client_as: ClientAs,
    client: httpx.AsyncClient,
    test_config: AppConfig,
) -> None:
    staff = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(
        db_session, status=S.APPROVED, terms_accepted_at=None, terms_version=None
    )
    body = {"terms_accepted": True, "terms_version": VERSION}
    no_csrf = client_as(student)
    del no_csrf.headers["X-CSRF-Token"]

    as_staff = await client_as(staff).post("/api/v1/me/terms", json=body)
    signed_out = await client.post(
        "/api/v1/me/terms", json=body, headers={"Origin": test_config.CORS_ORIGINS[0]}
    )
    without_token = await no_csrf.post("/api/v1/me/terms", json=body)

    assert (as_staff.status_code, as_staff.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert (signed_out.status_code, signed_out.json()["error_code"]) == (401, "UNAUTHENTICATED")
    assert (without_token.status_code, without_token.json()["error_code"]) == (403, "CSRF_FAILED")
    await db_session.refresh(student)
    assert student.terms_version is None


async def test_accepting_twice_records_two_acceptances_and_stays_accepted(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    student = await make_student(
        db_session, status=S.APPROVED, terms_accepted_at=None, terms_version=None
    )
    client = client_as(student)

    first = await _accept(client)
    frozen_time("2026-12-14T07:05:00+05:30")
    second = await _accept(client)

    assert (first.status_code, second.status_code) == (200, 200)
    await db_session.refresh(student)
    assert student.terms_accepted_at == now_utc()
    assert len(await _terms_audits(db_session, student)) == 2


async def test_an_expired_student_cannot_accept_before_the_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Nobody is asked before they are approved: the renewal approval is what asks."""
    student = await _expired(db_session)
    client = client_as(student)

    resp = await _accept(client)

    assert (resp.status_code, resp.json()["error_code"]) == (409, "INVALID_STATUS_TRANSITION")
    assert (await _terms(client))["must_accept"] is False
    assert await _terms_audits(db_session, student) == []
