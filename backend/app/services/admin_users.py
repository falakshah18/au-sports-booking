"""ID checks: the student queue and one student's record (#38), approve (#39), reject (#40),
bulk approve (#41) and corrections, expiry changes and revocation (#42).

``get_student_detail`` returns the item to send back after an action, and
``build_student_item`` turns a student row already held (after locking and changing it) into the
same response. ``approve_locked_student`` / ``reject_locked_student`` change one locked student
and never commit; ``approve_student``, ``reject_student`` and ``bulk_approve_students`` own the
transaction and commit once at the end.
"""

import uuid
from collections.abc import Mapping, Sequence
from datetime import date, datetime
from types import MappingProxyType
from typing import Final

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, to_ist, today_ist
from app.db.errors import map_integrity_error
from app.models.booking import Booking
from app.models.enums import (
    AuditAction,
    AuditTarget,
    RejectionCode,
    VerificationStatus,
)
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import users as users_repo
from app.repositories.system_settings import get_system_settings
from app.repositories.users import StudentListStatus
from app.schemas.admin_users import (
    AdminStudent,
    AdminStudentList,
    BulkApprovedStudent,
    BulkApproveResult,
    BulkApproveStudent,
    BulkRejectedStudent,
    BulkRejectResult,
    BulkSkippedStudent,
    BulkSkipReason,
    StaffRef,
    StudentRejection,
    VerifiedUntilSource,
)
from app.services.audit import changed_fields, record_audit
from app.services.bookings import cancel_student_bookings
from app.services.notifications import (
    REUPLOAD_PATH,
    CancellationCause,
    enqueue_booking_cancelled,
    enqueue_verification_approved,
    enqueue_verification_revoked,
)
from app.services.terms import use_up_terms
from app.services.verification import (
    INVALID_STATUS_TRANSITION_MESSAGE,
    ResolvedVerifiedUntil,
    VerifiedUntilProposal,
    assert_transition,
    compute_verified_until,
    effective_status,
    rejection_message,
    resolve_verified_until,
    set_verified_until,
)

__all__ = [
    "REUPLOAD_PATH",
    "approve_locked_student",
    "approve_student",
    "build_student_item",
    "bulk_approve_students",
    "bulk_reject_students",
    "get_student_detail",
    "list_students",
    "reject_locked_student",
    "reject_student",
    "update_verification",
]

NOT_FOUND_MESSAGE = "We couldn't find that student."
EXPIRING_ONLY_WITH_APPROVED = "expiring_within_days can only be used with status=APPROVED."
SEARCH_TOO_SHORT = "Search needs at least 2 characters."
SEARCH_TOO_LONG = "Search can be at most 100 characters."
SEARCH_MAX_LENGTH = 100
SEARCH_BAD_CHARACTER = "Search can't contain that character."
PHOTOS_CHANGED_MESSAGE = (
    "This student has sent new photos since you opened them. Please look again."
)
REASON_REQUIRED_MESSAGE = "Write the message the student will see."
ONBOARDING_INCOMPLETE_MESSAGE = "This student hasn't sent their details and photos yet."
VERIFICATION_EXPIRED_BOOKING_REASON: Final = "VERIFICATION_EXPIRED"
"""``cancellation_reason`` of bookings cancelled because ``verified_until`` was shortened."""
ACCESS_REVOKED_BOOKING_REASON: Final = "Your access was stopped by the sports office."
"""``cancellation_reason`` (and email reason) of bookings cancelled by a revocation."""


def _staff_ref(user: User | None) -> StaffRef | None:
    return None if user is None else StaffRef(id=user.id, full_name=user.full_name)


def _photo_url(user: User, side: str, present: bool) -> str | None:
    return f"/api/v1/admin/users/{user.id}/id-card/{side}" if present else None


def _stored_rejection(student: User) -> StudentRejection:
    """The stored rejection or stopped access, as staff see it (with who did it)."""
    return StudentRejection(
        reason_code=student.rejection_code or RejectionCode.OTHER,
        message=rejection_message(student),
        rejected_at=to_ist(student.rejected_at) if student.rejected_at else None,
        rejected_by=_staff_ref(student.rejecter),
        allow_reupload=student.allow_reupload,
    )


