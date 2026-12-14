"""Typed payloads of the four emails; ``enqueue_email`` and the renderers validate with these.

Shapes match what the producers store: ``enqueue_verification_approved`` and
``enqueue_verification_revoked`` (#76; approve, bulk approve, reject and revoke),
``enqueue_booking_cancelled`` (#57) and the daily expiry-reminder job (#80). Dates and datetimes
come back from JSONB as ISO strings; pydantic parses them, and datetimes are shown in IST.
"""

import uuid
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

from app.models.enums import RejectionCode
from app.schemas.admin_users import REASON_MIN_LENGTH, clean_reason, visible_length
from app.services.email.formatting import one_line
from app.services.notifications import CancellationCause, RevocationKind


class VerificationExpiringPayload(BaseModel):
    full_name: str | None = None
    verified_until: date
    days_left: int = Field(ge=0)
    # Defaults for already queued reminders from before the producer adds this field.
    renewal_months: int = Field(default=6, ge=1, le=60)


class CancelledBookingItem(BaseModel):
    booking_id: uuid.UUID
    sport_name: str
    venue_name: str
    start_time: datetime
    end_time: datetime


class BookingCancelledByAdminPayload(BaseModel):
    student_name: str
    cause: CancellationCause
    reason: str = Field(min_length=1, max_length=500)
    bookings: list[CancelledBookingItem] = Field(min_length=1)
    verified_until: date | None = None

    @model_validator(mode="after")
    def _shortened_verification_includes_new_end_date(self) -> "BookingCancelledByAdminPayload":
        if self.cause == CancellationCause.VERIFICATION_SHORTENED and self.verified_until is None:
            raise ValueError("A shortened verification cancellation requires its new end date.")
        return self


class VerificationApprovedPayload(BaseModel):
    """``VERIFICATION_APPROVED`` (#39, #41): the greeting and the date access lasts until.

    ``full_name`` must be present (a call site that forgets it fails) but may be ``null``: a
    student without a name is greeted "Hi there,".
    """

    model_config = ConfigDict(extra="forbid")

    full_name: str | None
    verified_until: date


REVOKED_REASON_MAX_LENGTH = 500


class VerificationRevokedPayload(BaseModel):
    """``VERIFICATION_REVOKED``: ID photos rejected (``id_rejected``, #40) or access stopped
    (``access_revoked``, #42).

    ``reason`` is the exact sentence the student sees on ``/rejected``. It is compulsory (R1):
    cleaned like the reject request (``clean_reason``), it must keep at least 5 characters the
    student can see and at most 500, so the email never quotes an empty or invisible reason.
    ``allow_reupload`` is the staff decision H16 (14 Dec 2026): may the student send new photos?
    Left out it follows the API defaults: yes after a rejection, no after access was stopped.
    """

    model_config = ConfigDict(extra="forbid")

    full_name: str | None
    reason: str
    reason_code: RejectionCode
    # A path inside the app, never a host: "//evil.example" or "@evil.example" would leave it.
    reupload_path: str = Field(pattern=r"^/[a-z0-9][a-z0-9/_-]*$", max_length=100)
    kind: RevocationKind = "id_rejected"
    allow_reupload: StrictBool | None = None

    @field_validator("reason")
    @classmethod
    def _a_real_reason(cls, value: str) -> str:
        # clean_reason misses the Unicode line and paragraph separators (U+2028, U+2029):
        # one_line folds every whitespace run, so the quote stays on one line in the text part.
        cleaned = one_line(clean_reason(value))
        if visible_length(cleaned) < REASON_MIN_LENGTH or len(cleaned) > REVOKED_REASON_MAX_LENGTH:
            raise ValueError("The reason must have 5 to 500 visible characters.")
        return cleaned

    @property
    def can_reupload(self) -> bool:
        """Whether the email offers new photos (H16) or sends the student to the office."""
        if self.allow_reupload is None:
            return self.kind == "id_rejected"
        return self.allow_reupload
