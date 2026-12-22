"""Students and staff in one table (database.md ``users``; ADR-003, ADR-009)."""

import uuid
from datetime import date, datetime
from typing import Final

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship, validates

import app.models.program  # noqa: F401  (registers programs for the users.program_id FK)
from app.db.base import Base, CreatedAt, UUIDPrimaryKey, enum_column
from app.models.enums import STAFF_ROLES, RejectionCode, Role, VerificationStatus
from app.storage.id_cards import ID_CARD_PATH_PATTERN


def normalize_email(email: str) -> str:
    """An email as ``users.email`` stores it: stripped and lowercase (``ck_users_email_lowercase``).

    The ORM applies it through ``User._normalize_email``; Core statements, which skip
    ``@validates``, call it themselves (``app/repositories/users.py``).
    """
    return email.strip().lower()


# The domain of the email an anonymised account keeps (#151, G29). Reserved by RFC 2606, so a
# tombstone can never receive mail, and it is not @ahduni.edu.in, so nobody can sign in with it.
TOMBSTONE_DOMAIN: Final = "deleted.invalid"


def tombstone_email(user_id: uuid.UUID) -> str:
    """``deleted-<id as 32 hex digits>@deleted.invalid``: unique per row, lowercase.

    The SQL function ``anonymise_student_identity()`` (its migration is
    ``alembic/versions/*_anonymise_student_identity.py``) builds the same address.
    """
    return f"deleted-{user_id.hex}@{TOMBSTONE_DOMAIN}"


def is_tombstone_email(email: str | None) -> bool:
    """True for the address of an account whose personal data was deleted (#151)."""
    return email is not None and email.endswith(f"@{TOMBSTONE_DOMAIN}")