def build_student_item(student: User, today: date, proposal: VerifiedUntilProposal) -> AdminStudent:
    """The response item for ``student``, whose approver and rejecter must be loaded.

    Uses the effective status on ``today`` (IST), so an approval past ``verified_until`` reads
    ``EXPIRED``. ``proposal`` (``compute_verified_until`` for ``today``) fills
    ``proposed_verified_until`` and its source, which are never null (ADR-012). ``rejection`` is
    set while ``REVOKED``; ``previous_rejection`` while ``PENDING`` with a rejection still stored
    (the student re-applied after a rejection or stopped access, decision G16).
    """
    status = effective_status(student, today)
    rejection: StudentRejection | None = None
    previous: StudentRejection | None = None
    rejected_before = student.rejection_code is not None or student.rejection_message is not None
    if status == VerificationStatus.REVOKED:
        rejection = _stored_rejection(student)
    elif status == VerificationStatus.PENDING and rejected_before:
        # A re-upload keeps the last rejection (G16): the approver sees it while re-checking.
        previous = _stored_rejection(student)
    has_front = student.id_card_front_path is not None
    has_back = student.id_card_back_path is not None
    return AdminStudent(
        id=student.id,
        email=student.email,
        full_name=student.full_name,
        verification_status=status,
        verified_until=student.verified_until,
        id_card_uploaded_at=(
            to_ist(student.id_card_uploaded_at) if student.id_card_uploaded_at else None
        ),
        has_front_photo=has_front,
        has_back_photo=has_back,
        front_photo_url=_photo_url(student, "front", has_front),
        back_photo_url=_photo_url(student, "back", has_back),
        approved_at=to_ist(student.approved_at) if student.approved_at else None,
        approved_by=_staff_ref(student.approver),
        rejection=rejection,
        previous_rejection=previous,
        proposed_verified_until=proposal.verified_until,
        proposed_verified_until_source=proposal.source,
    )


async def list_students(
    session: AsyncSession,
    *,
    status: StudentListStatus = StudentListStatus.PENDING,
    expiring_within_days: int | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = 25,
) -> AdminStudentList:
    """One page of the ID checks list plus the waiting-queue header (api-design.md "ID Checks").

    ``expiring_within_days`` is only valid with ``APPROVED`` (``422 VALIDATION_ERROR`` otherwise);
    ``q`` is trimmed, needs 2-100 characters and may not contain a NUL byte (also ``422``).
    ``waiting_count`` and ``oldest_waiting_since`` describe the ``PENDING`` queue whatever the
    filter. The router bounds ``page`` and ``page_size``.
    """
    if expiring_within_days is not None and status != StudentListStatus.APPROVED:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, EXPIRING_ONLY_WITH_APPROVED)
    term = q.strip() if q is not None else None
    if term is not None and len(term) < 2:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, SEARCH_TOO_SHORT)
    if term is not None and len(term) > SEARCH_MAX_LENGTH:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, SEARCH_TOO_LONG)
    if term is not None and "\x00" in term:
        # PostgreSQL text cannot hold NUL; the query would fail with a 500.
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, SEARCH_BAD_CHARACTER)
    today = today_ist()
    proposal = compute_verified_until(await get_system_settings(session), today)
    result = await users_repo.list_students(
        session,
        status=status,
        today=today,
        expiring_within_days=expiring_within_days,
        q=term,
        page=page,
        page_size=page_size,
    )
    queue = await users_repo.pending_queue(session)
    return AdminStudentList(
        items=[build_student_item(student, today, proposal) for student in result.students],
        total=result.total,
        page=page,
        page_size=page_size,
        waiting_count=queue.waiting_count,
        oldest_waiting_since=(
            to_ist(queue.oldest_waiting_since) if queue.oldest_waiting_since else None
        ),
    )


async def get_student_detail(session: AsyncSession, user_id: uuid.UUID) -> AdminStudent:
    """One student's record; ``404 NOT_FOUND`` for staff and unknown ids."""
    student = await users_repo.get_student(session, user_id)
    if student is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    today = today_ist()
    proposal = compute_verified_until(await get_system_settings(session), today)
    return build_student_item(student, today, proposal)


