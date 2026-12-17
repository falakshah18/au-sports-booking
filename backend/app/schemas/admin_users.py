"""ID checks bodies and responses: ``/admin/users`` and bulk approve (api-design.md).

Staff-only student PII. No ID card file paths, ever: photos are reached through the
``front_photo_url`` / ``back_photo_url`` links (#36). ``verification_status`` is the *effective*
status (an ``APPROVED`` student past ``verified_until`` reads ``EXPIRED``). Built by
``app.services.admin_users``.
"""

import re
import unicodedata
import uuid
from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.enums import RejectionCode, VerificationStatus
from app.schemas.me import MeRejection

__all__ = [
    "BULK_APPROVE_MAX_STUDENTS",
    "REASON_MAX_LENGTH",
    "REASON_MIN_LENGTH",
    "AdminStudent",
    "AdminStudentList",
    "ApproveStudentRequest",
    "BulkApproveRequest",
    "BulkApproveResult",
    "BulkApproveStudent",
    "BulkApprovedStudent",
    "BulkSkipReason",
    "BulkSkippedStudent",
    "ProposedUntilSource",
    "RejectStudentRequest",
    "StaffRef",
    "StatusChangeRequest",
    "StudentRejection",
    "UpdateVerificationRequest",
    "VerifiedUntilSource",
]


class _ResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProposedUntilSource(StrEnum):
    """Where ``proposed_verified_until`` comes from (booking-engine.md §5).

    Only the renewal period since ADR-012 (#148): programme length is never used.
    """

    VALIDITY_MONTHS = "validity_months"


class ApproveStudentRequest(_ResponseModel):
    """Body of ``PATCH /admin/users/{id}/status`` to approve (api-design.md "ID Checks").

    ``verified_until`` overrides the computed date (``null`` = use the computed one);
    ``expected_status`` makes a stale click a ``409`` (the queue always sends ``"PENDING"``).
    ``expected_id_card_uploaded_at`` is the ``id_card_uploaded_at`` of the photos the approver
    looked at: if the student has sent new photos since, the approval is ``409 ID_PHOTOS_CHANGED``
    (the ID checks page always sends it; it must carry a UTC offset).
    """

    status: Literal[VerificationStatus.APPROVED]
    verified_until: date | None = None
    expected_status: VerificationStatus | None = None
    expected_id_card_uploaded_at: AwareDatetime | None = None


BULK_APPROVE_MAX_STUDENTS = 100
"""The most students one ``POST /admin/users/bulk-approve`` may name (the most on one page)."""


class BulkApproveStudent(_ResponseModel):
    """One student picked on "Approve several at once" and the photos the approver looked at.

    ``expected_id_card_uploaded_at`` is the ``id_card_uploaded_at`` shown with those photos
    (decided 12 Dec 2026: an approval is always based on the photos actually seen), so it is
    required and must carry a UTC offset.
    """

    user_id: uuid.UUID
    expected_id_card_uploaded_at: AwareDatetime


class BulkApproveRequest(_ResponseModel):
    """Body of ``POST /admin/users/bulk-approve`` (api-design.md "ID Checks"; #41).

    1-100 students, each listed once (``422 VALIDATION_ERROR`` otherwise). ``verified_until``, if
    given, is used for everyone approved and follows the single-approval range (today to 10
    years ahead); ``null`` gives each of them approval date + 6 months (ADR-012).
    """

    students: list[BulkApproveStudent] = Field(min_length=1, max_length=BULK_APPROVE_MAX_STUDENTS)
    verified_until: date | None = None

    @field_validator("students")
    @classmethod
    def _each_student_once(cls, value: list[BulkApproveStudent]) -> list[BulkApproveStudent]:
        if len({student.user_id for student in value}) != len(value):
            raise ValueError("List each student only once.")
        return value


class BulkSkipReason(StrEnum):
    """Why a student in a bulk approval was left out. Only that student is skipped."""

    # Unknown id, or not a student (staff ids are not told apart from unknown ones).
    NOT_FOUND = "NOT_FOUND"
    # No longer waiting: someone else approved or rejected them, or they were never PENDING.
    NOT_PENDING = "NOT_PENDING"
    # Photos changed (new or deleted) since the approver looked: ``id_card_uploaded_at`` differs.
    PHOTOS_CHANGED = "PHOTOS_CHANGED"
    # Details or ID photos missing (not in the waiting queue).
    INCOMPLETE = "INCOMPLETE"


class VerifiedUntilSource(StrEnum):
    """Where an approved ``verified_until`` came from (also the audit row's ``details.source``)."""

    VALIDITY_MONTHS = "validity_months"
    MANUAL = "manual"


