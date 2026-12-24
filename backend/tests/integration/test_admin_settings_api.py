"""``GET/PATCH /api/v1/admin/settings`` — Booking rules (#69) against PostgreSQL, frozen clock.

Written from issue #69, api-design.md "Booking Rules", business-rules.md Rules 1, 2 and 9,
logging.md / database.md ``audit_logs`` and ADR-012 (``verification_validity_months`` is never
``null``; no academic-year-end settings). Clock: Monday 2026-12-14, 2:20 PM IST; documented
defaults (08:00-21:00, 60-minute slots, walk-in cutoff 15).
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.settings_defaults import SETTINGS_DEFAULTS
from app.core.time import IST
from app.models import AuditLog, Booking, User, Venue
from app.models.enums import BookingStatus, Role
from app.repositories.system_settings import get_system_settings
from tests.conftest import ClientAs, FreezeTime, FrozenClock
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

SETTINGS = "/api/v1/admin/settings"
ME = "/api/v1/me"
SLOTS = "/api/v1/slots"
ID_CHECKS = "/api/v1/admin/users"
AUDIT_LOGS = "/api/v1/admin/audit-logs"
NOW = "2026-12-14T14:20:00+05:30"
SUPER_ADMIN_NAME = "Sonia Mehta"
# Retired in migration 0025 (sports office, 14 Dec 2026): no no-show wait, Admins always review IDs.
RETIRED_SETTINGS = ("no_show_after_mins", "id_approver_roles")

# frontend/src/lib/api/types.ts `Settings` (#149): every key, nothing more.
FRONTEND_SETTINGS_KEYS = {
    "opening_time",
    "closing_time",
    "slot_duration_mins",
    "block_granularity_mins",
    "max_block_series_days",
    "quota_scope",
    "default_daily_quota",
    "max_courts_per_day",
    "walk_in_cutoff_mins",
    "enable_self_cancellation",
    "self_cancel_cutoff_mins",
    "advance_booking_days",
    "verification_validity_months",
    "expiry_reminder_days",
    "updated_at",
    "updated_by_name",
}

# The documented defaults as the API shows them (database.md, business-rules.md).
DEFAULTS_JSON: dict[str, Any] = {
    "opening_time": "08:00",
    "closing_time": "21:00",
    "slot_duration_mins": 60,
    "block_granularity_mins": 15,
    "max_block_series_days": 183,
    "quota_scope": "per_sport",
    "default_daily_quota": 1,
    "max_courts_per_day": None,
    "walk_in_cutoff_mins": 15,
    "enable_self_cancellation": True,
    "self_cancel_cutoff_mins": 30,
    "advance_booking_days": 0,
    "verification_validity_months": 6,
    "expiry_reminder_days": 30,
}


def at(hour: int, minute: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=IST)


@pytest.fixture(autouse=True)
def clock(frozen_time: FreezeTime) -> FrozenClock:
    return frozen_time(NOW)


@pytest.fixture
async def super_admin(db_session: AsyncSession) -> User:
    await make_settings(db_session)
    return await make_staff(db_session, role=Role.SUPER_ADMIN, full_name=SUPER_ADMIN_NAME)


@pytest.fixture
def admin(super_admin: User, client_as: ClientAs) -> httpx.AsyncClient:
    return client_as(super_admin)


async def patch(client: httpx.AsyncClient, body: object) -> httpx.Response:
    return await client.patch(SETTINGS, json=body)


async def patch_ok(client: httpx.AsyncClient, body: dict[str, Any]) -> dict[str, Any]:
    resp = await patch(client, body)
    assert resp.status_code == 200, resp.text
    result: dict[str, Any] = resp.json()
    assert set(result) == {"settings", "warnings"}
    return result


async def read(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get(SETTINGS)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


def rules(body: dict[str, Any]) -> dict[str, Any]:
    """The settings of a response without ``updated_by_name`` / ``updated_at``."""
    return {key: value for key, value in body.items() if key in DEFAULTS_JSON}


async def settings_audits(db: AsyncSession) -> list[AuditLog]:
    stmt = (
        select(AuditLog)
        .where(AuditLog.action_type == "SETTINGS_UPDATED")
        .order_by(AuditLog.created_at, AuditLog.id)
    )
    return list((await db.scalars(stmt)).all())


def field_errors(resp: httpx.Response) -> dict[str, str]:
    assert resp.status_code == 400, resp.text
    body = resp.json()
    assert body["error_code"] == "INVALID_SETTINGS"
    assert set(body) == {"error_code", "message", "details"}
    errors: dict[str, str] = body["details"]["field_errors"]
    assert errors
    assert all(isinstance(text, str) and text.endswith(".") for text in errors.values())
    return errors


# --- GET ---------------------------------------------------------------------------------------


async def test_get_returns_every_rule_with_the_documented_defaults(
    admin: httpx.AsyncClient,
) -> None:
    resp = await admin.get(SETTINGS)

    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert set(body) == FRONTEND_SETTINGS_KEYS
    assert set(DEFAULTS_JSON) == set(SETTINGS_DEFAULTS)
    assert rules(body) == DEFAULTS_JSON
    # null is returned honestly: max_courts_per_day = unlimited. Nobody has saved yet.
    assert body["max_courts_per_day"] is None
    assert body["updated_by_name"] is None
    assert body["updated_at"] == NOW


async def test_get_names_the_last_super_admin_who_saved(
    admin: httpx.AsyncClient, clock: FrozenClock
) -> None:
    clock.shift(timedelta(minutes=30))
    await patch_ok(admin, {"advance_booking_days": 1})

    body = await read(admin)

    assert body["updated_by_name"] == SUPER_ADMIN_NAME
    assert body["updated_at"] == "2026-12-14T14:50:00+05:30"
    assert body["advance_booking_days"] == 1


# --- PATCH: each rule, a passing and a failing value -------------------------------------------

VALID_CHANGES: list[tuple[str, object]] = [
    ("opening_time", "07:30"),
    ("opening_time", "08:10"),
    ("closing_time", "22:00"),
    ("closing_time", "23:59"),
    ("slot_duration_mins", 20),
    ("slot_duration_mins", 45),
    ("slot_duration_mins", 240),
    ("block_granularity_mins", 5),
    ("block_granularity_mins", 20),
    ("block_granularity_mins", 60),
    ("max_block_series_days", 1),
    ("max_block_series_days", 366),
    ("quota_scope", "per_court"),
    ("default_daily_quota", 20),
    ("max_courts_per_day", 1),
    ("max_courts_per_day", 20),
    ("walk_in_cutoff_mins", 0),
    ("walk_in_cutoff_mins", 59),
    ("enable_self_cancellation", False),
    ("self_cancel_cutoff_mins", 0),
    ("self_cancel_cutoff_mins", 1440),
    ("advance_booking_days", 30),
    ("verification_validity_months", 1),
    ("verification_validity_months", 60),
    ("expiry_reminder_days", 1),
    ("expiry_reminder_days", 180),
]


@pytest.mark.parametrize(("key", "value"), VALID_CHANGES)
async def test_a_valid_value_is_saved_and_audited(
    admin: httpx.AsyncClient, db_session: AsyncSession, key: str, value: object
) -> None:
    result = await patch_ok(admin, {key: value})

    assert result["settings"][key] == value
    assert rules(await read(admin)) == DEFAULTS_JSON | {key: value}
    audits = await settings_audits(db_session)
    assert len(audits) == 1
    assert audits[0].details["before"][key] == DEFAULTS_JSON[key]
    assert audits[0].details["after"][key] == value


INVALID_CHANGES: list[tuple[str, object]] = [
    ("opening_time", "8:00"),
    ("opening_time", "08:00:00"),
    ("opening_time", "24:00"),
    ("opening_time", 800),
    ("opening_time", None),
    ("opening_time", "21:00"),  # == closing
    ("opening_time", "21:30"),  # after closing
    ("closing_time", "07:59"),
    ("closing_time", "20:60"),
    ("closing_time", None),
    ("slot_duration_mins", 10),
    ("slot_duration_mins", 245),
    ("slot_duration_mins", 62),  # not a multiple of 5
    ("slot_duration_mins", 0),
    ("slot_duration_mins", "60"),
    ("slot_duration_mins", 60.5),
    ("slot_duration_mins", True),
    ("slot_duration_mins", None),
    ("block_granularity_mins", 25),
    ("block_granularity_mins", 0),
    ("block_granularity_mins", 120),
    ("max_block_series_days", 0),
    ("max_block_series_days", 367),
    ("quota_scope", "per_day"),
    ("quota_scope", "PER_SPORT"),
    ("quota_scope", None),
    ("default_daily_quota", 0),
    ("default_daily_quota", 21),
    ("default_daily_quota", None),
    ("max_courts_per_day", 0),
    ("max_courts_per_day", 21),
    ("max_courts_per_day", "2"),
    ("walk_in_cutoff_mins", -1),
    ("walk_in_cutoff_mins", 121),
    ("walk_in_cutoff_mins", 60),  # == slot length
    ("enable_self_cancellation", "true"),
    ("enable_self_cancellation", 1),
    ("enable_self_cancellation", None),
    ("self_cancel_cutoff_mins", -1),
    ("self_cancel_cutoff_mins", 1441),
    ("advance_booking_days", -1),
    ("advance_booking_days", 31),
    ("no_show_after_mins", 10),  # retired: an unknown field now, whatever the value
    ("no_show_after_mins", None),
    ("id_approver_roles", ["super_admin"]),
    ("id_approver_roles", ["super_admin", "reception_admin"]),
    ("terms_text", "New terms"),
    ("verification_validity_months", None),  # never null (ADR-012)
    ("verification_validity_months", 0),
    ("verification_validity_months", 61),
    ("expiry_reminder_days", 0),
    ("expiry_reminder_days", 181),
]


@pytest.mark.parametrize(("key", "value"), INVALID_CHANGES)
async def test_a_bad_value_is_refused_and_nothing_is_saved(
    admin: httpx.AsyncClient, db_session: AsyncSession, key: str, value: object
) -> None:
    # A valid change alongside is not saved either.
    valid = (
        {"expiry_reminder_days": 45}
        if key != "expiry_reminder_days"
        else {"max_block_series_days": 90}
    )
    resp = await patch(admin, valid | {key: value})

    assert key in field_errors(resp)
    body = await read(admin)
    assert rules(body) == DEFAULTS_JSON
    assert body["updated_by_name"] is None
    assert await settings_audits(db_session) == []


@pytest.mark.parametrize("key", RETIRED_SETTINGS)
async def test_a_retired_setting_is_an_unknown_field(admin: httpx.AsyncClient, key: str) -> None:
    resp = await patch(admin, {key: 10})

    assert resp.status_code == 400, resp.text
    assert field_errors(resp) == {key: "This is not a booking rule that can be changed."}
    assert resp.json()["error_code"] == "INVALID_SETTINGS"
    body = await read(admin)
    assert key not in body


async def test_opening_and_closing_errors_name_both_times(admin: httpx.AsyncClient) -> None:
    resp = await patch(admin, {"opening_time": "18:00", "closing_time": "09:00"})

    assert field_errors(resp) == {
        "opening_time": "Opening time must be before closing time.",
        "closing_time": "Opening time must be before closing time.",
    }
    assert resp.json()["message"] == "Opening time must be before closing time."


async def test_one_booking_must_fit_in_the_hours(admin: httpx.AsyncClient) -> None:
    resp = await patch(admin, {"opening_time": "08:00", "closing_time": "08:30"})

    assert field_errors(resp) == {
        "slot_duration_mins": "A booking can't last longer than the courts are open (30 minutes)."
    }
    result = await patch_ok(admin, {"closing_time": "09:00"})
    assert result["settings"]["closing_time"] == "09:00"


async def test_the_merged_result_is_validated(admin: httpx.AsyncClient) -> None:
    """A change that is fine alone can break a rule together with a stored value."""
    await patch_ok(admin, {"slot_duration_mins": 30, "walk_in_cutoff_mins": 20})

    resp = await patch(admin, {"slot_duration_mins": 20})

    assert field_errors(resp) == {
        "walk_in_cutoff_mins": (
            "The late booking cutoff must be shorter than a booking (20 minutes)."
        )
    }
    assert (await read(admin))["slot_duration_mins"] == 30


async def test_every_problem_is_reported_at_once(admin: httpx.AsyncClient) -> None:
    resp = await patch(admin, {"slot_duration_mins": 7, "advance_booking_days": 99})

    errors = field_errors(resp)
    assert set(errors) == {"slot_duration_mins", "advance_booking_days"}
    assert resp.json()["message"] == (
        "A booking must last 15 to 240 minutes, in steps of 5. "
        "Students can book 0 to 30 days ahead."
    )


async def test_type_errors_unknown_fields_and_range_errors_come_back_in_one_response(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    resp = await patch(
        admin,
        {
            "opening_time": "8am",
            "capacity": 4,
            "updated_by_name": "Someone Else",
            "slot_duration_mins": 7,
            "advance_booking_days": 99,
            "expiry_reminder_days": 45,  # valid, but nothing is saved
        },
    )

    assert field_errors(resp) == {
        "opening_time": "Opening time must be a time like 08:00.",
        "capacity": "This is not a booking rule that can be changed.",
        "updated_by_name": "This is set by the server and can't be changed.",
        "slot_duration_mins": "A booking must last 15 to 240 minutes, in steps of 5.",
        "advance_booking_days": "Students can book 0 to 30 days ahead.",
    }
    assert resp.json()["message"] == (
        "Opening time must be a time like 08:00. "
        "This is not a booking rule that can be changed. "
        "This is set by the server and can't be changed. "
        "A booking must last 15 to 240 minutes, in steps of 5. "
        "Students can book 0 to 30 days ahead."
    )
    assert rules(await read(admin)) == DEFAULTS_JSON
    assert await settings_audits(db_session) == []


async def test_a_rule_between_settings_waits_for_both_values_to_parse(
    admin: httpx.AsyncClient,
) -> None:
    """The cutoff is not compared with a slot length that was sent badly typed."""
    resp = await patch(admin, {"slot_duration_mins": "30", "walk_in_cutoff_mins": 90})

    assert field_errors(resp) == {
        "slot_duration_mins": "A booking must last 15 to 240 minutes, in steps of 5."
    }


async def test_unknown_and_read_only_fields_are_refused(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    resp = await patch(
        admin,
        {
            "opening_time": "09:00",
            "updated_at": "2026-12-11T15:55:00+05:30",
            "updated_by_name": "Someone Else",
            "updated_by": None,
            "id": 2,
            # Removed by ADR-012 (#148): no longer a setting.
            "academic_year_end_month": 5,
            "academic_year_end_day": 31,
            "capacity": 4,
        },
    )

    errors = field_errors(resp)
    assert errors == {
        "updated_at": "This is set by the server and can't be changed.",
        "updated_by_name": "This is set by the server and can't be changed.",
        "updated_by": "This is set by the server and can't be changed.",
        "id": "This is set by the server and can't be changed.",
        "academic_year_end_month": "This is not a booking rule that can be changed.",
        "academic_year_end_day": "This is not a booking rule that can be changed.",
        "capacity": "This is not a booking rule that can be changed.",
    }
    assert (await read(admin))["opening_time"] == "08:00"
    assert await settings_audits(db_session) == []


@pytest.mark.parametrize("body", [[], "opening_time", 1, None])
async def test_a_body_that_is_not_an_object_is_a_validation_error(
    admin: httpx.AsyncClient, body: object
) -> None:
    resp = await patch(admin, body)

    assert resp.status_code == 422
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


async def test_invalid_json_is_a_validation_error(admin: httpx.AsyncClient) -> None:
    resp = await admin.patch(
        SETTINGS, content=b"{not json", headers={"Content-Type": "application/json"}
    )

    assert resp.status_code == 422
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


# --- null and "Not set yet" --------------------------------------------------------------------


async def test_max_courts_per_day_null_means_unlimited(
    admin: httpx.AsyncClient, db_session: AsyncSession, clock: FrozenClock
) -> None:
    await patch_ok(admin, {"max_courts_per_day": 2})
    clock.shift(timedelta(minutes=1))  # audit rows are ordered by created_at

    result = await patch_ok(admin, {"max_courts_per_day": None})

    assert result["settings"]["max_courts_per_day"] is None
    assert (await read(admin))["max_courts_per_day"] is None
    audits = await settings_audits(db_session)
    assert [(a.details["before"], a.details["after"]) for a in audits] == [
        ({"max_courts_per_day": None}, {"max_courts_per_day": 2}),
        ({"max_courts_per_day": 2}, {"max_courts_per_day": None}),
    ]


async def test_verification_validity_months_can_never_be_null(admin: httpx.AsyncClient) -> None:
    """ADR-012 replaces the issue's "``null`` -> 200": the period is NOT NULL, default 6."""
    resp = await patch(admin, {"verification_validity_months": None})

    assert field_errors(resp) == {
        "verification_validity_months": "Approved access must last 1 to 60 months."
    }
    assert (await read(admin))["verification_validity_months"] == 6

    result = await patch_ok(admin, {"verification_validity_months": 12})
    assert result["settings"]["verification_validity_months"] == 12