async def approve_locked_student(
    session: AsyncSession,
    *,
    actor: User,
    student: User,
    settings: SystemSettings,
    today: date,
    requested_until: date | None = None,
    expected_uploaded_at: datetime | None = None,
    batch_id: uuid.UUID | None = None,
) -> ResolvedVerifiedUntil:
    """Approve ``student``, who must already be locked ``FOR NO KEY UPDATE`` (and re-read).

    Checks the transition (``409 INVALID_STATUS_TRANSITION``; already ``APPROVED`` is refused
    too, a lapsed approval counts as ``EXPIRED``), that the photos are still the ones the approver
    saw when ``expected_uploaded_at`` is given (``409 ID_PHOTOS_CHANGED``; compared as instants,
    so any UTC offset works), complete onboarding including both ID photos
    (``400 INVALID_ONBOARDING``) and any typed ``requested_until`` (from today to 5 years ahead,
    else ``400 VERIFICATION_EXPIRY_REQUIRED``). Without a typed date the student gets ``today`` +
    ``verification_validity_months`` (ADR-012), so there is always one. Then sets the approval
    columns, clears the rejection and the reminder stamp, uses up the terms acceptance on file
    (``use_up_terms``: every approval or renewal asks the student to accept the current terms
    again before they can book, ADR-013), adds the ``ID_APPROVED`` audit row and the
    ``VERIFICATION_APPROVED`` email to ``session``, and returns the date stored and its source.
    Every check comes before the first write. Does not commit; the caller commits (or rolls
    everything back). Bulk approval (#41) calls it per student with the batch's ``batch_id`` (the
    audit row then also gets ``details.bulk = true`` and ``details.batch_id``) and lists a student
    refused with ``ID_PHOTOS_CHANGED`` or ``INVALID_ONBOARDING`` as skipped, so one student never
    blocks the rest of the batch.
    """
    current = effective_status(student, today)
    if current == VerificationStatus.APPROVED:
        raise ApiError(409, ErrorCode.INVALID_STATUS_TRANSITION, INVALID_STATUS_TRANSITION_MESSAGE)
    assert_transition(current, VerificationStatus.APPROVED)
    if expected_uploaded_at is not None and student.id_card_uploaded_at != expected_uploaded_at:
        raise ApiError(409, ErrorCode.ID_PHOTOS_CHANGED, PHOTOS_CHANGED_MESSAGE)
    if not student.onboarding_complete:
        raise ApiError(400, ErrorCode.INVALID_ONBOARDING, ONBOARDING_INCOMPLETE_MESSAGE)
    resolved = resolve_verified_until(
        requested_until, compute_verified_until(settings, today), today
    )
    before: dict[str, object] = {
        "verification_status": current,
        "verified_until": student.verified_until,
    }
    after: dict[str, object] = {
        "verification_status": VerificationStatus.APPROVED,
        "verified_until": resolved.verified_until,
    }
    if student.terms_version is not None:
        # Every approval uses up the acceptance on file: the student accepts again before booking.
        before["terms_version"] = student.terms_version
        after["terms_version"] = None
    use_up_terms(student)
    student.verification_status = VerificationStatus.APPROVED
    set_verified_until(student, resolved.verified_until)
    student.approved_by = actor.id
    student.approved_at = now_utc()
    student.rejection_code = None
    student.rejection_message = None
    student.rejected_at = None
    student.rejected_by = None
    student.allow_reupload = True
    await session.flush()
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.ID_APPROVED,
        target_type=AuditTarget.USER,
        target_id=student.id,
        before=before,
        after=after,
        extra=(
            {"source": resolved.source}
            if batch_id is None
            else {"source": resolved.source, "bulk": True, "batch_id": batch_id}
        ),
    )
    await enqueue_verification_approved(session, student, resolved.verified_until)
    return resolved


