"""``/api/v1/admin/email-outbox``: summary, list and retry for Super admins (#81)."""

import uuid
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import now_utc
from app.models import AuditLog, EmailOutbox, JobRun, User
from app.models.enums import (
    AuditAction,
    EmailStatus,
    EmailTemplate,
    JobRunStatus,
    Role,
)
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

BASE = "/api/v1/admin/email-outbox"
SECRET_PAYLOAD = {"first_name": "Riya", "reason": "blurry photo"}
SMTP_TEXT = "5.1.1 mailbox riya.secret@ahduni.edu.in does not exist"


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN)


async def _email(
    db: AsyncSession,
    *,
    to: str = "riya@ahduni.edu.in",
    status: EmailStatus = EmailStatus.PENDING,
    template: EmailTemplate = EmailTemplate.VERIFICATION_APPROVED,
    created: datetime | None = None,
    due: datetime | None = None,
    sent: datetime | None = None,
    attempts: int = 0,
    error: str | None = None,
) -> EmailOutbox:
    row = EmailOutbox(
        to_email=to,
        template=template,
        payload=dict(SECRET_PAYLOAD),
        status=status,
        attempts=attempts,
        last_error=error,
        sent_at=sent,
        created_at=created or now_utc(),
        next_attempt_at=due or now_utc(),
    )
    db.add(row)
    await db.flush()
    return row


