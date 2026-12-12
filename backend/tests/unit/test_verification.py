"""The verification state machine, effective status and booking guard, without a database (#37)."""

from datetime import date
from typing import Any

import pytest

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc
from app.models import User
from app.models.enums import RejectionCode, Role, VerificationStatus
from app.models.system_settings import SystemSettings
from app.schemas.admin_users import ProposedUntilSource
from app.services.verification import (
    DEFAULT_REJECTION_MESSAGES,
    TRANSITIONS,
    add_months,
    assert_can_book,
    assert_transition,
    assert_verified_student,
    compute_verified_until,
    effective_status,
    is_allowed_transition,
    onboarding_complete,
    rejection_message,
    resolve_verified_until,
)
from app.storage.id_cards import new_relative_path

P = VerificationStatus.PENDING
A = VerificationStatus.APPROVED
R = VerificationStatus.REVOKED
E = VerificationStatus.EXPIRED

TODAY = date(2027, 6, 30)

# The issue's table, row by row (the (new) -> PENDING insert and the unchanged-status photo
# deletions are not transitions).
ALLOWED = [
    (P, P),  # re-send details and photos
    (P, A),  # approve
    (P, R),  # reject
    (A, A),  # correct programme/year, change verified_until
    (A, R),  # revoke
    (E, R),  # revoke
    (A, E),  # nightly sweep, or verified_until shortened into the past
    (R, P),  # re-upload
    (E, P),  # re-upload
    (R, A),  # re-approve
    (E, A),  # approve or extend
    (A, P),  # ID photos deleted, or a staff member removed
]
FORBIDDEN = [
    (P, E),
    (R, R),
    (E, E),
    (R, E),
]


def _student(**fields: Any) -> User:
    values: dict[str, Any] = {
        "email": "aarav@ahduni.edu.in",
        "role": Role.STUDENT,
        "verification_status": A,
        "verified_until": date(2027, 6, 30),
        "program_id": 1,
        "admission_year": 2024,
        "id_card_consent_at": now_utc(),
        "id_card_front_path": new_relative_path(),
        "id_card_back_path": new_relative_path(),
    }
    values.update(fields)
    return User(**values)


@pytest.mark.parametrize(("current", "target"), ALLOWED)
def test_every_allowed_transition_passes(
    current: VerificationStatus, target: VerificationStatus
) -> None:
    assert_transition(current, target)
    assert is_allowed_transition(current, target)


@pytest.mark.parametrize(("current", "target"), FORBIDDEN)
def test_forbidden_transitions_are_409(
    current: VerificationStatus, target: VerificationStatus
) -> None:
    with pytest.raises(ApiError) as caught:
        assert_transition(current, target)

    assert caught.value.status_code == 409
    assert caught.value.error_code == ErrorCode.INVALID_STATUS_TRANSITION
    assert caught.value.message == "This student's status has just changed. Please refresh."


def test_the_table_is_exactly_the_allowed_list() -> None:
    assert {(c, t) for c, targets in TRANSITIONS.items() for t in targets} == set(ALLOWED)
    assert set(TRANSITIONS) == set(VerificationStatus)
    assert not set(ALLOWED) & set(FORBIDDEN)


# --- effective_status -----------------------------------------------------------------------


def test_approved_is_still_approved_on_the_last_day() -> None:
    user = _student(verified_until=TODAY)

    assert effective_status(user, TODAY) == A


def test_approved_is_expired_the_day_after_verified_until() -> None:
    user = _student(verified_until=date(2027, 6, 29))

    assert effective_status(user, TODAY) == E
    # The stored value is untouched: only the nightly job writes EXPIRED.
    assert user.verification_status == A


@pytest.mark.parametrize("status", [P, R, E])
def test_other_statuses_are_reported_as_stored(status: VerificationStatus) -> None:
    user = _student(verification_status=status, verified_until=date(2020, 1, 1))

    assert effective_status(user, TODAY) == status


def test_staff_never_expire() -> None:
    user = User(email="s@ahduni.edu.in", role=Role.RECEPTION_ADMIN, verification_status=A)

    assert effective_status(user, TODAY) == A