async def approve_student(
    session: AsyncSession,
    *,
    actor: User,
    user_id: uuid.UUID,
    verified_until: date | None = None,
    expected_status: VerificationStatus | None = None,
    expected_id_card_uploaded_at: datetime | None = None,
) -> AdminStudent:
    """Approve one student in one transaction and return the updated item (#39).

    Locks the student ``FOR NO KEY UPDATE`` (``404 NOT_FOUND`` for staff and unknown ids), refuses
    a stale ``expected_status`` (compared with the effective status) with
    ``409 INVALID_STATUS_TRANSITION``, then ``approve_locked_student``. Commits at the end; any
    error rolls the status change, audit row and email back together.
    """
    student = await users_repo.get_student_for_no_key_update(session, user_id)
    if student is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    today = today_ist()
    if expected_status is not None and expected_status != effective_status(student, today):
        raise ApiError(409, ErrorCode.INVALID_STATUS_TRANSITION, INVALID_STATUS_TRANSITION_MESSAGE)
    settings = await get_system_settings(session)
    await approve_locked_student(
        session,
        actor=actor,
        student=student,
        settings=settings,
        today=today,
        requested_until=verified_until,
        expected_uploaded_at=expected_id_card_uploaded_at,
    )
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc
    return await get_student_detail(session, user_id)


_BULK_SKIP_REASONS: Final[Mapping[ErrorCode, BulkSkipReason]] = MappingProxyType(
    {
        ErrorCode.ID_PHOTOS_CHANGED: BulkSkipReason.PHOTOS_CHANGED,
        ErrorCode.INVALID_ONBOARDING: BulkSkipReason.INCOMPLETE,
    }
)
"""``approve_locked_student`` refusals that skip one student of a batch instead of failing it."""


async def bulk_approve_students(
    session: AsyncSession,
    *,
    actor: User,
    students: Sequence[BulkApproveStudent],
    verified_until: date | None = None,
) -> BulkApproveResult:
    """Approve several waiting students in one transaction ("Approve several at once", #41).

    A typed ``verified_until`` (shared by everyone) is checked first: outside today..today + 5
    years the whole request is ``400 VERIFICATION_EXPIRY_REQUIRED`` and nothing changes. Then
    every named student is locked at once, ``ORDER BY id FOR NO KEY UPDATE``, and each is decided
    on their own, in request order: staff and unknown ids are skipped as ``NOT_FOUND``, anyone not
    ``PENDING`` (someone else acted, or a resend of the same batch) as ``NOT_PENDING``; the rest go
    through ``approve_locked_student`` exactly like a single approval, which skips a student with
    new photos as ``PHOTOS_CHANGED`` and one with missing details or photos as ``INCOMPLETE``.
    Each approved student gets their own ``ID_APPROVED`` audit row (``details.bulk = true`` and one
    ``details.batch_id`` for the whole request) and their own ``VERIFICATION_APPROVED`` email,
    which is only queued: the worker throttles sending. Commits once at the end.
    """
    today = today_ist()
    settings = await get_system_settings(session)
    if verified_until is not None:
        # The shared date applies to everyone: refuse a bad one before anyone is locked.
        resolve_verified_until(verified_until, compute_verified_until(settings, today), today)
    locked = await users_repo.lock_students_for_no_key_update(
        session, [entry.user_id for entry in students]
    )
    by_id = {student.id: student for student in locked}
    batch_id = uuid.uuid4()
    approved: list[BulkApprovedStudent] = []
    skipped: list[BulkSkippedStudent] = []
    for entry in students:
        student = by_id.get(entry.user_id)
        if student is None:
            skipped.append(BulkSkippedStudent(id=entry.user_id, reason=BulkSkipReason.NOT_FOUND))
            continue
        if effective_status(student, today) != VerificationStatus.PENDING:
            skipped.append(BulkSkippedStudent(id=student.id, reason=BulkSkipReason.NOT_PENDING))
            continue
        try:
            resolved = await approve_locked_student(
                session,
                actor=actor,
                student=student,
                settings=settings,
                today=today,
                requested_until=verified_until,
                expected_uploaded_at=entry.expected_id_card_uploaded_at,
                batch_id=batch_id,
            )
        except ApiError as exc:
            reason = _BULK_SKIP_REASONS.get(exc.error_code)
            if reason is None:
                raise
            skipped.append(BulkSkippedStudent(id=student.id, reason=reason))
            continue
        approved.append(
            BulkApprovedStudent(
                id=student.id,
                full_name=student.full_name,
                verified_until=resolved.verified_until,
                source=VerifiedUntilSource(resolved.source),
            )
        )
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc
    return BulkApproveResult(approved=approved, skipped=skipped, approved_count=len(approved))