class User(UUIDPrimaryKey, CreatedAt, Base):
    """A student or a staff member, identified by lowercase AU email.

    Role and verification status are read from this row on every request, never from the JWT.
    Staff rows are always ``APPROVED`` with no ``verified_until``; promoting a student must set
    both in the same UPDATE, and removing staff sets ``role = 'student'``,
    ``verification_status = 'PENDING'`` (database.md).

    ID card photos live on the private storage volume; the row keeps only their relative paths
    (``app/storage/id_cards.py``). They are stored, replaced and deleted as a pair, and only with
    recorded consent (ADR-006).
    """

    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("email", name="uq_users_email"),
        # CHECK names get the "ck_users_" prefix from the naming convention.
        CheckConstraint(
            "role IN ('student', 'super_admin', 'admin')",
            name="role",
        ),
        CheckConstraint(
            "verification_status IN ('PENDING', 'APPROVED', 'REVOKED', 'EXPIRED')",
            name="verification_status",
        ),
        # An approved student always has an expiry date; staff are exempt and never expire.
        CheckConstraint(
            "role <> 'student' OR verification_status <> 'APPROVED' OR verified_until IS NOT NULL",
            name="approved_student_has_expiry",
        ),
        CheckConstraint(
            "role = 'student' OR (verification_status = 'APPROVED' AND verified_until IS NULL)",
            name="staff_always_approved",
        ),
        CheckConstraint("email = lower(email)", name="email_lowercase"),
        CheckConstraint(
            "rejection_code IS NULL OR rejection_code IN "
            "('PHOTO_UNCLEAR', 'NOT_AU_ID', 'NAME_MISMATCH', 'OTHER')",
            name="rejection_code",
        ),
        # ID card photos are uploaded, replaced and deleted as a pair, never without consent.
        CheckConstraint(
            "(id_card_front_path IS NULL) = (id_card_back_path IS NULL)",
            name="id_card_paths_together",
        ),
        CheckConstraint(
            "id_card_front_path IS NULL OR id_card_consent_at IS NOT NULL",
            name="id_card_requires_consent",
        ),
        # Relative, random, WebP only: no absolute paths and no "..".
        CheckConstraint(
            f"(id_card_front_path IS NULL OR id_card_front_path ~ '{ID_CARD_PATH_PATTERN}') "
            f"AND (id_card_back_path IS NULL OR id_card_back_path ~ '{ID_CARD_PATH_PATTERN}')",
            name="id_card_path_format",
        ),
        # Legacy (13 Dec 2026, no longer collected since migration 0025): never before the
        # admission year.
        CheckConstraint(
            "graduation_year IS NULL OR admission_year IS NULL "
            "OR graduation_year >= admission_year",
            name="graduation_after_admission",
        ),
        # The acceptance time and its version are written together or not at all.
        CheckConstraint(
            "(terms_accepted_at IS NULL) = (terms_version IS NULL)",
            name="terms_accepted_together",
        ),
        # The same for the privacy notice (migration 0028).
        CheckConstraint(
            "(privacy_accepted_at IS NULL) = (privacy_version IS NULL)",
            name="privacy_accepted_together",
        ),
        # Daily expiry jobs and the "IDs waiting" count.
        Index("idx_users_status_verified_until", "verification_status", "verified_until"),
        # Staff & roles list and the last-Super-admin check.
        Index("idx_users_staff", "role", postgresql_where=text("role <> 'student'")),
    )

    email: Mapped[str] = mapped_column(String(320))
    # From Google; NULL for a staff member added on Staff & roles until their first sign-in.
    full_name: Mapped[str | None] = mapped_column(String(200))
    # Legacy: programme and admission year are no longer collected (sports office, 14 Dec 2026).
    # Old values stay in the database but nothing writes or returns them since migration 0025.
    program_id: Mapped[int | None] = mapped_column(ForeignKey("programs.id", ondelete="RESTRICT"))
    admission_year: Mapped[int | None] = mapped_column(SmallInteger)
    # Legacy: asked at onboarding from 13 to 14 Dec 2026, not any more (migration 0025). Old
    # values stay; nothing writes or returns them, and they never moved verified_until (ADR-012).
    graduation_year: Mapped[int | None] = mapped_column(SmallInteger)
    # Paths relative to ID_CARD_STORAGE_DIR, e.g. "3f/3f9c...e1.webp". Required before a student
    # can be approved or book; NULL after a staff deletion until the student re-uploads.
    id_card_front_path: Mapped[str | None] = mapped_column(Text)
    id_card_back_path: Mapped[str | None] = mapped_column(Text)
    # Last successful upload of both photos.
    id_card_uploaded_at: Mapped[datetime | None]
    # When the student ticked the storage consent (DPDP Act).
    id_card_consent_at: Mapped[datetime | None]
    # When the student last accepted the terms and conditions, and which version (#150). Set
    # together by POST /me/terms before the ID photos are sent (every upload, rejection re-upload
    # and renewal: ADR-014, sports office 18 Dec 2026), never cleared by an approval; a new terms
    # version makes it stale (app.services.terms). Staff set it the same way before they book
    # courts for themselves (ADR-017); NULL for staff who never have.
    terms_accepted_at: Mapped[datetime | None]
    terms_version: Mapped[str | None] = mapped_column(String(20))
    # When the user last agreed to the privacy notice, and which version (``privacy_versions``, or
    # ``built-in`` before the first publication). Product owner, 22 Dec 2026 (amends ADR-019):
    # stamped by the same POST /me/terms step as the terms, so a new notice asks everyone again
    # before their next booking or photo upload. NULL for rows from before migration 0028.
    privacy_accepted_at: Mapped[datetime | None]
    privacy_version: Mapped[str | None] = mapped_column(String(20))
    role: Mapped[Role] = mapped_column(
        enum_column(Role, 20),
        default=Role.STUDENT,
        server_default=text("'student'"),
    )
    verification_status: Mapped[VerificationStatus] = mapped_column(
        enum_column(VerificationStatus, 10),
        default=VerificationStatus.PENDING,
        server_default=text("'PENDING'"),
    )
    # Required for APPROVED students, NULL for staff (see the CHECKs above).
    verified_until: Mapped[date | None]
    expiry_reminder_sent_at: Mapped[datetime | None]
    approved_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    approved_at: Mapped[datetime | None]
    # Last ID-card rejection, shown to the student on /rejected and in the email. The message is
    # required for OTHER and 5-300 characters, checked by the API (#40); it is plain text.
    rejection_code: Mapped[RejectionCode | None] = mapped_column(enum_column(RejectionCode, 30))
    rejection_message: Mapped[str | None] = mapped_column(Text)
    rejected_at: Mapped[datetime | None]
    rejected_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Whether a REVOKED student may send new photos themselves (decision H16, 14 Dec 2026):
    # chosen when staff reject (default true) or stop access (default false); false means "visit
    # the sports office". Only read while REVOKED; approval sets it back to true.
    allow_reupload: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    # NULL = never signed in (e.g. a staff member added by email).
    last_sign_in_at: Mapped[datetime | None]

    approver: Mapped["User | None"] = relationship(
        foreign_keys="User.approved_by", remote_side="User.id"
    )
    rejecter: Mapped["User | None"] = relationship(
        foreign_keys="User.rejected_by", remote_side="User.id"
    )

    @property
    def is_staff(self) -> bool:
        """True for ``super_admin`` and ``admin``."""
        return self.role in STAFF_ROLES

    @property
    def is_student(self) -> bool:
        """True for the ``student`` role.

        A new, unflushed ``User`` built without ``role`` has ``None`` until the default is applied
        at flush, so ``None`` counts as ``student``.
        """
        return self.role is None or self.role == Role.STUDENT

    @property
    def is_anonymised(self) -> bool:
        """True once the retention job deleted this account's personal data (#151, G29).

        The row stays (bookings and audit rows point at it) with a tombstone email and no name;
        it can no longer be signed in to, and staff lists leave it out.
        """
        return is_tombstone_email(self.email)

    @property
    def has_id_card(self) -> bool:
        """True when both ID card photo paths are stored."""
        return self.id_card_front_path is not None and self.id_card_back_path is not None

    @property
    def onboarding_complete(self) -> bool:
        """``GET /me`` ``onboarding_complete``: always True for staff.

        A student is complete once the storage consent and both ID photos are stored (programme and
        admission year are no longer asked for, migration 0025).
        """
        if self.is_staff:
            return True
        return self.id_card_consent_at is not None and self.has_id_card

    @validates("email")
    def _normalize_email(self, _key: str, value: str) -> str:
        """Store emails stripped and lowercase, matching ``ck_users_email_lowercase``."""
        return normalize_email(value)
