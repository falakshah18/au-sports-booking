"""The built-in privacy notice (``/privacy``, #103) says what the code really does.

Since 21 Dec 2026 the text lives in ``frontend/src/features/privacy/defaultNotice.ts``
(``DEFAULT_NOTICE``): the page shows it until a Super admin publishes a notice, and the editor
starts from it. Each claim that the backend decides is checked here against the code, so changing
one without the other fails. Every user is an adult, so there is no section for minors any more.
"""

import re
from pathlib import Path
from typing import Final

import pytest

from app.auth import session as session_cookies
from app.auth.permissions import ROLE_PERMISSIONS, Permission
from app.core.config import AppConfig
from app.core.settings_defaults import SETTINGS_DEFAULTS
from app.models import User
from app.models.booking import Booking
from app.models.enums import Role
from app.schemas.privacy import PRIVACY_BODY_MAX_LENGTH, clean_body
from app.services.personal_data_retention import RETENTION_MONTHS
from app.services.terms import TERMS_RULES

NOTICE_FILE: Final = (
    Path(__file__).resolve().parents[3]
    / "frontend"
    / "src"
    / "features"
    / "privacy"
    / "defaultNotice.ts"
)
SPORTS_OFFICE_EMAIL: Final = "sports@ahduni.edu.in"
HELP_DESK_PHONE: Final = "079 6191 1001"


def _raw_notice() -> str:
    """``DEFAULT_NOTICE`` exactly as the page shows it (a template literal with no ``${}``)."""
    source = NOTICE_FILE.read_text(encoding="utf-8")
    match = re.search(r"export const DEFAULT_NOTICE = `(?P<body>.*?)`;", source, re.S)
    assert match is not None, f"DEFAULT_NOTICE not found in {NOTICE_FILE}"
    body = match["body"]
    # Plain text: no interpolation or escapes, so the string in the file is what is shown.
    assert "${" not in body
    assert "\\" not in body
    return body


def _notice() -> str:
    """The notice with single spaces, for phrase checks across line breaks."""
    return re.sub(r"\s+", " ", _raw_notice())


def _section(heading: str) -> str:
    """The text under ``## <heading>`` up to the next heading."""
    parts = re.split(r"^## ", _raw_notice(), flags=re.M)
    for part in parts:
        title, _, text = part.partition("\n")
        if title.strip() == heading:
            return re.sub(r"\s+", " ", text)
    raise AssertionError(f"no '## {heading}' section in DEFAULT_NOTICE")


def test_the_notice_file_is_the_one_the_page_uses() -> None:
    source = NOTICE_FILE.read_text(encoding="utf-8")
    assert "export const DEFAULT_NOTICE_UPDATED = '" in source
    assert _raw_notice().startswith("## Who we are\n")


def test_the_built_in_text_is_what_a_super_admin_would_publish_unchanged() -> None:
    """The editor starts from this text: the server's cleaning must accept it and keep it as is
    (so the preview is what gets stored), and it must fit the 20,000 character limit."""
    raw = _raw_notice()
    assert clean_body(raw) == raw
    assert len(raw) <= PRIVACY_BODY_MAX_LENGTH


def test_the_app_email_record_period_is_the_outbox_retention_setting() -> None:
    days = AppConfig.model_fields["EMAIL_OUTBOX_RETENTION_DAYS"].default
    notice = _notice()
    assert (
        f"Our app deletes its own record of the emails it sends you after {days} days. "
        "Copies kept in the sending mailbox follow the University's email rules."
    ) in notice
    assert "Copies of the emails we send you are deleted" not in notice


def test_personal_data_is_deleted_after_the_retention_job_s_period() -> None:
    notice = _notice()
    months = f"{RETENTION_MONTHS} months"
    assert f"are deleted {months} after your access ends" in notice
    assert f"deleted {months} after your last upload or rejection" in notice


def test_everyone_renews_on_the_default_validity() -> None:
    months = SETTINGS_DEFAULTS["verification_validity_months"]
    assert f"Everyone has their ID checked again every {months} months" in _notice()


def test_no_phone_number_or_date_of_birth_is_stored() -> None:
    notice = _notice()
    assert "We do not collect your phone number, enrolment number or date of birth" in notice
    assert "We do not save it" in notice
    columns = {column.name for column in User.__table__.columns}
    assert not {c for c in columns if "phone" in c or "birth" in c or c == "dob"}


def test_there_is_no_section_for_minors() -> None:
    """21 Dec 2026: every user is over 18, so the under-18 section was removed."""
    notice = _notice().lower()
    for phrase in ("under 18", "under-18", "parent", "guardian", "minor"):
        assert phrase not in notice


def test_the_only_cookies_are_the_session_and_csrf_cookies() -> None:
    notice = _notice()
    assert (
        "The only cookies are the one that keeps you signed in and the one that protects your forms"
        in notice
    )
    assert (session_cookies.SESSION_COOKIE, session_cookies.CSRF_COOKIE) == (
        "__session",
        "csrf_token",
    )


def test_id_card_photos_are_used_only_to_verify_membership() -> None:
    collected = _section("What we collect and why")
    assert "Photos of the front and back of your Ahmedabad University ID card" in collected
    assert (
        "They are used only to verify that you are a current student, faculty or staff member of "
        "the University, and for no other purpose." in collected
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
    assert "you only see whether a time is available or booked, never who booked it" in notice


def test_the_bookings_line_says_whether_you_played_or_cancelled() -> None:
    # There is no no-show: a booking is either kept (played) or cancelled, by you or by staff.
    assert "whether you played or cancelled (and why)" in _notice()


def test_booking_records_say_who_booked_each_court_and_when() -> None:
    """The "Booking records" section (21 Dec 2026) matches what a booking row holds and what the
    built-in rules tell students when they agree."""
    records = _section("Booking records")
    assert "we keep a record of who booked each court and for which hour" in records
    assert "the Sports Office may use these records" in records
    columns = {column.name for column in Booking.__table__.columns}
    assert {"user_id", "venue_id", "start_time", "end_time"} <= columns
    rules = " ".join(TERMS_RULES)
    assert "The app records who booked each court and when" in rules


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


def test_the_contacts_are_the_university_s_real_ones() -> None:
    contact = _section("Contact and complaints")
    assert SPORTS_OFFICE_EMAIL in contact
    assert f"call the University Centre Help Desk on {HELP_DESK_PHONE}" in contact
    choices = _section("Your choices")
    assert f"write to {SPORTS_OFFICE_EMAIL}" in choices
    # Every email in the notice is the Sports Office's: no placeholder or personal address.
    assert set(re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", _notice())) == {SPORTS_OFFICE_EMAIL}


@pytest.mark.parametrize("placeholder", ["TO_CONFIRM", "TODO", "TBD", "example.com", "XXX"])
def test_the_notice_has_no_placeholders(placeholder: str) -> None:
    assert placeholder not in _raw_notice()


def test_the_university_is_never_called_au() -> None:
    """Owner rule (22 Dec 2026): it is always "Ahmedabad University", never "AU"."""
    assert re.search(r"\bAU\b", _raw_notice()) is None
