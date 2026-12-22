"""``GET /me`` response body (api-design.md "Health & Auth"), also the ``POST /auth/google`` body.

Every key is always present; a value that does not apply is ``null``.
``tests/unit/test_me_schema.py`` pins the keys and checks the api-design.md example against these
models. The frontend mirror, the ``Me`` type in ``frontend/src/lib/api/types.ts``, is not checked
automatically: a key change updates the models, api-design.md, that type and the test in the same
PR. Built by ``app.services.me.build_me_response``.

No ID card paths, ever: the client only learns ``onboarding_complete``. No programme or
admission or graduation year either: they are no longer collected (migration 0025).
"""

import uuid
from datetime import date, datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from app.auth.permissions import Permission
from app.models.enums import QuotaScope, RejectionCode, Role, VerificationStatus

__all__ = [
    "HHMM_PATTERN",
    "HhMm",
    "MeRejection",
    "MeResponse",
    "MeSettings",
    "MeTerms",
]

HHMM_PATTERN = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"
HhMm = Annotated[str, Field(pattern=HHMM_PATTERN, examples=["08:00"])]
"""A wall-clock time in IST as ``"HH:MM"`` (24-hour)."""


class _ResponseModel(BaseModel):
    """Response bodies are built by the server only: unknown fields are a bug, not input."""

    model_config = ConfigDict(extra="forbid")


class MeRejection(_ResponseModel):
    """Why the student's ID photos were not accepted ("Photos not accepted", S11).

    Plain text written by staff: render it as text, never HTML. Never says who rejected.
    """

    reason_code: RejectionCode
    message: str
    # ISO 8601 in IST, e.g. "2026-12-11T15:02:00+05:30".
    rejected_at: datetime | None
    # Whether the student may send new photos themselves (decision H16); false: "visit the
    # sports office", and POST /me/onboarding refuses new photos.
    allow_reupload: bool


class MeTerms(_ResponseModel):
    """The student's acceptance of the terms and conditions (#150, G27; ``GET /terms``).

    ``must_accept`` says whether the student must accept ``current_version`` (``POST /me/terms``)
    before they send ID photos (``POST /me/onboarding``) or book (``POST /bookings``; both
    ``403 TERMS_NOT_ACCEPTED`` until then). It is true when they have not accepted the current
    version (never, or the rules changed: whatever their status) and, for a student who has not
    sent photos yet, a rejected one and an expired one, also when their acceptance is older than
    their last upload, approval or rejection: the rules are accepted again every time photos are
    sent, including at a renewal (``app.services.terms.terms_acceptance_due``, 18 Dec 2026). An
    approved or waiting student who accepted the current version is not asked again, and approval
    does not clear the acceptance. For staff booking for themselves (ADR-017) it is true only
    while they have not accepted the current version.

    The privacy notice is agreed to on the same step (product owner, 22 Dec 2026, amending
    ADR-019): ``must_accept`` is also true while ``privacy_accepted_version`` is not
    ``privacy_current_version`` (never agreed, or a Super admin published a new notice since),
    whatever the status. ``POST /me/terms`` sends ``privacy_current_version`` back as
    ``privacy_version``.
    """

    current_version: str
    # Null until the student first accepts (and for rows from before migration 0017).
    accepted_version: str | None
    # ISO 8601 in IST, e.g. "2026-12-14T11:00:00+05:30".
    accepted_at: datetime | None
    # The privacy notice version everyone agrees to now (``GET /privacy`` version: a published
    # date, or "built-in" before the first publication).
    privacy_current_version: str
    # Null until the user first agrees (and for rows from before migration 0028).
    privacy_accepted_version: str | None
    privacy_accepted_at: datetime | None
    must_accept: bool


class MeSettings(_ResponseModel):
    """The ``system_settings`` values the student and staff screens need, read on every request.

    The api-design.md fields, including ``max_block_series_days`` (Block courts, for Admins who
    cannot read ``GET /admin/settings``), plus ``default_daily_quota`` (Profile & rules, S12),
    ``walk_in_cutoff_mins`` (Profile & rules and the confirm sheet),
    and ``verification_validity_months`` (the "renew every 6 months" copy on Profile and
    re-verify). The terms and conditions are not a setting: ``GET /terms``.
    """

    opening_time: HhMm
    closing_time: HhMm
    slot_duration_mins: int
    block_granularity_mins: int
    max_block_series_days: int
    quota_scope: QuotaScope
    # null = unlimited.
    max_courts_per_day: int | None
    enable_self_cancellation: bool
    # 0 = any time before the start.
    self_cancel_cutoff_mins: int
    # 0 = same day only.
    advance_booking_days: int
    default_daily_quota: int
    walk_in_cutoff_mins: int
    # Everyone renews their ID check every this many months (ADR-012; 6 by default).
    verification_validity_months: int


class MeResponse(_ResponseModel):
    """The signed-in user: who they are, where the app routes them and what it may show.

    ``verification_status`` is the *effective* status (``app.services.verification``): an
    ``APPROVED`` student past ``verified_until`` reads ``EXPIRED`` before the nightly sweep runs.
    ``id_card_uploaded_at`` and ``rejection`` are student fields, always ``null`` for staff;
    ``terms`` is also set for staff who book for themselves (ADR-017).
    """

    id: uuid.UUID
    email: str
    # From Google at first sign-in (name, given + family name, or the email's local part); null
    # only for a staff row added on Staff & roles that has not signed in yet.
    full_name: str | None
    role: Role
    verification_status: VerificationStatus
    # A calendar date in IST; always null for staff (they never expire).
    verified_until: date | None
    # Always true for staff (they never onboard).
    onboarding_complete: bool
    # When both ID photos were last sent (ISO 8601, IST; S04 "Sent"); null until then and for staff.
    id_card_uploaded_at: datetime | None
    # Set only while the student is REVOKED (S11); null otherwise and for staff.
    rejection: MeRejection | None
    # Re-verify page (S13): the date access ended (= verified_until) while the effective status is
    # EXPIRED, else null; always null for staff.
    expired_on: date | None
    # Bookings cancelled as VERIFICATION_EXPIRED and dated after expired_on; 0 when not expired.
    cancelled_after_expiry_count: int
    # Students (#150), and staff who may book for themselves (ADR-017, 19 Dec 2026: they accept
    # the rules before booking); null for a personal-account Super admin, who does not book.
    terms: MeTerms | None
    # Whether this account may book courts for itself today: an approved, onboarded, unexpired
    # student, or staff with an @ahduni.edu.in account (ADR-017). Accepting the current rules is
    # separate (terms.must_accept). A UI hint; POST /bookings checks again.
    can_book: bool
    # Staff: the effective permissions, sorted. Students: []. A UI hint only; every endpoint
    # still checks on the server.
    permissions: list[Permission]
    settings: MeSettings