class BulkApprovedStudent(_ResponseModel):
    """A student the bulk approval approved, with the date they can book until."""

    id: uuid.UUID
    full_name: str | None
    verified_until: date
    source: VerifiedUntilSource


class BulkSkippedStudent(_ResponseModel):
    """A student the bulk approval left as they were, and why."""

    id: uuid.UUID
    reason: BulkSkipReason


class BulkApproveResult(_ResponseModel):
    """Response of ``POST /admin/users/bulk-approve``: partial success is normal.

    Every requested id is in exactly one of ``approved`` and ``skipped``, in request order.
    """

    approved: list[BulkApprovedStudent]
    skipped: list[BulkSkippedStudent]
    approved_count: int


REASON_MIN_LENGTH = 5
REASON_MAX_LENGTH = 300


# Control characters that separate words: each run becomes one space, as the preview shows it.
# U+2028 / U+2029 (line and paragraph separators) too: they break a line like a newline.
_LINE_BREAKS_AND_TABS = re.compile(r"[\t\n\x0b\x0c\r\x1c-\x1f\x85\u2028\u2029]+")

# Direction controls (embeddings, overrides, isolates) can make part of the text display
# backwards. A short plain-text message never needs them, so they are removed.
_DIRECTION_CONTROLS = re.compile(r"[\u202a-\u202e\u2066-\u2069]")

# Letters and marks that draw nothing: Hangul fillers, the braille blank and the combining
# grapheme joiner. With the format characters (category Cf: zero-width spaces and joiners, the
# BOM, soft hyphen ...) they are invisible. The frontend mirrors this set (verificationModel.ts).
BLANK_CHARACTERS = frozenset("\u034f\u115f\u1160\u2800\u3164\uffa0")


def _is_invisible(ch: str) -> bool:
    return unicodedata.category(ch) == "Cf" or ch in BLANK_CHARACTERS


def visible_length(value: str) -> int:
    """How many characters of ``value`` the student can see (spaces count, invisible ones don't).

    The 5-character minimum counts these, so a reason made only of zero-width characters is
    refused (decision of 13 Dec 2026).
    """
    return sum(1 for ch in value if not _is_invisible(ch))


def clean_reason(value: str) -> str:
    """Plain text for the student: each run of line breaks or tabs becomes one space, direction
    controls and other control characters are removed, then spaces and invisible characters are
    trimmed from both ends. Joiners inside the text are kept: Gujarati, Hindi and emoji need them.
    """
    spaced = _DIRECTION_CONTROLS.sub("", _LINE_BREAKS_AND_TABS.sub(" ", value))
    text = "".join(ch for ch in spaced if unicodedata.category(ch) != "Cc")
    start, end = 0, len(text)
    while start < end and (text[start].isspace() or _is_invisible(text[start])):
        start += 1
    while end > start and (text[end - 1].isspace() or _is_invisible(text[end - 1])):
        end -= 1
    return text[start:end]


def checked_reason(value: str) -> str:
    """The text a student reads as the reason, cleaned (``clean_reason``) and length-checked.

    Raises ``ValueError`` (a ``422 VALIDATION_ERROR`` in a request body) for a lone surrogate, for
    fewer than 5 visible characters or for more than 300 characters in all.
    """
    if any(unicodedata.category(ch) == "Cs" for ch in value):
        # A lone surrogate (a JSON "\ud800" escape) cannot be stored as UTF-8 text.
        raise ValueError("Write the message as plain text.")
    cleaned = clean_reason(value)
    if visible_length(cleaned) < REASON_MIN_LENGTH or len(cleaned) > REASON_MAX_LENGTH:
        raise ValueError(
            f"Write a message of {REASON_MIN_LENGTH} to {REASON_MAX_LENGTH} characters."
        )
    return cleaned


class RejectStudentRequest(_ResponseModel):
    """Body of ``PATCH /admin/users/{id}/status`` to reject an ID or stop access (api-design.md
    "ID Checks"; #40, #42).

    ``reason`` is the exact text the student reads, as ``clean_reason`` leaves it: at least 5
    characters the student can see (``visible_length``) and at most 300 in all. ``reason_code``
    defaults to ``OTHER``. ``reason`` is compulsory for every code, rejection and stop access alike
    (decision R1, 14 Dec 2026): the ID checks page sends the text it previewed (the code's
    suggested sentence or the staff member's own words). ``allow_reupload`` (a JSON boolean,
    decision H16): whether the student may send new photos themselves; ``null`` or left out means
    ``true`` for a rejection and ``false`` for stopping access.
    """

    status: Literal[VerificationStatus.REVOKED]
    reason_code: RejectionCode | None = None
    reason: str | None = None
    expected_status: VerificationStatus | None = None
    allow_reupload: Annotated[bool, Field(strict=True)] | None = None

    @field_validator("reason")
    @classmethod
    def _clean_reason(cls, value: str | None) -> str | None:
        return None if value is None else checked_reason(value)

    @model_validator(mode="after")
    def _a_reason_is_compulsory(self) -> Self:
        # R1 (14 Dec 2026): never optional, whatever the code; the page sends what it previewed.
        if self.reason is None:
            raise ValueError("Write the message the student will see.")
        return self