async def reject_locked_student(
    session: AsyncSession,
    *,
    actor: User,
    student: User,
    today: date,
    reason_code: RejectionCode | None,
    reason: str | None,
    allow_reupload: bool | None = None,
    batch_id: uuid.UUID | None = None,
) -> None:
    """Reject a ``PENDING`` student, or stop an ``APPROVED`` / ``EXPIRED`` one's access (#40, #42).

    ``student`` must already be locked ``FOR NO KEY UPDATE`` (and re-read). Anyone ``REVOKED`` is
    refused (``409 INVALID_STATUS_TRANSITION``). A ``PENDING`` student is rejected only once they
    have sent their details and both photos (``400 INVALID_ONBOARDING``, as approve). The stored
    message is ``reason`` (already cleaned by the request schema), compulsory for every code and
    for stopping access alike (decision R1), else ``422 VALIDATION_ERROR``. ``allow_reupload``
    (decision H16) is stored as given, or ``True`` for a rejection and ``False`` for stopping
    access when ``None``. All checks come before any write. Sets the status and the rejection
    columns (photos are kept) and queues the ``VERIFICATION_REVOKED`` email (kind
    ``id_rejected`` or ``access_revoked``, through ``enqueue_verification_revoked``), plus the
    ``ID_REJECTED`` audit row for a rejection. Stopping access instead adds the
    ``ACCESS_REVOKED`` audit row (with ``details.cancelled_booking_ids``), cancels the student's
    ``CONFIRMED`` bookings that have not ended (``CANCELLED_BY_ADMIN``, reason
    ``ACCESS_REVOKED_BOOKING_REASON``, quota restored) and queues one
    ``BOOKING_CANCELLED_BY_ADMIN`` email for them. Bulk rejection passes the batch's ``batch_id``;
    the audit row then also gets ``details.bulk = true`` and ``details.batch_id``. Does not commit.
    """
    code = reason_code or RejectionCode.OTHER
    if reason is None:
        # R1: compulsory for every code (the schema refuses it first; other callers too).
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, REASON_REQUIRED_MESSAGE)
    message = reason
    current = effective_status(student, today)
    assert_transition(current, VerificationStatus.REVOKED)
    revoking = current != VerificationStatus.PENDING
    if not revoking and not student.onboarding_complete:
        # Not in the queue yet: there are no photos to reject (decision of 13 Dec 2026).
        raise ApiError(400, ErrorCode.INVALID_ONBOARDING, ONBOARDING_INCOMPLETE_MESSAGE)
    reupload = (not revoking) if allow_reupload is None else allow_reupload
    student.verification_status = VerificationStatus.REVOKED
    student.rejection_code = code
    student.rejection_message = message
    student.rejected_at = now_utc()
    student.rejected_by = actor.id
    student.allow_reupload = reupload
    await session.flush()
    cancelled: list[Booking] = []
    if revoking:
        cancelled = await cancel_student_bookings(
            session, student, after=now_utc(), reason=ACCESS_REVOKED_BOOKING_REASON
        )
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.ACCESS_REVOKED if revoking else AuditAction.ID_REJECTED,
        target_type=AuditTarget.USER,
        target_id=student.id,
        before={"verification_status": current},
        after={"verification_status": VerificationStatus.REVOKED},
        extra={
            "reason_code": code,
            "reason": message,
            "allow_reupload": reupload,
            **({} if batch_id is None else {"bulk": True, "batch_id": batch_id}),
            **({"cancelled_booking_ids": [str(b.id) for b in cancelled]} if revoking else {}),
        },
    )
    await enqueue_verification_revoked(
        session,
        student,
        reason=message,
        reason_code=code,
        kind="access_revoked" if revoking else "id_rejected",
        allow_reupload=reupload,
    )
    await enqueue_booking_cancelled(
        session, student, cancelled, ACCESS_REVOKED_BOOKING_REASON, CancellationCause.ACCESS_REVOKED
    )


