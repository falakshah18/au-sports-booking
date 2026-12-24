"""A renewal done at the desk needs an agreement to the rules on file (ADR-014; #42, #150).

Approving an ``EXPIRED`` student directly, or "Extend access" (``PATCH /admin/users/{id}/
verification`` with a date), is a renewal. Product owner, 19 Dec 2026: any agreement on file is
enough, in any version and from any time (also one made before the access ended), so the desk is
never held up by the rules. Only a student with no agreement at all (photos sent before the rules
gate existed: migration 0025 cleared every acceptance) is refused (``400 INVALID_ONBOARDING``)
until they agree in the app (``POST /me/terms``). The acceptance on file is kept, and booking still
needs the current version (``403 TERMS_NOT_ACCEPTED`` until they agree to it). Changing the date
of a student who is still approved is not a renewal and asks nothing.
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
VERSION = "2026-12-21"  # the built-in version (app/services/terms.py), written by hand
EXPIRED_ON = date(2026, 12, 10)  # the last day they could book


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _expired(db: AsyncSession, **fields: Any) -> User:
    """An expired student who accepted the terms when they first applied (months ago)."""
    values: dict[str, Any] = {
        "terms_accepted_at": now_utc() - timedelta(days=200),
        "terms_version": VERSION,
        "approved_at": now_utc() - timedelta(days=190),
        # The photos from that application: a desk renewal sends none.
        "id_card_uploaded_at": now_utc() - timedelta(days=199),
    }
    values.update(fields)
    return await make_student(db, status=S.EXPIRED, verified_until=EXPIRED_ON, **values)


def _extend(student: User) -> tuple[str, dict[str, Any]]:
    return (
        f"/api/v1/admin/users/{student.id}/verification",
        {"verified_until": "2027-03-31"},
    )


def _approve(student: User) -> tuple[str, dict[str, Any]]:
    return f"/api/v1/admin/users/{student.id}/status", {"status": "APPROVED"}


async def _renew(client: httpx.AsyncClient, renewal: Any, student: User) -> httpx.Response:
    url, body = renewal(student)
    return await client.patch(url, json=body)


RENEWALS = [pytest.param(_extend, id="extend-access"), pytest.param(_approve, id="approve")]


async def _book(client: httpx.AsyncClient, venue_id: int) -> httpx.Response:
    start = datetime(2026, 12, 14, 9, tzinfo=IST)
    return await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": venue_id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )


async def _terms(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()["terms"]
    return body


async def _accept(client: httpx.AsyncClient, version: object = VERSION) -> httpx.Response:
    return await client.post(
        "/api/v1/me/terms",
        json={"terms_accepted": True, "terms_version": version, "privacy_version": "built-in"},
    )


async def _terms_audits(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(student.id), AuditLog.action_type == "TERMS_ACCEPTED"
    )
    return list((await db.scalars(stmt)).all())


# --- any agreement on file is enough for a renewal at the desk --------------------------


@pytest.mark.parametrize("renewal", RENEWALS)
async def test_a_desk_renewal_is_refused_while_no_agreement_is_on_file(
    db_session: AsyncSession, client_as: ClientAs, renewal: Any
) -> None:
    # Everyone must have an agreement on file (the app asks everyone the first time).
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session, terms_accepted_at=None, terms_version=None)
    url, body = renewal(student)

    resp = await staff.patch(url, json=body)

    assert (resp.status_code, resp.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert resp.json()["message"] == (
        "This student hasn't agreed to the terms and conditions yet. The app asks them to agree "
        "when they next open it; you can approve them after that."
    )
    await db_session.refresh(student)
    assert student.verification_status == S.EXPIRED
    assert student.verified_until == EXPIRED_ON
    assert student.terms_accepted_at is None


@pytest.mark.parametrize("renewal", RENEWALS)
async def test_an_agreement_from_the_old_period_is_enough_for_a_desk_renewal(
    db_session: AsyncSession, client_as: ClientAs, renewal: Any
) -> None:
    """Product owner, 19 Dec 2026: "Extend access" needs no new agreement after the access
    ended. The student agreed to the current rules when they first applied, so they book at once."""
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session)
    agreed_at = student.terms_accepted_at
    me_client = client_as(student)

    renewed = await _renew(staff, renewal, student)

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"
    await db_session.refresh(student)
    # The desk never writes an agreement: the one on file is kept as it was.
    assert (student.terms_accepted_at, student.terms_version) == (agreed_at, VERSION)
    assert await _terms_audits(db_session, student) == []
    assert (await _terms(me_client))["must_accept"] is False
    assert (await _book(me_client, venue.id)).status_code == 201


@pytest.mark.parametrize("renewal", RENEWALS)
async def test_an_agreement_to_older_rules_renews_and_booking_asks_for_the_current_ones(
    db_session: AsyncSession, client_as: ClientAs, renewal: Any
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session, terms_version="2026-01-01")
    me_client = client_as(student)

    renewed = await _renew(staff, renewal, student)

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"
    # Booking is the gate for the current version: refused until they agree to it.
    assert (await _terms(me_client))["must_accept"] is True
    refused = await _book(me_client, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await _accept(me_client)).status_code == 200
    assert (await _book(me_client, venue.id)).status_code == 201


@pytest.mark.parametrize("renewal", RENEWALS)
async def test_after_accepting_the_desk_renewal_goes_ahead_and_keeps_the_acceptance(
    db_session: AsyncSession, client_as: ClientAs, renewal: Any
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session)
    me_client = client_as(student)
    # EXPIRED: asked now, before the renewal (an expired student renewing is "every renewal").
    assert (await _terms(me_client))["must_accept"] is True
    accepted = await _accept(me_client)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["verification_status"] == "EXPIRED"
    assert accepted.json()["terms"]["must_accept"] is False
    url, body = renewal(student)

    renewed = await staff.patch(url, json=body)

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"
    me = (await me_client.get("/api/v1/me")).json()
    assert me["verification_status"] == "APPROVED"
    assert me["terms"]["must_accept"] is False
    assert me["terms"]["accepted_version"] == VERSION
    await db_session.refresh(student)
    assert student.terms_version == VERSION and student.terms_accepted_at is not None
    booked = await _book(me_client, venue.id)
    assert booked.status_code == 201, booked.text
    (audit,) = await _terms_audits(db_session, student)
    assert audit.actor_id == student.id


async def test_the_renewal_audit_row_does_not_touch_the_terms(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session)
    assert (await _accept(client_as(student))).status_code == 200

    resp = await _renew(staff, _extend, student)

    assert resp.status_code == 200, resp.text
    (renewal,) = (
        await db_session.scalars(
            select(AuditLog).where(
                AuditLog.target_id == str(student.id),
                AuditLog.action_type == "VERIFICATION_UPDATED",
            )
        )
    ).all()
    assert "terms_version" not in renewal.details["before"]
    assert "terms_version" not in renewal.details["after"]


async def test_every_later_desk_renewal_takes_the_same_agreement_on_file(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The agreement on file covers the next renewal at the desk too (a year later)."""
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    # Agreed after the access ended 10 Dec, extended to 31 Mar 2027 ...
    student = await _expired(
        db_session, terms_accepted_at=datetime(2026, 12, 12, 9, tzinfo=IST), terms_version=VERSION
    )
    assert (await _renew(staff, _extend, student)).status_code == 200
    # ... and expired again: the app would ask them before new photos, the desk does not wait.
    await db_session.refresh(student)
    student.verified_until = date(2026, 12, 13)
    await db_session.flush()
    assert (await _terms(client_as(student)))["must_accept"] is True
    again = await _renew(staff, _extend, student)
    assert again.status_code == 200, again.text
    assert again.json()["verification_status"] == "APPROVED"


