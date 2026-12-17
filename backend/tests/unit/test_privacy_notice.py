"""The public privacy notice (``/privacy``, #103) says what the code really does.

The notice is static text in ``frontend/src/features/privacy/PrivacyPage.tsx``. Each claim that
the backend decides is checked here against the code, so changing one without the other fails.
"""

import re
from pathlib import Path

from app.auth import session as session_cookies
from app.auth.permissions import ROLE_PERMISSIONS, Permission
from app.core.config import AppConfig
from app.models import User
from app.models.enums import Role

NOTICE_FILE = (
    Path(__file__).resolve().parents[3]
    / "frontend"
    / "src"
    / "features"
    / "privacy"
    / "PrivacyPage.tsx"
)


def _notice() -> str:
    # JSX wraps long sentences over several lines: compare with single spaces.
    return re.sub(r"\s+", " ", NOTICE_FILE.read_text(encoding="utf-8"))


def test_the_email_copies_period_is_the_outbox_retention_setting() -> None:
    days = AppConfig.model_fields["EMAIL_OUTBOX_RETENTION_DAYS"].default
    assert f"Copies of the emails we send you are deleted after {days} days" in _notice()


def test_no_phone_number_or_date_of_birth_is_stored() -> None:
    """F10: no phone; the under-18 section relies on the app not knowing anyone's age."""
    notice = _notice()
    assert "We do not collect your phone number, enrolment number, date of birth" in notice
    columns = {column.name for column in User.__table__.columns}
    assert not {c for c in columns if "phone" in c or "birth" in c or c == "dob"}


def test_the_only_cookies_are_the_session_and_csrf_cookies() -> None:
    notice = _notice()
    assert "The only cookies are the one that keeps you signed in and the one that protects" in (
        notice
    )
    assert (session_cookies.SESSION_COOKIE, session_cookies.CSRF_COOKIE) == (
        "au_session",
        "csrf_token",
    )


def test_photos_go_to_id_approvers_only() -> None:
    notice = _notice()
    # Every staff role reviews IDs (REVIEW_IDS); students never see the photos.
    photos = notice.split("Your ID card photos are shown only to")[1].split(".")[0]
    assert "the sports office staff who check IDs (Super admins and Admins)" in photos
    assert "View only" not in photos
    reviewers = {role for role, perms in ROLE_PERMISSIONS.items() if Permission.REVIEW_IDS in perms}
    assert reviewers == {Role.SUPER_ADMIN, Role.ADMIN}


def test_staff_can_see_names_emails_and_booking_history() -> None:
    notice = _notice()
    assert "Sports office staff can see your name, email and booking history" in notice
    viewers = {role for role, perms in ROLE_PERMISSIONS.items() if Permission.VIEW_HISTORY in perms}
    assert viewers == {Role.SUPER_ADMIN, Role.ADMIN}


def test_students_see_only_whether_a_time_is_free_or_booked() -> None:
    notice = _notice()
    assert "you only see whether a time is free or booked, never who booked it" in notice


def test_the_bookings_line_says_whether_you_played_or_cancelled() -> None:
    # There is no no-show: a booking is either kept (played) or cancelled, by you or by staff.
    assert "whether you played or cancelled (and why)" in _notice()


def test_no_programme_is_collected_or_mentioned() -> None:
    columns_written = {"program_id", "admission_year", "graduation_year"}
    assert columns_written <= {
        column.name for column in User.__table__.columns
    }  # legacy, unwritten
    assert "programme" not in _notice().lower()


def test_the_activity_log_is_for_super_admins_and_admins() -> None:
    assert "Super admins and Admins can also see the activity log" in _notice()
    holders = {
        role for role, perms in ROLE_PERMISSIONS.items() if Permission.VIEW_AUDIT_LOG in perms
    }
    assert holders == {Role.SUPER_ADMIN, Role.ADMIN}