# --- Saving and the audit row --------------------------------------------------------------------


async def test_a_patch_that_changes_nothing_writes_nothing(
    admin: httpx.AsyncClient, db_session: AsyncSession, clock: FrozenClock
) -> None:
    clock.shift(timedelta(hours=1))

    for body in (
        {},
        {"opening_time": "08:00", "max_courts_per_day": None},
    ):
        result = await patch_ok(admin, body)

        assert result["warnings"] == []
        assert rules(result["settings"]) == DEFAULTS_JSON
        assert result["settings"]["updated_at"] == NOW
        assert result["settings"]["updated_by_name"] is None
    assert await settings_audits(db_session) == []
    row = await get_system_settings(db_session)
    assert row.updated_by is None


async def test_the_audit_row_holds_only_the_changed_settings(
    admin: httpx.AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    await patch_ok(
        admin,
        {
            "default_daily_quota": 2,
            "advance_booking_days": 0,  # unchanged
            "walk_in_cutoff_mins": 20,
            "quota_scope": "per_court",
        },
    )

    audits = await settings_audits(db_session)
    assert len(audits) == 1
    audit = audits[0]
    assert (audit.actor_id, audit.target_type, audit.target_id) == (
        super_admin.id,
        "system_settings",
        "1",
    )
    assert audit.details["before"] == {
        "default_daily_quota": 1,
        "walk_in_cutoff_mins": 15,
        "quota_scope": "per_sport",
    }
    assert audit.details["after"] == {
        "default_daily_quota": 2,
        "walk_in_cutoff_mins": 20,
        "quota_scope": "per_court",
    }
    assert "effective_at" not in audit.details
    row = await get_system_settings(db_session)
    assert row.updated_by == super_admin.id
    assert row.updated_at == at(14, 20)


@pytest.mark.parametrize(
    ("body", "before", "after"),
    [
        (
            {"opening_time": "08:30"},
            {"opening_time": "08:00", "closing_time": "21:00"},
            {"opening_time": "08:30", "closing_time": "21:00"},
        ),
        (
            {"closing_time": "22:00", "slot_duration_mins": 45},
            {"opening_time": "08:00", "closing_time": "21:00", "slot_duration_mins": 60},
            {"opening_time": "08:00", "closing_time": "22:00", "slot_duration_mins": 45},
        ),
        (
            {"opening_time": "07:00", "closing_time": "22:00", "default_daily_quota": 2},
            {"opening_time": "08:00", "closing_time": "21:00", "default_daily_quota": 1},
            {"opening_time": "07:00", "closing_time": "22:00", "default_daily_quota": 2},
        ),
    ],
)
async def test_a_schedule_change_keeps_both_hours_and_effective_at(
    admin: httpx.AsyncClient,
    db_session: AsyncSession,
    body: dict[str, Any],
    before: dict[str, Any],
    after: dict[str, Any],
) -> None:
    """For historical utilisation: complete before/after hours plus when they took effect."""
    await patch_ok(admin, body)

    (audit,) = await settings_audits(db_session)
    assert audit.details["before"] == before
    assert audit.details["after"] == after
    assert audit.details["effective_at"] == NOW


async def test_a_slot_length_change_alone_is_not_a_schedule_change(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await patch_ok(admin, {"slot_duration_mins": 45})

    (audit,) = await settings_audits(db_session)
    assert audit.details["before"] == {"slot_duration_mins": 60}
    assert audit.details["after"] == {"slot_duration_mins": 45}
    assert "effective_at" not in audit.details


async def test_one_audit_row_per_effective_change(
    admin: httpx.AsyncClient, db_session: AsyncSession, clock: FrozenClock
) -> None:
    for days in (1, 1, 2):
        await patch_ok(admin, {"advance_booking_days": days})
        clock.shift(timedelta(minutes=1))  # audit rows are ordered by created_at

    audits = await settings_audits(db_session)
    assert [(a.details["before"], a.details["after"]) for a in audits] == [
        ({"advance_booking_days": 0}, {"advance_booking_days": 1}),
        ({"advance_booking_days": 1}, {"advance_booking_days": 2}),
    ]


@pytest.mark.parametrize(
    ("body", "sentence"),
    [
        ({"closing_time": "22:00"}, "closing time"),
        ({"opening_time": "08:30"}, "opening time"),
        # In the order of the Booking rules page (and logging.md), not of the JSONB keys.
        ({"opening_time": "07:00", "closing_time": "22:00"}, "opening time and closing time"),
        (
            {"walk_in_cutoff_mins": 20, "opening_time": "07:00", "default_daily_quota": 2},
            "opening time, bookings per student per day and late booking cutoff",
        ),
        ({"closing_time": "22:00", "slot_duration_mins": 45}, "closing time and booking length"),
    ],
)
async def test_the_activity_log_names_only_the_settings_that_changed(
    admin: httpx.AsyncClient, body: dict[str, Any], sentence: str
) -> None:
    """The audit row keeps both hours for utilisation; the Activity log sentence must not claim
    that the time which stayed the same was changed."""
    await patch_ok(admin, body)

    resp = await admin.get(AUDIT_LOGS, params={"action_type": "SETTINGS_UPDATED"})

    assert resp.status_code == 200, resp.text
    (item,) = resp.json()["items"]
    assert item["summary"] == f"{SUPER_ADMIN_NAME} changed booking rules: {sentence}"
    # The details still hold both hours (issue #69, booking-engine.md §1).
    assert set(item["details"]["before"]) >= {"opening_time", "closing_time"}


# --- Warnings ----------------------------------------------------------------------------------


async def _court(db: AsyncSession) -> Venue:
    return await make_venue(db, capacity=1)


async def _bookings_around_now(db: AsyncSession, venue: Venue) -> list[Booking]:
    """Two finished, one running, two still to come and two that do not count."""
    student = await make_student(db)
    return [
        await make_booking(db, await make_student(db), venue, at(9)),
        await make_booking(db, student, venue, at(13)),
        await make_booking(db, await make_student(db), venue, at(14)),  # running
        await make_booking(db, student, venue, at(16)),
        await make_booking(db, await make_student(db), venue, at(18)),
        await make_booking(
            db, await make_student(db), venue, at(17), status=BookingStatus.CANCELLED_BY_USER
        ),
        await make_booking(
            db, await make_student(db), venue, at(12), status=BookingStatus.CANCELLED_BY_ADMIN
        ),
    ]


async def test_changing_hours_mid_day_keeps_bookings_and_warns(
    admin: httpx.AsyncClient, db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    bookings = await _bookings_around_now(db_session, venue)
    kept = {b.id: (b.status, b.start_time, b.end_time) for b in bookings}

    result = await patch_ok(admin, {"opening_time": "08:30"})

    assert result["warnings"] == ["3 bookings later today keep their original times."]
    for booking in bookings:
        await db_session.refresh(booking)
        assert (booking.status, booking.start_time, booking.end_time) == kept[booking.id]

    # The next GET /slots uses the new hours: 08:30, 09:30, ... and a short 20:30-21:00 slot.
    student = client_as(await make_student(db_session))
    resp = await student.get(SLOTS, params={"sport_id": venue.sport_id})
    assert resp.status_code == 200, resp.text
    (grid,) = resp.json()["venues"]
    starts = [slot["start"][11:16] for slot in grid["slots"]]
    assert starts[0] == "08:30"
    assert starts[-1] == "20:30"
    assert grid["slots"][-1]["end"][11:16] == "21:00"


async def test_hours_not_divisible_by_the_slot_length_give_a_short_final_slot(
    admin: httpx.AsyncClient, db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    await patch_ok(admin, {"opening_time": "08:10"})

    student = client_as(await make_student(db_session))
    resp = await student.get(SLOTS, params={"sport_id": venue.sport_id})

    (grid,) = resp.json()["venues"]
    last = grid["slots"][-1]
    assert (last["start"], last["end"]) == (
        "2026-12-14T20:10:00+05:30",
        "2026-12-14T21:00:00+05:30",
    )


async def test_one_booking_later_today_is_singular(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    venue = await _court(db_session)
    await make_booking(db_session, await make_student(db_session), venue, at(19))

    result = await patch_ok(admin, {"slot_duration_mins": 30})

    assert result["warnings"] == ["1 booking later today keeps its original times."]


async def test_bookings_on_later_days_are_upcoming(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await patch_ok(admin, {"advance_booking_days": 2})
    venue = await _court(db_session)
    await make_booking(db_session, await make_student(db_session), venue, at(19))
    await make_booking(db_session, await make_student(db_session), venue, at(10, day=16))

    result = await patch_ok(admin, {"closing_time": "22:00"})

    assert result["warnings"] == ["2 upcoming bookings keep their original times."]


async def test_no_booking_warning_without_bookings_or_without_a_schedule_change(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    assert (await patch_ok(admin, {"opening_time": "09:00"}))["warnings"] == []

    venue = await _court(db_session)
    await _bookings_around_now(db_session, venue)
    assert (await patch_ok(admin, {"default_daily_quota": 2}))["warnings"] == []
    assert (await patch_ok(admin, {"walk_in_cutoff_mins": 10}))["warnings"] == []


async def test_lowering_a_limit_warns_that_bookings_stay(admin: httpx.AsyncClient) -> None:
    warning = "Bookings already made stay; the lower limit applies to new ones."

    assert (await patch_ok(admin, {"default_daily_quota": 3}))["warnings"] == []
    assert (await patch_ok(admin, {"default_daily_quota": 2}))["warnings"] == [warning]
    # From unlimited to a number is lower, as is a smaller number.
    assert (await patch_ok(admin, {"max_courts_per_day": 3}))["warnings"] == [warning]
    assert (await patch_ok(admin, {"max_courts_per_day": 2}))["warnings"] == [warning]
    assert (await patch_ok(admin, {"max_courts_per_day": 4}))["warnings"] == []
    assert (await patch_ok(admin, {"max_courts_per_day": None}))["warnings"] == []


async def test_warnings_never_block_a_save(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    venue = await _court(db_session)
    await make_booking(db_session, await make_student(db_session), venue, at(19))
    await patch_ok(admin, {"default_daily_quota": 2})

    result = await patch_ok(
        admin, {"slot_duration_mins": 30, "walk_in_cutoff_mins": 5, "default_daily_quota": 1}
    )

    assert result["warnings"] == [
        "1 booking later today keeps its original times.",
        "Bookings already made stay; the lower limit applies to new ones.",
    ]
    assert rules(await read(admin)) == DEFAULTS_JSON | {
        "slot_duration_mins": 30,
        "walk_in_cutoff_mins": 5,
    }


# --- Applies from the next request --------------------------------------------------------------


async def test_me_settings_follow_the_change_on_the_next_request(
    admin: httpx.AsyncClient, db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = client_as(await make_student(db_session))
    change = {
        "opening_time": "07:00",
        "closing_time": "21:30",
        "slot_duration_mins": 45,
        "block_granularity_mins": 30,
        "max_block_series_days": 90,
        "quota_scope": "per_court",
        "max_courts_per_day": 2,
        "enable_self_cancellation": False,
        "self_cancel_cutoff_mins": 0,
        "advance_booking_days": 3,
        "default_daily_quota": 2,
        "walk_in_cutoff_mins": 20,
        # GET /me carries the renewal period since #148 (MeSettings, ADR-012).
        "verification_validity_months": 12,
    }

    await patch_ok(admin, change)

    admin_view = await read(admin)
    for client in (admin, student):
        resp = await client.get(ME)
        assert resp.status_code == 200, resp.text
        me_settings = resp.json()["settings"]
        assert me_settings == {key: admin_view[key] for key in me_settings}
        assert me_settings == change


async def test_both_staff_roles_review_ids_whatever_the_booking_rules_say(
    admin: httpx.AsyncClient, db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Admins always review IDs now (``id_approver_roles`` is gone): saving booking rules, even
    naming the retired setting, never changes who may."""
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))

    async def permissions(client: httpx.AsyncClient) -> list[str]:
        resp = await client.get(ME)
        assert resp.status_code == 200, resp.text
        found: list[str] = resp.json()["permissions"]
        return found

    assert (await patch(admin, {"id_approver_roles": ["super_admin"]})).status_code == 400
    await patch_ok(admin, {"walk_in_cutoff_mins": 10})

    assert (await staff.get(ID_CHECKS)).status_code == 200
    assert "review_ids" in await permissions(staff)
    assert "review_ids" in await permissions(admin)
    assert (await admin.get(ID_CHECKS)).status_code == 200


# --- Who may call it ----------------------------------------------------------------------------


async def test_an_admin_gets_forbidden_role_on_booking_rules(
    super_admin: User, db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Booking rules are Super-admin only (``MANAGE_SETUP``)."""
    client = client_as(await make_staff(db_session, role=Role.ADMIN))

    for resp in (
        await client.get(SETTINGS),
        await patch(client, {"opening_time": "09:00"}),
    ):
        assert resp.status_code == 403
        assert resp.json()["error_code"] == "FORBIDDEN_ROLE"
    assert (await read(client_as(super_admin)))["opening_time"] == "08:00"
    assert await settings_audits(db_session) == []


async def test_a_student_gets_forbidden(
    super_admin: User, db_session: AsyncSession, client_as: ClientAs
) -> None:
    client = client_as(await make_student(db_session))

    for resp in (await client.get(SETTINGS), await patch(client, {"opening_time": "09:00"})):
        assert resp.status_code == 403
        assert resp.json()["error_code"] == "FORBIDDEN"


async def test_signed_out_is_unauthenticated(super_admin: User, client: httpx.AsyncClient) -> None:
    assert (await client.get(SETTINGS)).status_code == 401


async def test_patch_needs_the_csrf_header(
    admin: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    del admin.headers["X-CSRF-Token"]

    resp = await patch(admin, {"opening_time": "09:00"})

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "CSRF_FAILED"
    assert await settings_audits(db_session) == []


# --- Two editors: optimistic concurrency (raters, 22 Dec 2026) ---------------------------------
#
# Two Super admins could overwrite each other silently: B, on a page opened before A saved, saved
# over A's value with no warning (SA-AB-01). The page now sends `based_on_updated_at`, the
# `updated_at` it was opened on; when someone saved since, the save is refused with
# `409 SETTINGS_CHANGED` and nothing is written, like the rules editor's `based_on_version`.

SETTINGS_CHANGED_MESSAGE = (
    "Someone else changed the booking rules since you opened this page. "
    "Reload to see their changes; yours stay on the page."
)


async def test_a_save_based_on_the_current_version_goes_through(
    admin: httpx.AsyncClient, clock: FrozenClock
) -> None:
    opened = await read(admin)
    clock.shift(timedelta(minutes=5))

    result = await patch_ok(
        admin, {"expiry_reminder_days": 21, "based_on_updated_at": opened["updated_at"]}
    )

    assert result["settings"]["expiry_reminder_days"] == 21
    assert result["settings"]["updated_at"] != opened["updated_at"]


async def test_a_save_based_on_an_old_version_is_refused_and_writes_nothing(
    super_admin: User,
    db_session: AsyncSession,
    client_as: ClientAs,
    clock: FrozenClock,
) -> None:
    other = await make_staff(db_session, role=Role.SUPER_ADMIN, full_name="Ravi Desai")
    a, b = client_as(super_admin), client_as(other)
    opened_by_b = await read(b)
    clock.shift(timedelta(minutes=5))
    await patch_ok(
        a, {"max_block_series_days": 91, "based_on_updated_at": opened_by_b["updated_at"]}
    )
    audits_before = len(await settings_audits(db_session))
    clock.shift(timedelta(minutes=5))

    resp = await patch(
        b, {"max_block_series_days": 274, "based_on_updated_at": opened_by_b["updated_at"]}
    )

    assert resp.status_code == 409, resp.text
    body = resp.json()
    assert body["error_code"] == "SETTINGS_CHANGED"
    assert body["message"] == SETTINGS_CHANGED_MESSAGE
    # Who saved since, and when, so the page can say so.
    assert body["details"]["updated_by_name"] == SUPER_ADMIN_NAME
    assert body["details"]["updated_at"] == (await read(a))["updated_at"]
    assert (await read(a))["max_block_series_days"] == 91
    assert len(await settings_audits(db_session)) == audits_before


async def test_an_old_base_is_refused_even_for_a_different_rule(
    admin: httpx.AsyncClient, clock: FrozenClock
) -> None:
    opened = await read(admin)
    clock.shift(timedelta(minutes=1))
    await patch_ok(admin, {"expiry_reminder_days": 14})
    clock.shift(timedelta(minutes=1))

    resp = await patch(
        admin, {"walk_in_cutoff_mins": 10, "based_on_updated_at": opened["updated_at"]}
    )

    assert (resp.status_code, resp.json()["error_code"]) == (409, "SETTINGS_CHANGED")
    assert (await read(admin))["walk_in_cutoff_mins"] == 15


async def test_a_retry_after_a_lost_response_is_still_the_no_op(
    admin: httpx.AsyncClient, db_session: AsyncSession, clock: FrozenClock
) -> None:
    """The save went through but its answer was lost; the retry names the old base. The values
    are already saved, so it is the 200 no-op, not a 409 (as the rules editor does)."""
    opened = await read(admin)
    clock.shift(timedelta(minutes=1))
    body = {"expiry_reminder_days": 21, "based_on_updated_at": opened["updated_at"]}
    await patch_ok(admin, body)
    clock.shift(timedelta(minutes=1))

    retry = await patch_ok(admin, body)

    assert retry["settings"]["expiry_reminder_days"] == 21
    assert len(await settings_audits(db_session)) == 1


async def test_an_old_base_with_a_bad_value_is_a_409_first(
    admin: httpx.AsyncClient, clock: FrozenClock
) -> None:
    """Reloading comes first: the values the page checks against have changed."""
    opened = await read(admin)
    clock.shift(timedelta(minutes=1))
    await patch_ok(admin, {"closing_time": "20:00"})

    resp = await patch(
        admin, {"opening_time": "20:30", "based_on_updated_at": opened["updated_at"]}
    )

    assert (resp.status_code, resp.json()["error_code"]) == (409, "SETTINGS_CHANGED")


async def test_without_a_base_the_save_still_goes_through(
    admin: httpx.AsyncClient, clock: FrozenClock
) -> None:
    """Older copies of the app (a tab open across a deploy) send no base: they still save."""
    clock.shift(timedelta(minutes=1))
    await patch_ok(admin, {"expiry_reminder_days": 14})

    result = await patch_ok(admin, {"expiry_reminder_days": 21})

    assert result["settings"]["expiry_reminder_days"] == 21


async def test_the_base_matches_the_same_instant_in_any_offset(
    admin: httpx.AsyncClient, clock: FrozenClock
) -> None:
    opened = await read(admin)
    in_utc = datetime.fromisoformat(opened["updated_at"]).astimezone(UTC).isoformat()
    clock.shift(timedelta(minutes=1))

    result = await patch_ok(admin, {"expiry_reminder_days": 21, "based_on_updated_at": in_utc})

    assert result["settings"]["expiry_reminder_days"] == 21


@pytest.mark.parametrize(
    "base",
    ["yesterday", "2026-12-14T14:20:00", 1734165600, True, ["2026-12-14T14:20:00+05:30"], ""],
)
async def test_a_bad_base_is_a_field_error(admin: httpx.AsyncClient, base: object) -> None:
    resp = await patch(admin, {"expiry_reminder_days": 21, "based_on_updated_at": base})

    errors = field_errors(resp)
    assert errors == {"based_on_updated_at": "Reload the page and try again."}
    assert (await read(admin))["expiry_reminder_days"] == 30


async def test_a_null_base_counts_as_no_base(admin: httpx.AsyncClient, clock: FrozenClock) -> None:
    clock.shift(timedelta(minutes=1))
    await patch_ok(admin, {"expiry_reminder_days": 14})

    result = await patch_ok(admin, {"expiry_reminder_days": 21, "based_on_updated_at": None})

    assert result["settings"]["expiry_reminder_days"] == 21