async def test_bulk_approve_leaves_an_expired_student_to_a_desk_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Bulk approval only takes waiting students (``PENDING``): an expired one is skipped."""
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await _expired(db_session)

    resp = await staff.post(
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

    assert resp.status_code == 200, resp.text
    assert resp.json()["approved"] == []
    assert resp.json()["skipped"] == [{"id": str(student.id), "reason": "NOT_PENDING"}]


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


async def test_a_lapsed_approval_not_yet_swept_counts_as_a_renewal(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Stored APPROVED but past ``verified_until`` (the nightly sweep has not run): a renewal,
    so it needs an agreement on file like any other (and none was ever given here)."""
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await make_student(
        db_session,
        status=S.APPROVED,
        verified_until=EXPIRED_ON,
        approved_at=now_utc() - timedelta(days=190),
        terms_accepted_at=None,
        terms_version=None,
    )
    url, body = _extend(student)

    refused = await staff.patch(url, json=body)
    assert (refused.status_code, refused.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert (await _accept(client_as(student))).status_code == 200
    renewed = await staff.patch(url, json=body)

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"


async def test_a_waiting_student_with_the_current_version_is_approved_as_usual(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = await make_student(db_session, status=S.PENDING)

    resp = await _renew(staff, _approve, student)

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.terms_version == VERSION


# --- POST /me/terms -----------------------------------------------


async def test_accepting_an_older_version_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await _expired(db_session)

    resp = await _accept(client_as(student), "2026-01-01")

    assert (resp.status_code, resp.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert "have changed" in resp.json()["message"]
    assert await _terms_audits(db_session, student) == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"terms_accepted": True},
        {"terms_version": VERSION},
        {"terms_accepted": False, "terms_version": VERSION},
        {"terms_accepted": "true", "terms_version": VERSION},
        {"terms_accepted": 1, "terms_version": VERSION},
        {"terms_accepted": True, "terms_version": "", "privacy_version": "built-in"},
        {"terms_accepted": True, "terms_version": "x" * 21},
        {"terms_accepted": True, "terms_version": 20261217, "privacy_version": "built-in"},
        {"terms_accepted": True, "terms_version": VERSION, "extra": 1},
    ],
)
async def test_a_bad_acceptance_body_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    student = await _expired(db_session)

    resp = await client_as(student).post("/api/v1/me/terms", json=body)

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    assert await _terms_audits(db_session, student) == []