async def test_summary_counts_a_seeded_mix(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    now = now_utc()
    await _email(db_session, due=now - timedelta(minutes=40))  # due, oldest
    await _email(db_session, due=now - timedelta(minutes=5))  # due
    await _email(db_session, due=now + timedelta(hours=1))  # pending, not due
    await _email(db_session, status=EmailStatus.SENT, sent=now - timedelta(hours=1), attempts=1)
    await _email(db_session, status=EmailStatus.SENT, sent=now - timedelta(hours=30), attempts=1)
    await _email(db_session, status=EmailStatus.FAILED, created=now - timedelta(days=2))
    await _email(db_session, status=EmailStatus.FAILED, created=now - timedelta(days=9))
    db_session.add_all(
        [
            JobRun(
                job_name="expiry_reminders",
                run_date=date(2026, 12, 11),
                status=JobRunStatus.FAILED,
                attempts=3,
                started_at=now,
                finished_at=now,
                last_error="boom",
            ),
            JobRun(
                job_name="expiry_reminders",
                run_date=date(2026, 12, 12),
                status=JobRunStatus.SUCCEEDED,
                attempts=1,
                started_at=now,
                finished_at=now,
                stats={"queued": 4},
            ),
        ]
    )
    await db_session.flush()

    resp = await client_as(admin).get(f"{BASE}/summary")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert resp.headers["Cache-Control"] == "no-store"
    assert (body["pending"], body["due_now"]) == (3, 2)
    assert body["sent_last_24h"] == 1
    assert body["failed_last_7_days"] == 1
    assert body["daily_limit"] == 400
    assert body["oldest_due_at"] is not None
    assert datetime.fromisoformat(body["oldest_due_at"]) <= now - timedelta(minutes=39)
    [job] = body["jobs"]
    assert job["job_name"] == "expiry_reminders"
    assert (job["last_run_date"], job["status"], job["stats"]) == (
        "2026-12-12",
        "SUCCEEDED",
        {"queued": 4},
    )
    assert "last_error" not in job


async def test_summary_of_an_empty_system(client_as: ClientAs, admin: User) -> None:
    body = (await client_as(admin).get(f"{BASE}/summary")).json()

    assert body["pending"] == body["due_now"] == body["failed_last_7_days"] == 0
    assert body["oldest_due_at"] is None
    assert body["jobs"] == []


async def test_list_never_returns_payloads_or_raw_errors(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await _email(
        db_session,
        status=EmailStatus.FAILED,
        attempts=1,
        error=f"PermanentEmailError smtp_code=550: {SMTP_TEXT}",
    )

    resp = await client_as(admin).get(BASE)

    assert resp.status_code == 200
    [item] = resp.json()["items"]
    assert set(item) == {
        "id",
        "to_email",
        "template",
        "status",
        "attempts",
        "last_error_summary",
        "created_at",
        "sent_at",
        "next_attempt_at",
    }
    assert item["last_error_summary"] == "The mail server didn't accept this address"
    for secret in ("Riya", "blurry", "riya.secret", "5.1.1", "payload", 'last_error"'):
        assert secret not in resp.text


async def test_list_filters_and_paging(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    day = datetime(2026, 12, 10, 20, 0, tzinfo=UTC)  # 11 Dec 01:30 IST
    old = await _email(db_session, status=EmailStatus.FAILED, created=day)
    await _email(
        db_session,
        status=EmailStatus.FAILED,
        template=EmailTemplate.VERIFICATION_REVOKED,
        created=day + timedelta(days=3),
    )
    await _email(db_session, status=EmailStatus.SENT, created=day + timedelta(days=3))
    client = client_as(admin)

    failed = (await client.get(BASE, params={"status": "FAILED"})).json()
    assert failed["total"] == 2
    revoked = (await client.get(BASE, params={"template": "VERIFICATION_REVOKED"})).json()
    assert revoked["total"] == 1
    dated = (
        await client.get(BASE, params={"from_date": "2026-12-11", "to_date": "2026-12-11"})
    ).json()
    assert [item["id"] for item in dated["items"]] == [str(old.id)]
    page = (await client.get(BASE, params={"page_size": 2, "page": 2})).json()
    assert (len(page["items"]), page["total"], page["page"]) == (1, 3, 2)
    reversed_dates = await client.get(
        BASE, params={"from_date": "2026-12-12", "to_date": "2026-12-11"}
    )
    assert reversed_dates.status_code == 422
    assert (await client.get(BASE, params={"status": "NOPE"})).status_code == 422


async def test_retry_moves_failed_to_pending_and_audits(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    row = await _email(
        db_session,
        status=EmailStatus.FAILED,
        attempts=8,
        error="TemporaryEmailError: down",
        due=now_utc() - timedelta(days=1),
    )

    resp = await client_as(admin).post(f"{BASE}/{row.id}/retry")

    assert resp.status_code == 200, resp.text
    assert (resp.json()["status"], resp.json()["attempts"]) == ("PENDING", 0)
    await db_session.refresh(row)
    assert (row.status, row.attempts) == (EmailStatus.PENDING, 0)
    assert row.next_attempt_at > now_utc() - timedelta(minutes=1)
    [audit] = (await db_session.execute(select(AuditLog))).scalars()
    assert audit.action_type == AuditAction.EMAIL_RETRIED
    assert (audit.target_type, audit.target_id, audit.actor_id) == (
        "email_outbox",
        str(row.id),
        admin.id,
    )
    assert audit.details["before"] == {"status": "FAILED", "attempts": 8}
    assert audit.details["after"] == {"status": "PENDING", "attempts": 0}
    assert "riya@" not in str(audit.details)
    assert "Riya" not in str(audit.details)


@pytest.mark.parametrize("status", [EmailStatus.SENT, EmailStatus.PENDING])
async def test_retry_of_another_status_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs, admin: User, status: EmailStatus
) -> None:
    row = await _email(db_session, status=status, attempts=1, sent=now_utc())

    resp = await client_as(admin).post(f"{BASE}/{row.id}/retry")

    assert resp.status_code == 200
    assert (resp.json()["status"], resp.json()["attempts"]) == (status.value, 1)
    assert (await db_session.execute(select(AuditLog))).first() is None


async def test_retry_of_an_unknown_id_is_not_found(client_as: ClientAs, admin: User) -> None:
    resp = await client_as(admin).post(f"{BASE}/{uuid.uuid4()}/retry")

    assert (resp.status_code, resp.json()["error_code"]) == (404, "NOT_FOUND")


async def test_retry_needs_the_csrf_header(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    row = await _email(db_session, status=EmailStatus.FAILED)
    client = client_as(admin)
    del client.headers["X-CSRF-Token"]

    resp = await client.post(f"{BASE}/{row.id}/retry")

    assert (resp.status_code, resp.json()["error_code"]) == (403, "CSRF_FAILED")
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED


async def test_an_admin_may_read_but_not_retry_and_students_are_refused_everywhere(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    row = await _email(db_session, status=EmailStatus.FAILED)
    admin: httpx.AsyncClient = client_as(await make_staff(db_session, role=Role.ADMIN))
    student: httpx.AsyncClient = client_as(await make_student(db_session))

    # Email problems are visible to every staff role (VIEW_AUDIT_LOG); retrying is Super admin only.
    assert (await admin.get(f"{BASE}/summary")).status_code == 200
    assert (await admin.get(BASE)).status_code == 200
    retry = await admin.post(f"{BASE}/{row.id}/retry")
    assert (retry.status_code, retry.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    for response in (
        await student.get(f"{BASE}/summary"),
        await student.get(BASE),
        await student.post(f"{BASE}/{row.id}/retry"),
    ):
        assert (response.status_code, response.json()["error_code"]) == (403, "FORBIDDEN")
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED
