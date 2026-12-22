"""GET /api/v1/me against PostgreSQL: per-role bodies, live permissions and settings, 401 (#26).

Expected permissions are written by hand from the permissions.md §4 matrix (fixed per role since
migration 0025: an Admin has everything but ``manage_setup``), never imported from app code.
There is no programme or admission year (no longer collected) and no no-show setting. The terms
(``terms.must_accept``) are asked of a student who has not accepted the current version, and again
before every upload of a rejected or expired student (ADR-014, 18 Dec 2026).
"""

from datetime import UTC, datetime, time, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST, today_ist
from app.models.enums import RejectionCode, Role, VerificationStatus
from app.storage.id_cards import new_relative_path
from tests.conftest import TEST_BASE_URL, ClientAs, MakeUser

pytestmark = pytest.mark.db

ME_PATH = "/api/v1/me"
# The current terms version (app/services/terms.py), written by hand like the other expectations.
TERMS_VERSION = "2026-12-21"

DEFAULT_SETTINGS = {
    "opening_time": "08:00",
    "closing_time": "21:00",
    "slot_duration_mins": 60,
    "block_granularity_mins": 15,
    "max_block_series_days": 183,
    "quota_scope": "per_sport",
    "max_courts_per_day": None,
    "enable_self_cancellation": True,
    "self_cancel_cutoff_mins": 30,
    "advance_booking_days": 0,
    "default_daily_quota": 1,
    "walk_in_cutoff_mins": 15,
    "verification_validity_months": 6,
}

# permissions.md §4; sorted, as sent.
STAFF_PERMISSIONS = {
    Role.SUPER_ADMIN: [
        "block_courts",
        "delete_id_photos",
        "manage_bookings",
        "manage_setup",
        "manage_staff",
        "review_ids",
        "view_audit_log",
        "view_bookings",
        "view_dashboard",
        "view_history",
    ],
    Role.ADMIN: [
        "block_courts",
        "delete_id_photos",
        "manage_bookings",
        "manage_staff",
        "review_ids",
        "view_audit_log",
        "view_bookings",
        "view_dashboard",
        "view_history",
    ],
}

CONSENTED_AT = datetime(2026, 8, 1, 4, 30, tzinfo=UTC)
VERIFIED_UNTIL = today_ist() + timedelta(days=90)
# Accepted at 01:00 IST today: after the access of a student who expired yesterday ended.
ACCEPTED_AFTER_EXPIRY = datetime.combine(today_ist(), time(1, 0), tzinfo=IST)


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    """The ``system_settings`` row with its documented defaults."""
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


def _onboarded() -> dict[str, Any]:
    """Columns of a student who finished onboarding (consent and both photos)."""
    return {
        "id_card_consent_at": CONSENTED_AT,
        "id_card_uploaded_at": CONSENTED_AT,
        "id_card_front_path": new_relative_path(),
        "id_card_back_path": new_relative_path(),
    }