async def reject_student(
    session: AsyncSession,
    *,
    actor: User,
    user_id: uuid.UUID,
    reason_code: RejectionCode | None = None,
    reason: str | None = None,
    expected_status: VerificationStatus | None = None,
    allow_reupload: bool | None = None,
) -> AdminStudent:
    """Reject one waiting student, or revoke an approved one, in one transaction (#40, #42).

    Locks the student ``FOR NO KEY UPDATE`` (``404 NOT_FOUND`` for staff and unknown ids), refuses
    a stale ``expected_status`` with ``409 INVALID_STATUS_TRANSITION``, then
    ``reject_locked_student``. Commits at the end; any error rolls the status change, audit row
    and email back together.
    """
    student = await users_repo.get_student_for_no_key_update(session, user_id)
    if student is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    today = today_ist()
    if expected_status is not None and expected_status != effective_status(student, today):
        raise ApiError(409, ErrorCode.INVALID_STATUS_TRANSITION, INVALID_STATUS_TRANSITION_MESSAGE)
    await reject_locked_student(
        session,
        actor=actor,
        student=student,
        today=today,
        reason_code=reason_code,
        reason=reason,
        allow_reupload=allow_reupload,
    )
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc
    return await get_student_detail(session, user_id)


async def bulk_reject_students(
    session: AsyncSession,
    *,
    actor: User,
    students: Sequence[BulkApproveStudent],
    reason_code: RejectionCode | None,
    reason: str,
    allow_reupload: bool | None = None,
) -> BulkRejectResult:
    """Reject several waiting students for one reason in one transaction (ADR-013).

    Every named student is locked at once, ``ORDER BY id FOR NO KEY UPDATE``, and each is decided
    on their own, in request order: staff and unknown ids are skipped as ``NOT_FOUND``, anyone not
    ``PENDING`` as ``NOT_PENDING``, anyone whose photos are not the ones the approver saw as
    ``PHOTOS_CHANGED``; the rest go through ``reject_locked_student`` exactly like a single
    rejection (a student without details or photos is skipped as ``INCOMPLETE``). Each rejected
    student gets their own ``ID_REJECTED`` audit row (``details.bulk = true`` and one
    ``details.batch_id`` for the whole request) and their own ``VERIFICATION_REVOKED`` email,
    which is only queued: the worker throttles sending. Commits once at the end.
    """
    today = today_ist()
    locked = await users_repo.lock_students_for_no_key_update(
        session, [entry.user_id for entry in students]
    )
    by_id = {student.id: student for student in locked}
    batch_id = uuid.uuid4()
    rejected: list[BulkRejectedStudent] = []
    skipped: list[BulkSkippedStudent] = []
    for entry in students:
        student = by_id.get(entry.user_id)
        if student is None:
            skipped.append(BulkSkippedStudent(id=entry.user_id, reason=BulkSkipReason.NOT_FOUND))
            continue
        if effective_status(student, today) != VerificationStatus.PENDING:
            skipped.append(BulkSkippedStudent(id=student.id, reason=BulkSkipReason.NOT_PENDING))
            continue
        if student.id_card_uploaded_at != entry.expected_id_card_uploaded_at:
            skipped.append(BulkSkippedStudent(id=student.id, reason=BulkSkipReason.PHOTOS_CHANGED))
            continue
        try:
            await reject_locked_student(
                session,
                actor=actor,
                student=student,
                today=today,
                reason_code=reason_code,
                reason=reason,
                allow_reupload=allow_reupload,
                batch_id=batch_id,
            )
        except ApiError as exc:
            if exc.error_code != ErrorCode.INVALID_ONBOARDING:
                raise
            skipped.append(BulkSkippedStudent(id=student.id, reason=BulkSkipReason.INCOMPLETE))
            continue
        rejected.append(BulkRejectedStudent(id=student.id, full_name=student.full_name))
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc
    return BulkRejectResult(rejected=rejected, skipped=skipped, rejected_count=len(rejected))


