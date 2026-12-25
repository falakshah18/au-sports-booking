"""Write and read ``audit_logs`` rows (logging.md).

Writing flushes only: the calling service commits. ``add_audit_log()`` is the only code that
creates ``AuditLog`` rows (``record_audit()`` in ``app/services/audit.py`` wraps it); a unit test
checks that. Reading is the Activity log (``list_audit_logs()``, #71) and its download
(``count_audit_logs()`` and ``stream_audit_logs()``, the same filters and order); the labels of the
targets it shows come from ``app/repositories/audit_targets.py``.
"""

import uuid
from collections.abc import AsyncGenerator, Callable, Collection, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final

from sqlalchemy import (
    ColumnElement,
    Select,
    String,
    and_,
    case,
    cast,
    func,
    not_,
    or_,
    select,
    tuple_,
)
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import QueryableAttribute, aliased

from app.db.jsonb import JSONValue, to_jsonb_object
from app.models.admin_block import AdminBlock
from app.models.audit_log import AuditLog
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget, Role
from app.models.program import Program
from app.models.sport import Sport, Venue
from app.models.user import User
from app.repositories.users import LIKE_ESCAPE, escape_like

# Rows fetched per server-side cursor batch by stream_audit_logs().
STREAM_BATCH = 500

# Audit rows can never be changed or deleted, so keys that name a secret or an ID photo path are
# refused outright (matched case-insensitively, at any depth).
FORBIDDEN_KEY_PARTS = ("password", "secret", "token", "cookie", "csrf", "jwt", "authorization")
FORBIDDEN_KEYS = frozenset({"id_card_front_path", "id_card_back_path"})


def _reject_sensitive_keys(value: JSONValue) -> None:
    """Raise ``ValueError`` if any object key in ``value`` names a secret or an ID photo path."""
    if isinstance(value, dict):
        for key, item in value.items():
            lowered = key.lower()
            if lowered in FORBIDDEN_KEYS or any(part in lowered for part in FORBIDDEN_KEY_PARTS):
                # The key is safe to name; its value is never echoed.
                raise ValueError(
                    f"Audit details must not include {key!r}: secrets and ID photo paths are "
                    "never written to audit_logs."
                )
            _reject_sensitive_keys(item)
    elif isinstance(value, list):
        for item in value:
            _reject_sensitive_keys(item)


def build_audit_details(
    *,
    before: Mapping[str, object] | None = None,
    after: Mapping[str, object] | None = None,
    **extra: object,
) -> dict[str, JSONValue]:
    """Return ``{"before": ..., "after": ..., **extra}`` as JSON; ``None`` before/after is left out.

    Dates, datetimes (as IST), UUIDs and enum members become JSON strings. Raises ``ValueError``
    if a key anywhere names a secret (password, secret, token, cookie, csrf, jwt, authorization)
    or an ID photo path.
    """
    details: dict[str, object] = {}
    if before is not None:
        details["before"] = before
    if after is not None:
        details["after"] = after
    details.update(extra)
    result = to_jsonb_object(details)
    _reject_sensitive_keys(result)
    return result


async def add_audit_log(
    session: AsyncSession,
    *,
    actor_id: uuid.UUID | None,
    actor_role: Role | None = None,
    action: AuditAction,
    target_type: AuditTarget,
    target_id: str | int | uuid.UUID,
    before: Mapping[str, object] | None = None,
    after: Mapping[str, object] | None = None,
    **extra: object,
) -> AuditLog:
    """Add an audit row for a staff mutation to the caller's transaction and flush it.

    ``actor_id=None`` records a system action (CLI, worker). ``actor_role`` is the role the actor
    acted with (decision G32, #146); it is stored so a later role change does not rewrite
    history. A system action has no role: ``actor_role`` without ``actor_id`` raises
    ``ValueError`` (the database's ``ck_audit_logs_actor_role_needs_actor`` refuses it too), as
    does a value that is not a ``Role``.

    Call it in the same transaction as the change, so both commit or neither does. ``before`` and
    ``after`` hold only the changed fields; ``extra`` adds context such as ``reason`` or
    ``effective_at``. Rows are append-only, so never pass ID photo paths, tokens, cookies or
    whole user rows; keys that name a secret or an ID photo path raise ``ValueError`` before
    anything is added to the session.
    """
    if actor_role is not None and actor_id is None:
        raise ValueError("Audit actor_role needs an actor: a system action has no role.")
    role = Role(actor_role).value if actor_role is not None else None
    details = build_audit_details(before=before, after=after, **extra)
    if action == AuditAction.STAFF_ADDED and before is None:
        # #68 distinguishes a new invitation (explicit null) from a promotion.
        details["before"] = None
    row = AuditLog(
        actor_id=actor_id,
        actor_role=role,
        action_type=AuditAction(action).value,
        target_type=AuditTarget(target_type).value,
        target_id=str(target_id),
        details=details,
    )
    session.add(row)
    await session.flush()
    return row