async def _get_me(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get(ME_PATH)
    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    body: dict[str, Any] = resp.json()
    return body


async def test_new_student_is_pending_and_not_onboarded(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    user = await make_user(full_name="Aarav Patel", terms_accepted_at=None)

    body = await _get_me(client_as(user))

    assert body == {
        "id": str(user.id),
        "email": user.email,
        "full_name": "Aarav Patel",
        "role": "student",
        "verification_status": "PENDING",
        "verified_until": None,
        "onboarding_complete": False,
        "expired_on": None,
        "cancelled_after_expiry_count": 0,
        "id_card_uploaded_at": None,
        "rejection": None,
        # The rules come first: before the photos (ADR-014, 18 Dec 2026).
        "terms": {
            "current_version": TERMS_VERSION,
            "accepted_version": None,
            "accepted_at": None,
            "privacy_current_version": "built-in",
            "privacy_accepted_version": None,
            "privacy_accepted_at": None,
            "must_accept": True,
        },
        "can_book": False,
        "permissions": [],
        "settings": DEFAULT_SETTINGS,
    }


async def test_pending_student_who_finished_onboarding(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    user = await make_user(**_onboarded())

    body = await _get_me(client_as(user))

    assert body["verification_status"] == "PENDING"
    assert body["verified_until"] is None
    assert body["onboarding_complete"] is True
    assert body["terms"]["must_accept"] is False  # accepted before sending the photos
    assert body["permissions"] == []


async def test_approved_student(make_user: MakeUser, client_as: ClientAs) -> None:
    user = await make_user(
        verification_status=VerificationStatus.APPROVED,
        verified_until=VERIFIED_UNTIL,
        full_name="Aarav Patel",
        terms_accepted_at=CONSENTED_AT - timedelta(minutes=5),  # before the photos
        **_onboarded(),
    )

    body = await _get_me(client_as(user))

    assert body == {
        "id": str(user.id),
        "email": user.email,
        "full_name": "Aarav Patel",
        "role": "student",
        "verification_status": "APPROVED",
        "verified_until": VERIFIED_UNTIL.isoformat(),
        "onboarding_complete": True,
        "expired_on": None,
        "cancelled_after_expiry_count": 0,
        # 04:30 UTC is 10:00 in IST.
        "id_card_uploaded_at": "2026-08-01T10:00:00+05:30",
        "rejection": None,
        # Approved: the acceptance they gave before the photos stays; nothing is asked after.
        "terms": {
            "current_version": TERMS_VERSION,
            "accepted_version": TERMS_VERSION,
            "accepted_at": "2026-08-01T09:55:00+05:30",
            "privacy_current_version": "built-in",
            "privacy_accepted_version": "built-in",
            "privacy_accepted_at": "2026-08-01T09:55:00+05:30",
            "must_accept": False,
        },
        "can_book": True,
        "permissions": [],
        "settings": DEFAULT_SETTINGS,
    }


async def test_an_approved_student_who_accepted_the_current_terms_is_not_asked(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    user = await make_user(
        verification_status=VerificationStatus.APPROVED,
        verified_until=VERIFIED_UNTIL,
        terms_accepted_at=CONSENTED_AT,
        **_onboarded(),
    )

    terms = (await _get_me(client_as(user)))["terms"]

    assert terms == {
        "current_version": TERMS_VERSION,
        "accepted_version": TERMS_VERSION,
        "accepted_at": "2026-08-01T10:00:00+05:30",
        "privacy_current_version": "built-in",
        "privacy_accepted_version": "built-in",
        "privacy_accepted_at": "2026-08-01T10:00:00+05:30",
        "must_accept": False,
    }


async def test_an_approved_student_with_an_older_version_is_asked_again(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    user = await make_user(
        verification_status=VerificationStatus.APPROVED,
        verified_until=VERIFIED_UNTIL,
        terms_accepted_at=CONSENTED_AT,
        terms_version="2026-01-01",
        **_onboarded(),
    )

    terms = (await _get_me(client_as(user)))["terms"]

    assert terms["accepted_version"] == "2026-01-01"
    assert terms["must_accept"] is True


@pytest.mark.parametrize(
    ("status", "accepted_at", "expected"),
    [
        # Never accepted: asked, whatever the status.
        (VerificationStatus.PENDING, None, True),
        (VerificationStatus.REVOKED, None, True),
        (VerificationStatus.EXPIRED, None, True),
        # Accepted before the last upload: a waiting student is left in the queue, a rejected or
        # expired one accepts again before sending new photos.
        (VerificationStatus.PENDING, CONSENTED_AT - timedelta(minutes=5), False),
        (VerificationStatus.REVOKED, CONSENTED_AT - timedelta(minutes=5), True),
        (VerificationStatus.EXPIRED, CONSENTED_AT - timedelta(minutes=5), True),
        # Accepted after the rejection or the end of access: they can send photos.
        (VerificationStatus.REVOKED, CONSENTED_AT + timedelta(days=3), False),
        (VerificationStatus.EXPIRED, ACCEPTED_AFTER_EXPIRY, False),
    ],
)
async def test_the_terms_are_asked_again_before_every_upload_of_a_rejected_or_expired_student(
    make_user: MakeUser,
    client_as: ClientAs,
    status: VerificationStatus,
    accepted_at: datetime | None,
    expected: bool,
) -> None:
    extra: dict[str, Any] = {}
    if status is VerificationStatus.REVOKED:
        extra["rejected_at"] = CONSENTED_AT + timedelta(days=1)
    if status is VerificationStatus.EXPIRED:
        extra["verified_until"] = today_ist() - timedelta(days=1)
        extra["approved_at"] = CONSENTED_AT + timedelta(days=1)
    user = await make_user(
        verification_status=status, terms_accepted_at=accepted_at, **_onboarded(), **extra
    )

    terms = (await _get_me(client_as(user)))["terms"]

    assert terms["must_accept"] is expected


async def test_id_card_paths_are_never_sent(make_user: MakeUser, client_as: ClientAs) -> None:
    columns = _onboarded()
    user = await make_user(**columns)

    resp = await client_as(user).get(ME_PATH)

    assert resp.status_code == 200
    for path in (columns["id_card_front_path"], columns["id_card_back_path"]):
        assert path.split("/")[1] not in resp.text


@pytest.mark.parametrize(
    "missing",
    [
        {"id_card_front_path": None, "id_card_back_path": None, "id_card_uploaded_at": None},
        {
            "id_card_consent_at": None,
            "id_card_front_path": None,
            "id_card_back_path": None,
            "id_card_uploaded_at": None,
        },
    ],
    ids=["no-photos", "no-consent"],
)
async def test_onboarding_is_incomplete_while_anything_is_missing(
    make_user: MakeUser, client_as: ClientAs, missing: dict[str, None]
) -> None:
    fields: dict[str, Any] = {**_onboarded(), **missing}
    user = await make_user(**fields)

    body = await _get_me(client_as(user))

    assert body["onboarding_complete"] is False


async def test_consent_and_both_photos_complete_onboarding_without_a_programme(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    user = await make_user(**_onboarded())
    assert user.program_id is None and user.admission_year is None

    body = await _get_me(client_as(user))

    assert body["onboarding_complete"] is True
    assert "program" not in body and "admission_year" not in body


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_get_their_permissions_and_never_onboard(
    make_user: MakeUser, client_as: ClientAs, role: Role
) -> None:
    user = await make_user(role=role, full_name="Sonia Mehta")

    body = await _get_me(client_as(user))

    assert body == {
        "id": str(user.id),
        "email": user.email,
        "full_name": "Sonia Mehta",
        "role": role.value,
        "verification_status": "APPROVED",
        "verified_until": None,
        "onboarding_complete": True,
        "expired_on": None,
        "cancelled_after_expiry_count": 0,
        "id_card_uploaded_at": None,
        "rejection": None,
        # Staff book for themselves after accepting the rules (ADR-017, 19 Dec 2026).
        "terms": {
            "current_version": TERMS_VERSION,
            "accepted_version": None,
            "accepted_at": None,
            "privacy_current_version": "built-in",
            "privacy_accepted_version": None,
            "privacy_accepted_at": None,
            "must_accept": True,
        },
        "can_book": True,
        "permissions": STAFF_PERMISSIONS[role],
        "settings": DEFAULT_SETTINGS,
    }


async def test_a_promoted_student_never_shows_student_fields(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    # Adding staff by an email that is already a student changes that row's role (database.md),
    # so the student columns stay. Staff still never expire or onboard; they accept the rules
    # only to book for themselves (ADR-017).
    columns = _onboarded()
    user = await make_user(role=Role.ADMIN, admission_year=2024, **columns)

    resp = await client_as(user).get(ME_PATH)

    assert resp.status_code == 200
    body = resp.json()
    assert body["role"] == "admin"
    assert "2024" not in resp.text
    assert body["terms"]["must_accept"] is True  # owes the rules only to book
    assert body["verified_until"] is None
    assert body["onboarding_complete"] is True
    # Student fields are null for staff, even on a row that was a student.
    assert body["id_card_uploaded_at"] is None
    assert body["rejection"] is None
    assert body["permissions"] == STAFF_PERMISSIONS[Role.ADMIN]
    for path in (columns["id_card_front_path"], columns["id_card_back_path"]):
        assert path.split("/")[1] not in resp.text


async def test_no_setting_changes_an_admins_permissions(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs
) -> None:
    # id_approver_roles was dropped in migration 0025: Admins always review IDs.
    admin = client_as(await make_user(role=Role.ADMIN))
    assert (await _get_me(admin))["permissions"] == STAFF_PERMISSIONS[Role.ADMIN]
    columns = await db_session.scalars(
        text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name = 'system_settings'"
        )
    )
    assert "id_approver_roles" not in set(columns)


async def test_a_settings_change_shows_on_the_next_call(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs
) -> None:
    client = client_as(await make_user())
    assert (await _get_me(client))["settings"] == DEFAULT_SETTINGS

    await db_session.execute(
        text(
            "UPDATE system_settings SET opening_time = '07:30', closing_time = '21:15', "
            "slot_duration_mins = 45, block_granularity_mins = 30, max_block_series_days = 90, "
            "quota_scope = 'per_court', max_courts_per_day = 2, enable_self_cancellation = false, "
            "self_cancel_cutoff_mins = 0, advance_booking_days = 1, "
            "default_daily_quota = 3, walk_in_cutoff_mins = 20, "
            "verification_validity_months = 12 WHERE id = 1"
        )
    )

    assert (await _get_me(client))["settings"] == {
        "opening_time": "07:30",
        "closing_time": "21:15",
        "slot_duration_mins": 45,
        "block_granularity_mins": 30,
        "max_block_series_days": 90,
        "quota_scope": "per_court",
        "max_courts_per_day": 2,
        "enable_self_cancellation": False,
        "self_cancel_cutoff_mins": 0,
        "advance_booking_days": 1,
        "default_daily_quota": 3,
        "walk_in_cutoff_mins": 20,
        "verification_validity_months": 12,
    }


async def test_a_role_change_shows_on_the_next_call(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs
) -> None:
    # Removing a staff member sets them back to student / PENDING in one UPDATE (database.md).
    user = await make_user(role=Role.ADMIN)
    client = client_as(user)
    assert (await _get_me(client))["role"] == "admin"

    await db_session.execute(
        text("UPDATE users SET role = 'student', verification_status = 'PENDING' WHERE id = :id"),
        {"id": user.id},
    )

    body = await _get_me(client)
    assert (body["role"], body["verification_status"]) == ("student", "PENDING")
    assert body["permissions"] == []
    assert body["onboarding_complete"] is False


async def test_without_a_session_it_is_unauthenticated(test_app: FastAPI) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=test_app), base_url=TEST_BASE_URL
    ) as client:
        resp = await client.get(ME_PATH)

    assert resp.status_code == 401
    assert resp.json() == {
        "error_code": "UNAUTHENTICATED",
        "message": "Your session has ended. Please sign in again.",
    }
    assert resp.headers["cache-control"] == "no-store"


# --- Verification state (#37) -----------------------------------------------------------------


async def test_a_revoked_student_sees_the_rejection_and_nobody_else_does(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    approver = await make_user(role=Role.ADMIN, full_name="Sonia Mehta")
    student = await make_user(
        verification_status=VerificationStatus.REVOKED,
        rejection_code=RejectionCode.OTHER,
        rejection_message="<b>Please</b> send both sides.",
        rejected_at=datetime(2026, 12, 11, 9, 32, tzinfo=UTC),
        rejected_by=approver.id,
        **_onboarded(),
    )

    body = await _get_me(client_as(student))

    # 09:32 UTC is 15:02 in IST; the message is returned exactly as stored, as plain text.
    assert body["verification_status"] == "REVOKED"
    assert body["rejection"] == {
        "reason_code": "OTHER",
        "message": "<b>Please</b> send both sides.",
        "rejected_at": "2026-12-11T15:02:00+05:30",
        "allow_reupload": True,
    }
    assert "Sonia" not in str(body) and str(approver.id) not in str(body)
    assert (await _get_me(client_as(approver)))["rejection"] is None


async def test_a_revoked_student_without_a_stored_message_gets_the_default_for_the_reason(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    student = await make_user(
        verification_status=VerificationStatus.REVOKED,
        rejection_code=RejectionCode.PHOTO_UNCLEAR,
        rejected_at=CONSENTED_AT,
        **_onboarded(),
    )

    body = await _get_me(client_as(student))

    assert body["rejection"]["reason_code"] == "PHOTO_UNCLEAR"
    assert body["rejection"]["message"] == (
        "Your photo is blurry or too dark. Please retake it in good light."
    )


@pytest.mark.parametrize(
    "status",
    [VerificationStatus.PENDING, VerificationStatus.APPROVED, VerificationStatus.EXPIRED],
)
async def test_the_rejection_is_null_unless_the_student_is_revoked(
    make_user: MakeUser, client_as: ClientAs, status: VerificationStatus
) -> None:
    # An older rejection still on the row (a re-upload returns to PENDING) is not shown.
    student = await make_user(
        verification_status=status,
        rejection_code=RejectionCode.NAME_MISMATCH,
        rejection_message="Name does not match.",
        rejected_at=CONSENTED_AT,
        **_onboarded(),
    )

    body = await _get_me(client_as(student))

    assert body["verification_status"] == status.value
    assert body["rejection"] is None


async def test_an_approved_student_past_verified_until_reads_expired_before_the_sweep(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs
) -> None:
    yesterday = today_ist() - timedelta(days=1)
    student = await make_user(
        verification_status=VerificationStatus.APPROVED,
        verified_until=yesterday,
        **_onboarded(),
    )

    body = await _get_me(client_as(student))

    assert body["verification_status"] == "EXPIRED"
    assert body["verified_until"] == yesterday.isoformat()
    # The stored status is untouched: only the nightly job writes EXPIRED.
    stored = await db_session.scalar(
        text("SELECT verification_status FROM users WHERE id = :id"), {"id": student.id}
    )
    assert stored == "APPROVED"


async def test_verified_until_today_is_still_approved(
    make_user: MakeUser, client_as: ClientAs
) -> None:
    student = await make_user(
        verification_status=VerificationStatus.APPROVED,
        verified_until=today_ist(),
        **_onboarded(),
    )

    assert (await _get_me(client_as(student)))["verification_status"] == "APPROVED"


@pytest.mark.parametrize("months", [1, 60])
@pytest.mark.parametrize("role", [Role.STUDENT, Role.SUPER_ADMIN, Role.ADMIN])
async def test_every_role_reads_the_renewal_period(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, role: Role, months: int
) -> None:
    """Student copy ("renew every N months") follows Booking rules (#148, PR #185 decision 1)."""
    await db_session.execute(
        text("UPDATE system_settings SET verification_validity_months = :m WHERE id = 1"),
        {"m": months},
    )

    body = await _get_me(client_as(await make_user(role=role)))

    assert body["settings"]["verification_validity_months"] == months