def test_the_default_day_is_today_in_ist() -> None:
    assert effective_status(_student(verified_until=date(2000, 1, 1))) == E
    assert effective_status(_student(verified_until=date(2999, 1, 1))) == A


# --- onboarding_complete --------------------------------------------------------------------


@pytest.mark.parametrize(
    "missing",
    [
        "program_id",
        "admission_year",
        "id_card_consent_at",
        "id_card_front_path",
        "id_card_back_path",
    ],
)
def test_onboarding_needs_all_five_fields(missing: str) -> None:
    assert onboarding_complete(_student()) is True
    assert onboarding_complete(_student(**{missing: None})) is False


def test_staff_are_always_complete() -> None:
    assert onboarding_complete(User(email="s@ahduni.edu.in", role=Role.VIEW_ONLY)) is True


# --- the booking guard ----------------------------------------------------------------------


def _refused(user: User, booking_date: date | None = None) -> ApiError:
    with pytest.raises(ApiError) as caught:
        if booking_date is None:
            assert_verified_student(user, TODAY)
        else:
            assert_can_book(user, booking_date, TODAY)
    assert caught.value.status_code == 403
    assert caught.value.error_code == ErrorCode.ACCOUNT_UNVERIFIED
    return caught.value


def test_an_approved_complete_student_may_book_up_to_verified_until() -> None:
    user = _student(verified_until=date(2027, 7, 15))

    assert_verified_student(user, TODAY)
    assert_can_book(user, TODAY, TODAY)
    assert_can_book(user, date(2027, 7, 15), TODAY)


def test_booking_after_verified_until_is_refused() -> None:
    error = _refused(_student(verified_until=date(2027, 7, 15)), date(2027, 7, 16))

    assert error.message == "Your access ends on 15 July 2027, so you can't book after that."


@pytest.mark.parametrize("status", [P, R])
def test_pending_and_revoked_students_are_refused(status: VerificationStatus) -> None:
    user = _student(verification_status=status, verified_until=None)

    assert _refused(user).message == "Your ID check isn't approved yet."
    assert _refused(user, TODAY).message == "Your ID check isn't approved yet."


@pytest.mark.parametrize(
    ("status", "verified_until", "message"),
    [
        (E, date(2027, 6, 30), "Your access ended on 30 June 2027."),
        # Approved in the database, but the nightly job has not run yet.
        (A, date(2027, 6, 29), "Your access ended on 29 June 2027."),
        (E, date(2027, 1, 5), "Your access ended on 5 January 2027."),
    ],
)
def test_an_expired_student_is_told_when_access_ended(
    status: VerificationStatus, verified_until: date, message: str
) -> None:
    user = _student(verification_status=status, verified_until=verified_until)

    assert _refused(user).message == message
    assert _refused(user, TODAY).message == message


def test_an_expired_student_without_a_date_gets_the_generic_message() -> None:
    user = _student(verification_status=E, verified_until=None)

    assert _refused(user, TODAY).message == "Your ID check isn't approved yet."


@pytest.mark.parametrize(
    "missing",
    ["program_id", "admission_year", "id_card_consent_at", "id_card_front_path"],
)
def test_an_incomplete_student_is_refused(missing: str) -> None:
    user = _student(**{missing: None})

    assert _refused(user, TODAY).message == "Your ID check isn't approved yet."


def test_staff_cannot_be_booked_for() -> None:
    user = User(email="s@ahduni.edu.in", role=Role.SUPER_ADMIN, verification_status=A)

    _refused(user, TODAY)


# --- rejection_message ----------------------------------------------------------------------


def test_the_stored_message_is_shown_exactly() -> None:
    user = _student(
        verification_status=R,
        rejection_code=RejectionCode.OTHER,
        rejection_message="<b>Resend</b> both sides",
        rejected_at=now_utc(),
    )

    assert rejection_message(user) == "<b>Resend</b> both sides"


@pytest.mark.parametrize("code", list(RejectionCode))
def test_a_default_message_exists_for_every_reason(code: RejectionCode) -> None:
    user = _student(verification_status=R, rejection_code=code, rejection_message=None)

    assert rejection_message(user) == DEFAULT_REJECTION_MESSAGES[code]
    assert rejection_message(user)


