"""The verification state machine, effective status and booking guard, without a database (#37)."""

from datetime import date
from typing import Any

import pytest

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc
from app.models import User
from app.models.enums import RejectionCode, Role, VerificationStatus
from app.services.verification import (
    DEFAULT_REJECTION_MESSAGES,
    TRANSITIONS,
    assert_can_book,
    assert_transition,
    assert_verified_student,
    effective_status,
    is_allowed_transition,
    onboarding_complete,
    rejection_message,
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