# --- Activity log (GET /admin/audit-logs) ------------------------------------------------------


@dataclass(frozen=True, slots=True)
class AuditLogFilters:
    """Filters of the Activity log; ``None`` means "any".

    ``created_from`` is inclusive and ``created_before`` exclusive (the service turns IST dates
    into these). ``created_through`` is the inclusive upper bound for Python's maximum date.
    ``q`` is already trimmed; ``q_matches_settings`` says whether it also matches the label of the
    ``system_settings`` target, which is fixed text rather than a column.
    """

    actor_id: uuid.UUID | None = None
    # Any of these (decision G33: repeated ``action_type``); empty or None means any action.
    action_types: tuple[str, ...] | None = None
    target_type: str | None = None
    target_id: str | None = None
    created_from: datetime | None = None
    created_before: datetime | None = None
    created_through: datetime | None = None
    q: str | None = None
    q_matches_settings: bool = False


@dataclass(frozen=True, slots=True)
class AuditLogRow:
    """One Activity log row with its actor's current name, email and role (``None`` for a system
    action)."""

    log: AuditLog
    actor_name: str | None
    actor_email: str | None
    # The role stored on the row, else the actor's current role (rows from before #146).
    actor_role: Role | None


@dataclass(frozen=True, slots=True)
class AuditLogPage:
    rows: list[AuditLogRow]
    total: int


def _ids_as_text(column: Any) -> ColumnElement[str]:
    # target_id is VARCHAR; ids are compared in their text form (str(uuid) / str(int)).
    return cast(column, String)


# Every character Python's ``str.strip()`` removes (``str.isspace()``; none is above U+3000).
_PY_WHITESPACE: Final = "".join(char for char in map(chr, range(0x3001)) if char.isspace())


def _stored_text(details: Any, *path: str) -> ColumnElement[str | None]:
    """The name or label stored at ``details`` ``path``, read exactly as the line reads it.

    ``audit_summaries._text`` and ``activity_log._stored_label`` take a value only if it is a
    string that is not blank once stripped, and show it stripped. So here: a JSON string only
    (``->>`` alone would turn 123, ``true`` or an object into text), trimmed of the whitespace
    Python strips (U+3000 and tabs too, not only spaces), and NULL when nothing is left. One
    rule for every stored name and label (review of #354, round 5).
    """
    node: Any = details
    for key in path:
        node = node[key]
    text = func.btrim(node.astext, _PY_WHITESPACE)
    return case((func.jsonb_typeof(node) == "string", func.nullif(text, "")), else_=None)


# Sport actions whose line names the sport as it was (SAD-09, audit_summaries._sport_name).
_NAMED_SPORT_ACTIONS = (AuditAction.SPORT_CREATED.value, AuditAction.SPORT_UPDATED.value)


# ``column ILIKE '%q%'`` with q escaped (built in ``_q_condition``).
type _Like = Callable[[QueryableAttribute[Any] | ColumnElement[Any]], ColumnElement[bool]]


def _sport_condition(like: _Like) -> ColumnElement[bool]:
    """Sport rows whose line shows a name containing ``q``.

    The line (audit_summaries._sport_name) shows the name the row stored: ``after.name`` (an
    added sport, a rename's new name), else ``details.sport_name``; a rename also shows its old
    ``before.name``. Only a row that stored no name, and no label, shows today's name. Before
    round 4 of the #354 review search matched today's name alone, so after a rename it missed
    the lines that show the old name and returned lines that don't show the new one.

    Every stored value is read with ``_stored_text``, as the line reads it. Each name is
    matched on its own; whether the others are missing is checked only once one matched.
    """
    new_name = _stored_text(AuditLog.details, "after", "name")
    old_name = _stored_text(AuditLog.details, "before", "name")
    stored = _stored_text(AuditLog.details, "sport_name")
    label = _stored_text(AuditLog.details, "target_label")
    today = AuditLog.target_id.in_(select(_ids_as_text(Sport.id)).where(like(Sport.name)))
    named = AuditLog.action_type.in_(_NAMED_SPORT_ACTIONS)
    return and_(
        AuditLog.target_type == AuditTarget.SPORT.value,
        or_(
            and_(
                named,
                or_(
                    like(new_name),
                    and_(like(stored), new_name.is_(None)),
                    # Only a changed sport's line has a rename clause (audit_summaries).
                    and_(
                        AuditLog.action_type == AuditAction.SPORT_UPDATED.value,
                        like(old_name),
                        new_name.is_not(None),
                    ),
                    and_(today, new_name.is_(None), stored.is_(None), label.is_(None)),
                ),
            ),
            # Actions this code doesn't name the sport in (rows from newer code): as before.
            and_(not_(named), today),
        ),
    )


