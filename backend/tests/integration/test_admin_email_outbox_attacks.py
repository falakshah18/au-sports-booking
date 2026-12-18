"""Attacks on ``/api/v1/admin/email-outbox`` (#81): leaks, odd input, floods, forged requests.

Kept as regression tests. The happy paths are in ``test_admin_email_outbox.py``; the races
against the worker and the CLI are in ``test_email_outbox_retry_races.py``.
"""

import uuid
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import now_utc
from app.models import AuditLog, EmailOutbox, JobRun, User
from app.models.enums import EmailStatus, EmailTemplate, JobRunStatus, Role
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

BASE = "/api/v1/admin/email-outbox"
STUDENT_EMAIL = "riya.shah@ahduni.edu.in"
SMTP_PASSWORD = "abcd efgh ijkl mnop"  # noqa: S105 - a made-up App password the response must not echo


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN)


async def _failed(db: AsyncSession, *, error: str | None = None, **values: object) -> EmailOutbox:
    row = EmailOutbox(
        to_email=values.pop("to_email", STUDENT_EMAIL),
        template=values.pop("template", EmailTemplate.VERIFICATION_REVOKED),
        payload={"first_name": "Riya", "reason": "Blurry photo", "token": "eyJhbGciOi.x.y"},
        status=values.pop("status", EmailStatus.FAILED),
        attempts=values.pop("attempts", 8),
        last_error=error,
        **values,
    )
    db.add(row)
    await db.flush()
    return row


async def _audit_count(db: AsyncSession) -> int:
    return int((await db.execute(select(func.count()).select_from(AuditLog))).scalar_one())


# --- What a Super admin may see -----------------------------------------------------------------


@pytest.mark.parametrize(
    "error",
    [
        f"SmtpAuthError smtp_code=535: 5.7.8 Username and Password not accepted {SMTP_PASSWORD}",
        f"PermanentEmailError smtp_code=550: 5.1.1 <{STUDENT_EMAIL}> unknown " + "क" * 300_000,
        "EmailRenderError: payload reason 'Blurry photo' for Riya is too long",
        "KeyError",
        "���",
    ],
)
async def test_secrets_names_and_huge_errors_never_reach_the_list(
    db_session: AsyncSession, client_as: ClientAs, admin: User, error: str
) -> None:
    await _failed(db_session, error=error)

    resp = await client_as(admin).get(BASE)

    assert resp.status_code == 200, resp.text
    assert len(resp.content) < 2_000
    for secret in (SMTP_PASSWORD, "5.7.8", "5.1.1", "Blurry", "Riya", "eyJhbGciOi", "क"):
        assert secret not in resp.text
    [item] = resp.json()["items"]
    assert item["to_email"] == STUDENT_EMAIL  # staff already see it in ID checks (issue #81)


async def test_job_stats_show_counts_only_and_never_the_jobs_error(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """``stats`` is documented as counts: anything else a job reports stays out of the API."""
    now = now_utc()
    db_session.add(
        JobRun(
            job_name="send_expiry_reminders",
            run_date=date(2026, 12, 13),
            status=JobRunStatus.SUCCEEDED,
            attempts=1,
            started_at=now,
            finished_at=now,
            stats={
                "queued": 4,
                "skipped": 0,
                "ratio": 0.5,
                "emails": [STUDENT_EMAIL],
                "note": f"reminded {STUDENT_EMAIL}",
                "nested": {"riya": 1},
                "flag": True,
            },
        )
    )
    db_session.add(
        JobRun(
            job_name="purge_old_outbox_rows",
            run_date=date(2026, 12, 13),
            status=JobRunStatus.FAILED,
            attempts=3,
            started_at=now,
            finished_at=now,
            last_error=f"IntegrityError {SMTP_PASSWORD} {STUDENT_EMAIL}",
        )
    )
    await db_session.flush()

    resp = await client_as(admin).get(f"{BASE}/summary")

    assert resp.status_code == 200, resp.text
    jobs = {job["job_name"]: job for job in resp.json()["jobs"]}
    assert jobs["send_expiry_reminders"]["stats"] == {"queued": 4, "skipped": 0, "ratio": 0.5}
    assert jobs["purge_old_outbox_rows"]["stats"] is None
    for secret in (STUDENT_EMAIL, "riya", SMTP_PASSWORD, "IntegrityError"):
        assert secret not in resp.text


# --- Odd input ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "params",
    [
        {"from_date": "0001-01-01"},
        {"to_date": "0001-01-01"},
        {"from_date": "0001-01-01", "to_date": "9999-12-31"},
        {"from_date": "9999-12-31"},
        {"to_date": "9999-12-31"},
        {"from_date": "9999-12-31", "to_date": "9999-12-31"},
        {"from_date": "0001-01-02", "to_date": "0001-01-02"},
    ],
)
async def test_the_first_and_last_dates_python_knows_are_answered_not_crashed(
    db_session: AsyncSession, client_as: ClientAs, admin: User, params: dict[str, str]
) -> None:
    row = await _failed(db_session)

    resp = await client_as(admin).get(BASE, params=params)

    assert resp.status_code == 200, resp.text
    ids = [item["id"] for item in resp.json()["items"]]
    everything = params.get("from_date", "0001-01-01") == "0001-01-01" and (
        params.get("to_date", "9999-12-31") == "9999-12-31"
    )
    assert ids == ([str(row.id)] if everything else [])