async def update_verification(
    session: AsyncSession,
    *,
    actor: User,
    user_id: uuid.UUID,
    verified_until: date | None = None,
) -> AdminStudent:
    """Set or move ``verified_until`` (#42).

    Locks the student ``FOR NO KEY UPDATE`` (``404 NOT_FOUND`` for staff and unknown ids). A given
    ``verified_until`` must be from today to 60 months ahead (``400 VERIFICATION_EXPIRY_REQUIRED``)
    and the student ``APPROVED`` or ``EXPIRED`` (``409 INVALID_STATUS_TRANSITION``). An ``EXPIRED``
    student given a date returns to ``APPROVED`` (approver and approval time unchanged), but only
    with both ID photos on file (``400 INVALID_ONBOARDING``); that renewal at the desk is an
    approval, so it uses up the terms acceptance on file like any other (ADR-013, ``use_up_terms``).
    A changed date clears ``expiry_reminder_sent_at``; an earlier one cancels the student's
    ``CONFIRMED`` bookings dated after it (reason ``VERIFICATION_EXPIRED``) and queues one email
    that names the new date; an ``EXPIRED`` student brought back gets the
    ``VERIFICATION_APPROVED`` email. One ``VERIFICATION_UPDATED`` audit row holds the before/after
    of what changed and ``details.cancelled_booking_ids``; nothing changed, no row. All checks
    come before the first write; commits once.
    """
    student = await users_repo.get_student_for_no_key_update(session, user_id)
    if student is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    today = today_ist()
    current = effective_status(student, today)
    new_until = student.verified_until
    new_status = student.verification_status
    renewal = False
    if verified_until is not None:
        settings = await get_system_settings(session)
        new_until = resolve_verified_until(
            verified_until, compute_verified_until(settings, today), today
        ).verified_until
        if current not in (VerificationStatus.APPROVED, VerificationStatus.EXPIRED):
            raise ApiError(
                409, ErrorCode.INVALID_STATUS_TRANSITION, INVALID_STATUS_TRANSITION_MESSAGE
            )
        if current == VerificationStatus.EXPIRED:
            assert_transition(current, VerificationStatus.APPROVED)
            if not student.onboarding_complete:
                raise ApiError(400, ErrorCode.INVALID_ONBOARDING, ONBOARDING_INCOMPLETE_MESSAGE)
            # "Extend access" is a renewal at the desk: an approval, so the student accepts the
            # terms again before booking (ADR-013).
            new_status = VerificationStatus.APPROVED
            renewal = True
    old_until = student.verified_until
    before = {
        "verified_until": old_until,
        "verification_status": student.verification_status,
        "terms_version": student.terms_version,
    }
    after = {
        "verified_until": new_until,
        "verification_status": new_status,
        "terms_version": None if renewal else student.terms_version,
    }
    if renewal:
        use_up_terms(student)
    set_verified_until(student, new_until)  # a changed date clears the reminder stamp (#80)
    student.verification_status = new_status
    await session.flush()
    cancelled: list[Booking] = []
    if new_until is not None and old_until is not None and new_until < old_until:
        cancelled = await cancel_student_bookings(
            session,
            student,
            after=now_utc(),
            reason=VERIFICATION_EXPIRED_BOOKING_REASON,
            dated_after=new_until,
        )
    old_fields, new_fields = changed_fields(before, after)
    if new_fields or old_fields:
        await record_audit(
            session,
            actor=actor,
            action=AuditAction.VERIFICATION_UPDATED,
            target_type=AuditTarget.USER,
            target_id=student.id,
            before=old_fields,
            after=new_fields,
            extra={"cancelled_booking_ids": [str(b.id) for b in cancelled]},
        )
    await enqueue_booking_cancelled(
        session,
        student,
        cancelled,
        VERIFICATION_EXPIRED_BOOKING_REASON,
        CancellationCause.VERIFICATION_SHORTENED,
        verified_until=new_until,
    )
    if renewal and new_until is not None:
        # Back to APPROVED: the same "You can book" email as an approval (#76).
        await enqueue_verification_approved(session, student, new_until)
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc
    return await get_student_detail(session, user_id)