async def test_only_the_signed_in_user_with_a_csrf_token_can_accept(
    db_session: AsyncSession,
    client_as: ClientAs,
    client: httpx.AsyncClient,
    test_config: AppConfig,
) -> None:
    staff = await make_staff(db_session, role=Role.ADMIN)
    student = await _expired(db_session, terms_accepted_at=None, terms_version=None)
    body = {"terms_accepted": True, "terms_version": VERSION, "privacy_version": "built-in"}
    no_csrf = client_as(student)
    del no_csrf.headers["X-CSRF-Token"]

    as_staff = await client_as(staff).post("/api/v1/me/terms", json=body)
    signed_out = await client.post(
        "/api/v1/me/terms", json=body, headers={"Origin": test_config.CORS_ORIGINS[0]}
    )
    without_token = await no_csrf.post("/api/v1/me/terms", json=body)

    # Staff accept for themselves (ADR-017): it never touches the student's row.
    assert as_staff.status_code == 200, as_staff.text
    assert as_staff.json()["id"] == str(staff.id)
    assert (signed_out.status_code, signed_out.json()["error_code"]) == (401, "UNAUTHENTICATED")
    assert (without_token.status_code, without_token.json()["error_code"]) == (403, "CSRF_FAILED")
    await db_session.refresh(student)
    assert student.terms_version is None
    assert await _terms_audits(db_session, student) == []


async def test_accepting_twice_records_one_acceptance_and_stays_accepted(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """The second call finds nothing owed: no new audit row, and the time stays the first one."""
    student = await _expired(db_session)
    client = client_as(student)

    first = await _accept(client)
    await db_session.refresh(student)
    first_at = student.terms_accepted_at
    frozen_time("2026-12-14T07:05:00+05:30")
    second = await _accept(client)

    assert (first.status_code, second.status_code) == (200, 200)
    await db_session.refresh(student)
    assert student.terms_accepted_at == first_at
    assert second.json()["terms"]["must_accept"] is False
    assert len(await _terms_audits(db_session, student)) == 1