class UpdateVerificationRequest(_ResponseModel):
    """Body of ``PATCH /admin/users/{id}/verification`` (api-design.md "ID Checks"; #42).

    ``verified_until`` is required: the programme and the years are no longer collected or
    corrected (migration 0025). The service checks the date range.
    """

    verified_until: date


class BulkRejectRequest(_ResponseModel):
    """Body of ``POST /admin/users/bulk-reject`` (api-design.md "ID Checks"; ADR-014).

    1-100 waiting students, each listed once (``422 VALIDATION_ERROR`` otherwise), all rejected for
    the same ``reason_code`` and ``reason``, which follow the single rejection rules (``reason``
    compulsory, plain text of 5 visible to 300 characters; ``reason_code`` defaults to ``OTHER``;
    ``allow_reupload`` is a JSON boolean, ``null`` meaning ``true`` for a rejection).
    """

    students: list[BulkApproveStudent] = Field(min_length=1, max_length=BULK_APPROVE_MAX_STUDENTS)
    reason_code: RejectionCode | None = None
    reason: str
    allow_reupload: Annotated[bool, Field(strict=True)] | None = None

    @field_validator("students")
    @classmethod
    def _each_student_once(cls, value: list[BulkApproveStudent]) -> list[BulkApproveStudent]:
        if len({student.user_id for student in value}) != len(value):
            raise ValueError("List each student only once.")
        return value

    @field_validator("reason")
    @classmethod
    def _clean_reason(cls, value: str) -> str:
        return checked_reason(value)


class BulkRejectedStudent(_ResponseModel):
    """A student the bulk rejection rejected."""

    id: uuid.UUID
    full_name: str | None


class BulkRejectResult(_ResponseModel):
    """Response of ``POST /admin/users/bulk-reject``: partial success is normal.

    Every requested id is in exactly one of ``rejected`` and ``skipped``, in request order.
    """

    rejected: list[BulkRejectedStudent]
    skipped: list[BulkSkippedStudent]
    rejected_count: int


class StaffRef(_ResponseModel):
    """A staff member named on a student: who approved or rejected."""

    id: uuid.UUID
    full_name: str | None


StatusChangeRequest = Annotated[
    ApproveStudentRequest | RejectStudentRequest, Field(discriminator="status")
]
"""The body of ``PATCH /admin/users/{id}/status``, chosen by ``status``."""


class StudentRejection(MeRejection):
    """The ``/me`` rejection plus who rejected (staff may see it; students never do)."""

    rejected_by: StaffRef | None


class AdminStudent(_ResponseModel):
    """One student on the ID checks pages."""

    id: uuid.UUID
    email: str
    full_name: str | None
    verification_status: VerificationStatus
    verified_until: date | None
    # ISO 8601 in IST; null until the student sent both photos.
    id_card_uploaded_at: datetime | None
    has_front_photo: bool
    has_back_photo: bool
    # Authenticated image endpoints (#36); null when that photo is not on file.
    front_photo_url: str | None
    back_photo_url: str | None
    approved_at: datetime | None
    approved_by: StaffRef | None
    # Set only while the student is REVOKED.
    rejection: StudentRejection | None
    # Set only while PENDING after a rejection or stopped access (the student re-applied): that
    # earlier reason, read-only, for the approver ("Last time: ...", decision G16). Approving
    # clears it; the student never sees it.
    previous_rejection: StudentRejection | None
    # What approving now with no date would store: today (IST) + verification_validity_months
    # (``compute_verified_until``). Never null: the period always has a value (ADR-012).
    proposed_verified_until: date
    proposed_verified_until_source: ProposedUntilSource


class AdminStudentList(_ResponseModel):
    """A page of students plus the waiting-queue header numbers.

    ``waiting_count`` and ``oldest_waiting_since`` always describe the ``PENDING`` queue, whatever
    the filter.
    """

    items: list[AdminStudent]
    total: int
    page: int
    page_size: int
    waiting_count: int
    # ISO 8601 in IST; null when nobody waits.
    oldest_waiting_since: datetime | None