def _q_condition(q: str, *, matches_settings: bool) -> ColumnElement[bool]:
    """Rows whose actor, stored label or target's name as shown contains ``q`` (any case).

    ``q`` becomes a bound parameter matched literally (``%`` and ``_`` escaped), never part of
    the SQL text. Each name list is an uncorrelated subquery evaluated once per statement, so
    the per-row work is a hashed id lookup rather than an ``ILIKE`` on joined columns; a sport
    row also matches the names stored in its own ``details`` (``_sport_condition``).
    """
    pattern = f"%{escape_like(q)}%"

    def like(column: QueryableAttribute[Any] | ColumnElement[Any]) -> ColumnElement[bool]:
        return column.ilike(pattern, escape=LIKE_ESCAPE)

    def target_in(target: AuditTarget, ids: Select[str]) -> ColumnElement[bool]:
        return and_(AuditLog.target_type == target.value, AuditLog.target_id.in_(ids))

    # People whose name or email matches: actors, user targets and the students of bookings.
    people = select(User.id).where(or_(like(User.full_name), like(User.email))).cte("q_people")
    court_or_sport = or_(like(Venue.name), like(Sport.name))
    conditions = [
        AuditLog.actor_id.in_(select(people.c.id)),
        like(_stored_text(AuditLog.details, "target_label")),
        target_in(AuditTarget.USER, select(_ids_as_text(people.c.id))),
        target_in(
            AuditTarget.BOOKING,
            select(_ids_as_text(Booking.id)).where(Booking.user_id.in_(select(people.c.id))),
        ),
        target_in(
            AuditTarget.VENUE,
            select(_ids_as_text(Venue.id))
            .join(Sport, Sport.id == Venue.sport_id)
            .where(court_or_sport),
        ),
        _sport_condition(like),
        target_in(AuditTarget.PROGRAM, select(_ids_as_text(Program.id)).where(like(Program.name))),
        target_in(
            AuditTarget.ADMIN_BLOCK,
            select(_ids_as_text(AdminBlock.id))
            .join(Venue, Venue.id == AdminBlock.venue_id)
            .join(Sport, Sport.id == Venue.sport_id)
            .where(court_or_sport),
        ),
        target_in(
            AuditTarget.BLOCK_SERIES,
            select(_ids_as_text(AdminBlock.recurrence_group_id))
            .join(Venue, Venue.id == AdminBlock.venue_id)
            .join(Sport, Sport.id == Venue.sport_id)
            .where(AdminBlock.recurrence_group_id.is_not(None), court_or_sport),
        ),
    ]
    # A deleted target's visible label can be stored on a later audit row. Search every row for
    # that target by the label shown in the Activity log, not only the deletion row itself.
    stored_label_rows = aliased(AuditLog)
    conditions.append(
        tuple_(AuditLog.target_type, AuditLog.target_id).in_(
            select(stored_label_rows.target_type, stored_label_rows.target_id).where(
                like(_stored_text(stored_label_rows.details, "target_label"))
            )
        )
    )
    if matches_settings:
        conditions.append(AuditLog.target_type == AuditTarget.SYSTEM_SETTINGS.value)
    return or_(*conditions)


def _conditions(filters: AuditLogFilters) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = []
    if filters.actor_id is not None:
        conditions.append(AuditLog.actor_id == filters.actor_id)
    if filters.action_types:
        conditions.append(AuditLog.action_type.in_(sorted(set(filters.action_types))))
    if filters.target_type is not None:
        conditions.append(AuditLog.target_type == filters.target_type)
    if filters.target_id is not None:
        conditions.append(AuditLog.target_id == filters.target_id)
    if filters.created_from is not None:
        conditions.append(AuditLog.created_at >= filters.created_from)
    if filters.created_before is not None:
        conditions.append(AuditLog.created_at < filters.created_before)
    if filters.created_through is not None:
        conditions.append(AuditLog.created_at <= filters.created_through)
    if filters.q:
        conditions.append(_q_condition(filters.q, matches_settings=filters.q_matches_settings))
    return conditions


async def count_audit_logs(session: AsyncSession, filters: AuditLogFilters) -> int:
    """How many audit rows match ``filters`` (the list's ``total``, the download's row count)."""
    stmt = select(func.count()).select_from(AuditLog).where(*_conditions(filters))
    total: int = (await session.execute(stmt)).scalar_one()
    return total


def _rows_statement(filters: AuditLogFilters) -> Select[AuditLog, str | None, str, Role]:
    """Every matching row with its actor's current name, email and role, newest first."""
    actor = aliased(User)
    return (
        select(AuditLog, actor.full_name, actor.email, actor.role)
        .outerjoin(actor, actor.id == AuditLog.actor_id)
        .where(*_conditions(filters))
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
    )


def _row(log: AuditLog, name: str | None, email: str | None, role: Role | None) -> AuditLogRow:
    return AuditLogRow(
        log=log,
        actor_name=name,
        actor_email=email,
        actor_role=_role_at_the_time(log.actor_role, current=role),
    )


async def list_audit_logs(
    session: AsyncSession, filters: AuditLogFilters, *, page: int, page_size: int
) -> AuditLogPage:
    """One page of audit rows matching ``filters``, newest first (``created_at DESC, id DESC``).

    ``q`` is a case-insensitive substring of the actor's name or email, a stored
    ``details.target_label`` (including a label stored on another row for the same target), or
    the current name of the target: a user's name or email, the
    student of a booking, a court or its sport (courts, blocks, block series), or a
    programme. A sport row matches the name its line shows: the name it stored (and a rename's
    old name), today's name only if it stored none (``_sport_condition``). ``total`` counts
    every matching row. The caller bounds ``page_size``.
    """
    total = await count_audit_logs(session, filters)
    stmt = _rows_statement(filters).offset((page - 1) * page_size).limit(page_size)
    result = (await session.execute(stmt)).all()
    rows = [_row(log, name, email, role) for log, name, email, role in result]
    return AuditLogPage(rows=rows, total=total)


async def stream_audit_logs(
    session: AsyncSession, filters: AuditLogFilters
) -> AsyncGenerator[list[AuditLogRow]]:
    """Every matching row, newest first, in batches of up to ``STREAM_BATCH`` (the download).

    One statement through a server-side cursor, so the whole export reads one snapshot and never
    holds every row. The caller may run other queries on ``session`` between batches (the target
    labels): the cursor stays open inside the transaction.
    """
    result = await session.stream(
        _rows_statement(filters).execution_options(yield_per=STREAM_BATCH)
    )
    try:
        async for partition in result.partitions():
            yield [_row(log, name, email, role) for log, name, email, role in partition]
    finally:
        await result.close()


def _role_at_the_time(stored: str | None, *, current: Role | None) -> Role | None:
    """The stored role (G32), else the actor's current role: a row from before migration 0022,
    or a role this code no longer knows (like action and target types, such a row still loads).
    """
    if stored is not None and stored in Role._value2member_map_:
        return Role(stored)
    return current


async def latest_stored_labels(
    session: AsyncSession, targets: Collection[tuple[str, str]]
) -> dict[tuple[str, str], str]:
    """The newest non-blank text ``details.target_label`` written for each target.

    Keys are ``(target_type, target_id)``; labels are returned as stored (the caller masks them).

    Used for targets whose row is gone: the audit row of the deleting action stored the label,
    and the earlier rows about the same target can show it too.
    """
    if not targets:
        return {}
    # As the row's own label is read (a non-blank JSON string, stripped as Python strips).
    label = _stored_text(AuditLog.details, "target_label")
    stmt = (
        select(AuditLog.target_type, AuditLog.target_id, label)
        .where(
            tuple_(AuditLog.target_type, AuditLog.target_id).in_(list(targets)),
            label.is_not(None),
        )
        .order_by(
            AuditLog.target_type,
            AuditLog.target_id,
            AuditLog.created_at.desc(),
            AuditLog.id.desc(),
        )
        .ext(distinct_on(AuditLog.target_type, AuditLog.target_id))
    )
    # Already stripped, as Python strips, by _stored_text.
    return {
        (target_type, target_id): text
        for target_type, target_id, text in (await session.execute(stmt)).all()
        if text
    }