# compute_verified_until / resolve_verified_until (#39; ADR-012: validity months only) -------------


def _settings(months: int | None) -> SystemSettings:
    return SystemSettings(id=1, verification_validity_months=months)


@pytest.mark.parametrize(
    ("today", "months", "expected"),
    [
        (date(2026, 12, 12), 6, date(2027, 6, 12)),
        (date(2026, 8, 31), 6, date(2027, 2, 28)),  # end-of-month clamp
        (date(2027, 8, 31), 6, date(2028, 2, 29)),  # ... into a leap February
        (date(2026, 1, 31), 1, date(2026, 2, 28)),
        (date(2028, 1, 31), 1, date(2028, 2, 29)),
        (date(2028, 2, 29), 12, date(2029, 2, 28)),  # leap day, non-leap target
        (date(2026, 12, 31), 2, date(2027, 2, 28)),  # crosses the year
        (date(2026, 12, 12), 1, date(2027, 1, 12)),
    ],
)
def test_compute_verified_until_adds_calendar_months(
    today: date, months: int, expected: date
) -> None:
    proposal = compute_verified_until(_settings(months), today)

    assert proposal == (expected, ProposedUntilSource.VALIDITY_MONTHS, None)


def test_compute_verified_until_has_no_date_while_the_setting_is_null() -> None:
    proposal = compute_verified_until(_settings(None), date(2026, 12, 12))

    assert proposal == (None, None, "NO_LIMIT_CONFIGURED")


def test_compute_verified_until_ignores_the_academic_year_end_and_programme_length() -> None:
    settings = _settings(None)
    settings.academic_year_end_month = 6
    settings.academic_year_end_day = 30

    assert compute_verified_until(settings, date(2026, 12, 12)).verified_until is None


def test_add_months_zero_is_the_same_day() -> None:
    assert add_months(date(2026, 3, 31), 0) == date(2026, 3, 31)


def test_resolve_uses_the_proposal_when_no_date_is_given() -> None:
    today = date(2026, 12, 12)
    proposal = compute_verified_until(_settings(6), today)

    resolved = resolve_verified_until(None, proposal, today)

    assert resolved == (date(2027, 6, 12), "validity_months")


def test_resolve_a_manual_date_overrides_even_a_later_one() -> None:
    today = date(2026, 12, 12)
    proposal = compute_verified_until(_settings(6), today)

    later = resolve_verified_until(date(2028, 6, 30), proposal, today)
    same_day = resolve_verified_until(today, proposal, today)
    no_rule = resolve_verified_until(
        date(2027, 1, 1), compute_verified_until(_settings(None), today), today
    )

    assert later == (date(2028, 6, 30), "manual")
    assert same_day == (today, "manual")
    assert no_rule == (date(2027, 1, 1), "manual")


@pytest.mark.parametrize("requested", [date(2026, 12, 11), date(2036, 12, 13), date(1999, 1, 1)])
def test_resolve_refuses_a_manual_date_outside_today_to_ten_years(requested: date) -> None:
    today = date(2026, 12, 12)
    proposal = compute_verified_until(_settings(6), today)

    with pytest.raises(ApiError) as excinfo:
        resolve_verified_until(requested, proposal, today)

    assert excinfo.value.error_code == ErrorCode.VERIFICATION_EXPIRY_REQUIRED
    assert excinfo.value.status_code == 400


def test_resolve_accepts_exactly_ten_years_ahead() -> None:
    today = date(2026, 12, 12)
    proposal = compute_verified_until(_settings(None), today)

    assert resolve_verified_until(date(2036, 12, 12), proposal, today).verified_until == date(
        2036, 12, 12
    )


def test_resolve_needs_a_date_when_no_rule_is_configured() -> None:
    today = date(2026, 12, 12)

    with pytest.raises(ApiError) as excinfo:
        resolve_verified_until(None, compute_verified_until(_settings(None), today), today)

    assert excinfo.value.error_code == ErrorCode.VERIFICATION_EXPIRY_REQUIRED
    assert "No expiry rule is set yet" in excinfo.value.message