async def test_date_filters_cut_at_ist_midnight_not_utc_midnight(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    midnight = datetime(2026, 12, 10, 18, 30, tzinfo=UTC)  # 11 Dec 00:00 IST
    before = await _failed(db_session, created_at=midnight - timedelta(microseconds=1))
    first = await _failed(db_session, created_at=midnight)
    last = await _failed(db_session, created_at=midnight + timedelta(days=1, microseconds=-1))
    after = await _failed(db_session, created_at=midnight + timedelta(days=1))
    client = client_as(admin)

    async def ids(**params: str) -> list[str]:
        return [item["id"] for item in (await client.get(BASE, params=params)).json()["items"]]

    assert await ids(from_date="2026-12-11", to_date="2026-12-11") == [str(last.id), str(first.id)]
    assert await ids(to_date="2026-12-10") == [str(before.id)]
    assert await ids(from_date="2026-12-12") == [str(after.id)]


@pytest.mark.parametrize(
    "params",
    [
        {"status": "failed"},
        {"status": "FAILED\x00"},
        {"status": ""},
        {"template": "VERIFICATION_APPROVED' OR 1=1 --"},
        {"template": "\x00"},
        {"from_date": "2026-02-30"},
        {"from_date": "-1"},
        {"to_date": "10000-01-01"},
        {"page": "0"},
        {"page": "-1"},
        {"page": "100001"},
        {"page": "1.5"},
        {"page": "true"},
        {"page_size": "0"},
        {"page_size": "101"},
        {"page_size": "99999999999999999999"},
        {"from_date": "2026-12-14", "to_date": "2026-12-13"},
    ],
)
async def test_bad_filters_are_422_never_500(
    db_session: AsyncSession, client_as: ClientAs, admin: User, params: dict[str, str]
) -> None:
    await _failed(db_session)

    resp = await client_as(admin).get(BASE, params=params)

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


async def test_a_repeated_status_filters_on_one_status_only(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await _failed(db_session)
    await _failed(db_session, status=EmailStatus.SENT, attempts=1, sent_at=now_utc())

    resp = await client_as(admin).get(f"{BASE}?status=FAILED&status=SENT")

    assert resp.status_code == 200
    statuses = {item["status"] for item in resp.json()["items"]}
    assert len(statuses) == 1


@pytest.mark.parametrize("email_id", ["not-a-uuid", "1", "%00", "' OR 1=1 --", "0" * 400])
async def test_retry_with_a_malformed_id_is_refused_and_writes_nothing(
    db_session: AsyncSession, client_as: ClientAs, admin: User, email_id: str
) -> None:
    row = await _failed(db_session)

    resp = await client_as(admin).post(f"{BASE}/{email_id}/retry")

    assert resp.status_code in {404, 422}, resp.text
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED
    assert await _audit_count(db_session) == 0


async def test_retry_ignores_a_body_and_query_that_try_to_set_fields(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    row = await _failed(db_session, to_email="old@ahduni.edu.in")

    resp = await client_as(admin).post(
        f"{BASE}/{row.id}/retry?to_email=evil@x.in&attempts=99",
        json={"to_email": "evil@x.in", "status": "SENT", "attempts": 99, "payload": {"a": 1}},
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(row)
    assert (row.to_email, row.status, row.attempts) == ("old@ahduni.edu.in", EmailStatus.PENDING, 0)
    assert row.payload["first_name"] == "Riya"


# --- A flood of failures ------------------------------------------------------------------------


async def test_a_flood_of_failures_is_paged_and_counted(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    now = now_utc()
    db_session.add_all(
        EmailOutbox(
            to_email=f"s{n}@ahduni.edu.in",
            template=EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
            payload={},
            status=EmailStatus.FAILED,
            attempts=8,
            last_error="TemporaryEmailError: down",
            created_at=now - timedelta(seconds=n),
        )
        for n in range(1, 251)
    )
    await db_session.flush()
    client = client_as(admin)

    pages = [
        (await client.get(BASE, params={"status": "FAILED", "page_size": 100, "page": p})).json()
        for p in (1, 2, 3, 4)
    ]
    summary = (await client.get(f"{BASE}/summary")).json()

    assert [len(page["items"]) for page in pages] == [100, 100, 50, 0]
    assert {page["total"] for page in pages} == {250}
    seen = [item["id"] for page in pages for item in page["items"]]
    assert len(set(seen)) == 250  # newest first, no row twice, none skipped
    assert pages[0]["items"][0]["to_email"] == "s1@ahduni.edu.in"
    assert summary["failed_last_7_days"] == 250


# --- Who may call it ----------------------------------------------------------------------------


async def test_signed_out_callers_get_401_and_change_nothing(
    db_session: AsyncSession, client: httpx.AsyncClient, test_config: AppConfig
) -> None:
    row = await _failed(db_session)
    origin = {"Origin": test_config.CORS_ORIGINS[0]}

    for resp in (
        await client.get(f"{BASE}/summary"),
        await client.get(BASE),
        await client.post(f"{BASE}/{row.id}/retry", headers=origin),
    ):
        assert (resp.status_code, resp.json()["error_code"]) == (401, "UNAUTHENTICATED")
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED


async def test_a_forged_retry_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    row = await _failed(db_session)
    other_token = client_as(await make_staff(db_session)).headers["X-CSRF-Token"]
    client = client_as(admin)

    for headers in (
        {"X-CSRF-Token": ""},
        {"X-CSRF-Token": other_token},
        {"X-CSRF-Token": "forged.token"},
        {"Origin": "https://evil.example"},
        {"Origin": "null"},
    ):
        resp = await client.post(f"{BASE}/{row.id}/retry", headers=headers)
        assert (resp.status_code, resp.json()["error_code"]) == (403, "CSRF_FAILED"), headers
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED
    assert await _audit_count(db_session) == 0


@pytest.mark.parametrize("method", ["GET", "PUT", "PATCH", "DELETE"])
async def test_retry_only_answers_post(
    db_session: AsyncSession, client_as: ClientAs, admin: User, method: str
) -> None:
    row = await _failed(db_session)

    resp = await client_as(admin).request(method, f"{BASE}/{row.id}/retry")

    assert resp.status_code == 405
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED


async def test_an_admin_may_read_but_not_retry_and_no_student_reaches_the_data(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Email problems are visible to every staff role; retrying is Super admin only."""
    row = await _failed(db_session)
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = client_as(await make_student(db_session, full_name=STUDENT_EMAIL))

    assert (await admin.get(f"{BASE}/summary")).status_code == 200
    assert (await admin.get(BASE, params={"status": "FAILED"})).status_code == 200
    for target in (row.id, uuid.uuid4()):
        resp = await admin.post(f"{BASE}/{target}/retry")
        assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    for resp in (
        await student.get(f"{BASE}/summary"),
        await student.get(BASE, params={"status": "FAILED"}),
        await student.post(f"{BASE}/{row.id}/retry"),
        await student.post(f"{BASE}/{uuid.uuid4()}/retry"),
    ):
        assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN"), resp.text
        assert STUDENT_EMAIL not in resp.text
    await db_session.refresh(row)
    assert row.status == EmailStatus.FAILED
    assert await _audit_count(db_session) == 0
