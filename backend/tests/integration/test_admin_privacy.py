"""``GET /api/v1/privacy`` and ``GET``/``POST /api/v1/admin/privacy`` (21 Dec 2026).

A Super admin publishes the privacy notice as a new version (``privacy_versions``, migration
0027); everyone, signed in or not, reads the current one. Before the first publication the
version is ``built-in`` with ``body: null`` and the page shows its own text. Since 22 Dec 2026 a
new notice, like new rules, asks everyone to agree again (test_privacy_reacceptance.py).
"""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog
from app.models.enums import AuditAction, Role, VerificationStatus
from app.models.privacy_version import PrivacyVersion
from app.schemas.privacy import (
    BODY_PLAIN_TEXT_MESSAGE,
    BODY_REQUIRED_MESSAGE,
    BODY_TOO_LONG_MESSAGE,
    PRIVACY_BODY_MAX_LENGTH,
)
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/privacy"
PUBLIC = "/api/v1/privacy"
NOW = "2026-12-22T10:00:00+05:30"
TODAY = "2026-12-22"
TEXT = "## Who we are\nThe Sports Office runs the app.\n\n- Your name\n- Your email"
OTHER = "## Who we are\nThe Sports Office of Ahmedabad University runs the app."
BUILT_IN = {"version": "built-in", "body": None, "published_at": None}
STALE = (
    "Someone else published a new privacy notice since you opened this page. Reload to see it; "
    "your changes stay in the editor."
)


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def super_admin(db_session: AsyncSession, client_as: ClientAs) -> httpx.AsyncClient:
    return client_as(await make_staff(db_session, full_name="Sonia Mehta"))


async def _based_on(client: httpx.AsyncClient) -> str:
    """The version the editor was opened on, as the page sends it."""
    resp = await client.get(PATH)
    assert resp.status_code == 200, resp.text
    version: str = resp.json()["version"]
    return version


async def _publish(client: httpx.AsyncClient, body: object) -> httpx.Response:
    return await client.post(PATH, json={"body": body, "based_on_version": await _based_on(client)})


async def _versions(db: AsyncSession) -> list[PrivacyVersion]:
    return list((await db.scalars(select(PrivacyVersion).order_by(PrivacyVersion.id))).all())


async def _audits(db: AsyncSession) -> list[AuditLog]:
    stmt = (
        select(AuditLog)
        .where(AuditLog.action_type == AuditAction.PRIVACY_PUBLISHED.value)
        # Rows of one test share the frozen clock: order by version (target id) instead.
        .order_by(AuditLog.target_id)
    )
    return list((await db.scalars(stmt)).all())


# --- GET /privacy ---------------------------------------------------------------------------------


async def test_before_any_publication_the_public_notice_is_the_built_in_one(
    client: httpx.AsyncClient,
) -> None:
    resp = await client.get(PUBLIC)

    assert resp.status_code == 200, resp.text
    assert resp.json() == BUILT_IN
    assert resp.headers["cache-control"] == "no-store"
    assert resp.headers["content-type"].startswith("application/json")


async def test_the_public_notice_needs_no_session_and_ignores_a_broken_one(
    db_session: AsyncSession, client: httpx.AsyncClient, client_as: ClientAs
) -> None:
    """Readable before anyone signs in: a stale or forged cookie neither blocks it nor gets the
    usual ``401`` that clears cookies."""
    client.cookies.set("__session", "not-a-token", domain="testserver.local")
    student = client_as(await make_student(db_session))

    broken = await client.get(PUBLIC)
    signed_in = await student.get(PUBLIC)

    assert (broken.status_code, signed_in.status_code) == (200, 200)
    assert broken.json() == signed_in.json() == BUILT_IN
    assert "set-cookie" not in broken.headers


async def test_the_public_notice_serves_the_latest_publication_without_the_publisher(
    client: httpx.AsyncClient, super_admin: httpx.AsyncClient
) -> None:
    assert (await _publish(super_admin, TEXT)).status_code == 201
    assert (await _publish(super_admin, OTHER)).status_code == 201

    resp = await client.get(PUBLIC)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == {"version", "body", "published_at"}
    assert (body["version"], body["body"]) == (f"{TODAY}.2", OTHER)
    assert body["published_at"].endswith("+05:30")
    assert resp.headers["cache-control"] == "no-store"


# --- GET /admin/privacy ---------------------------------------------------------------------------


async def test_a_super_admin_reads_the_built_in_notice_before_any_publication(
    super_admin: httpx.AsyncClient,
) -> None:
    resp = await super_admin.get(PATH)

    assert resp.status_code == 200, resp.text
    assert resp.json() == {**BUILT_IN, "published_by_name": None}
    assert resp.headers["cache-control"] == "no-store"


async def test_admins_students_and_signed_out_callers_cannot_read_the_editor(
    db_session: AsyncSession, client: httpx.AsyncClient, client_as: ClientAs
) -> None:
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = client_as(await make_student(db_session, status=VerificationStatus.APPROVED))

    for caller, status, code in (
        (admin, 403, "FORBIDDEN_ROLE"),
        (student, 403, "FORBIDDEN"),
        (client, 401, "UNAUTHENTICATED"),
    ):
        resp = await caller.get(PATH)
        assert (resp.status_code, resp.json()["error_code"]) == (status, code), resp.text


# --- POST /admin/privacy: publishing --------------------------------------------------------------


async def test_publishing_creates_a_version_dated_by_the_ist_day(
    db_session: AsyncSession, client: httpx.AsyncClient, super_admin: httpx.AsyncClient
) -> None:
    resp = await _publish(super_admin, TEXT)

    assert resp.status_code == 201, resp.text
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert (body["version"], body["body"], body["published_by_name"]) == (
        TODAY,
        TEXT,
        "Sonia Mehta",
    )
    assert body["published_at"].endswith("+05:30")
    (row,) = await _versions(db_session)
    assert (row.version, row.body) == (TODAY, TEXT)
    assert (await super_admin.get(PATH)).json() == body
    assert (await client.get(PUBLIC)).json()["body"] == TEXT


async def test_later_publications_the_same_day_are_numbered_and_a_new_day_starts_again(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    clock = frozen_time(NOW)
    versions = [(await _publish(super_admin, f"Version {n}.")).json()["version"] for n in (1, 2, 3)]
    clock.shift(timedelta(days=1))
    versions.append((await _publish(super_admin, "Version 4.")).json()["version"])

    assert versions == [TODAY, f"{TODAY}.2", f"{TODAY}.3", "2026-12-23"]
    assert [row.version for row in await _versions(db_session)] == versions


@pytest.mark.parametrize(
    ("instant", "version"),
    [
        pytest.param("2026-12-22T23:59:59+05:30", "2026-12-22", id="last-second-of-the-ist-day"),
        pytest.param("2026-12-22T18:30:00+00:00", "2026-12-23", id="ist-midnight-is-utc-evening"),
        pytest.param("2026-12-22T00:00:00+05:30", "2026-12-22", id="ist-midnight"),
    ],
)
async def test_the_version_is_the_ist_date(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    instant: str,
    version: str,
) -> None:
    frozen_time(instant)
    # Signed in after the clock moved: a session issued "later" would be refused.
    super_admin = client_as(await make_staff(db_session))

    resp = await _publish(super_admin, TEXT)

    assert (resp.status_code, resp.json()["version"]) == (201, version)


async def test_the_same_text_again_is_a_no_op(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    first = await _publish(super_admin, TEXT)

    again = await _publish(super_admin, TEXT)

    assert again.status_code == 200, again.text
    assert again.json() == first.json()
    assert again.headers["cache-control"] == "no-store"
    assert len(await _versions(db_session)) == 1
    assert len(await _audits(db_session)) == 1


async def test_text_that_differs_only_in_what_cleaning_removes_is_a_no_op(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    """A paste from Windows, or a stray space or blank line, does not publish a new version."""
    await _publish(super_admin, TEXT)
    lines = TEXT.replace("\n\n", "\n\n\n\n").split("\n")
    messy = "\r\n\r\n" + "\r\n".join(f" {line}\u200b  " for line in lines) + "\r\n\r\n "

    resp = await _publish(super_admin, messy)

    assert resp.status_code == 200, resp.text
    assert len(await _versions(db_session)) == 1


async def test_the_same_text_from_an_older_version_is_still_a_no_op(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    """A retry after a lost response: nothing would be replaced, so not a ``409``."""
    sent = {"body": TEXT, "based_on_version": "built-in"}
    assert (await super_admin.post(PATH, json=sent)).status_code == 201

    resp = await super_admin.post(PATH, json=sent)

    assert resp.status_code == 200, resp.text
    assert resp.json()["version"] == TODAY
    assert len(await _versions(db_session)) == 1


async def test_cleaning_is_applied_before_storing(
    db_session: AsyncSession, client: httpx.AsyncClient, super_admin: httpx.AsyncClient
) -> None:
    raw = "\r\n\r\n  ## Who we are  \r\n\r\n\r\n\r\nThe Sports Office.\u200b\r\n- One \r\n\r\n"
    cleaned = "## Who we are\n\nThe Sports Office.\n- One"

    resp = await _publish(super_admin, raw)

    assert resp.status_code == 201, resp.text
    assert resp.json()["body"] == cleaned
    assert [row.body for row in await _versions(db_session)] == [cleaned]
    assert (await client.get(PUBLIC)).json()["body"] == cleaned


async def test_a_new_notice_asks_everyone_to_agree_again(
    db_session: AsyncSession, client_as: ClientAs, super_admin: httpx.AsyncClient
) -> None:
    """Product owner, 22 Dec 2026 (reverses "nobody re-accepts" of 21 Dec): a published notice
    asks every student to agree again before their next booking; the terms are unchanged. More
    cases in test_privacy_reacceptance.py."""
    student = client_as(await make_student(db_session, status=VerificationStatus.APPROVED))
    before = (await student.get("/api/v1/me")).json()["terms"]
    assert before["must_accept"] is False

    assert (await _publish(super_admin, TEXT)).status_code == 201

    after = (await student.get("/api/v1/me")).json()["terms"]
    assert after["must_accept"] is True
    assert after["privacy_current_version"] == TODAY
    assert after["privacy_accepted_version"] == "built-in"
    assert after["current_version"] == before["current_version"]


# --- POST /admin/privacy: someone else published first --------------------------------------------


async def test_publishing_on_top_of_an_older_version_is_refused_and_writes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    first = client_as(await make_staff(db_session))
    second = client_as(await make_staff(db_session))
    opened = {"based_on_version": "built-in"}
    assert (await first.post(PATH, json={**opened, "body": TEXT})).status_code == 201

    resp = await second.post(PATH, json={**opened, "body": OTHER})

    assert resp.status_code == 409, resp.text
    assert resp.json() == {"error_code": "PRIVACY_VERSION_CHANGED", "message": STALE}
    assert resp.headers["cache-control"] == "no-store"
    assert [row.body for row in await _versions(db_session)] == [TEXT]
    assert len(await _audits(db_session)) == 1
    # After reloading, the same draft publishes on top of the new version.
    again = await second.post(PATH, json={"based_on_version": TODAY, "body": OTHER})
    assert (again.status_code, again.json()["version"]) == (201, f"{TODAY}.2")


@pytest.mark.parametrize("based_on", ["1999-01-01", "2026-12-22.2", "BUILT-IN", "built-in "])
async def test_a_version_that_is_not_the_current_one_is_refused(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, based_on: str
) -> None:
    resp = await super_admin.post(PATH, json={"body": TEXT, "based_on_version": based_on})

    assert (resp.status_code, resp.json()["error_code"]) == (409, "PRIVACY_VERSION_CHANGED")
    assert await _versions(db_session) == []
    assert await _audits(db_session) == []


async def test_built_in_is_stale_once_a_version_is_published(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    assert (await _publish(super_admin, TEXT)).status_code == 201

    resp = await super_admin.post(PATH, json={"body": OTHER, "based_on_version": "built-in"})

    assert (resp.status_code, resp.json()["error_code"]) == (409, "PRIVACY_VERSION_CHANGED")
    assert len(await _versions(db_session)) == 1


# --- POST /admin/privacy: the audit row -----------------------------------------------------------


async def test_each_publication_writes_one_audit_row_with_the_whole_text_before_and_after(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sonia = await make_staff(db_session, full_name="Sonia Mehta")
    client = client_as(sonia)
    await _publish(client, TEXT)
    await _publish(client, OTHER)

    first, second = await _audits(db_session)

    for row in (first, second):
        assert row.actor_id == sonia.id
        assert row.actor_role == Role.SUPER_ADMIN.value
        assert row.target_type == "privacy_notice"
    assert first.target_id == TODAY
    assert first.details["before"] == {"version": "built-in", "body": None}
    assert first.details["after"] == {"version": TODAY, "body": TEXT}
    assert second.target_id == f"{TODAY}.2"
    assert second.details["before"] == {"version": TODAY, "body": TEXT}
    assert second.details["after"] == {"version": f"{TODAY}.2", "body": OTHER}


async def test_the_activity_log_reads_well(
    db_session: AsyncSession, client_as: ClientAs, super_admin: httpx.AsyncClient
) -> None:
    await _publish(super_admin, TEXT)
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))

    by_action = await admin.get(
        "/api/v1/admin/audit-logs", params={"action_type": "PRIVACY_PUBLISHED"}
    )
    by_target = await admin.get(
        "/api/v1/admin/audit-logs",
        params={"target_type": "privacy_notice", "target_id": TODAY},
    )

    assert by_action.status_code == 200, by_action.text
    (item,) = by_action.json()["items"]
    assert item["summary"] == f"Sonia Mehta published a new privacy notice (version {TODAY})"
    assert item["target_label"] == "Privacy notice"
    assert item["actor_role"] == "super_admin"
    assert item["details"]["after"] == {"version": TODAY, "body": TEXT}
    assert [i["id"] for i in by_target.json()["items"]] == [item["id"]]


# --- POST /admin/privacy: who may publish ---------------------------------------------------------


async def test_admins_and_students_cannot_publish(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = client_as(await make_student(db_session, status=VerificationStatus.APPROVED))
    sent = {"body": TEXT, "based_on_version": "built-in"}

    for caller, code in ((admin, "FORBIDDEN_ROLE"), (student, "FORBIDDEN")):
        resp = await caller.post(PATH, json=sent)
        assert (resp.status_code, resp.json()["error_code"]) == (403, code), resp.text
    assert await _versions(db_session) == []
    assert await _audits(db_session) == []


async def test_signed_out_callers_cannot_publish(
    db_session: AsyncSession, client: httpx.AsyncClient, test_app: Any
) -> None:
    """Without an ``Origin`` the CSRF check refuses it; with one, there is no user (``401``)."""
    sent = {"body": TEXT, "based_on_version": "built-in"}
    no_origin = await client.post(PATH, json=sent)
    origin = test_app.state.config.CORS_ORIGINS[0]
    with_origin = await client.post(PATH, json=sent, headers={"Origin": origin})

    assert (no_origin.status_code, no_origin.json()["error_code"]) == (403, "CSRF_FAILED")
    assert (with_origin.status_code, with_origin.json()["error_code"]) == (401, "UNAUTHENTICATED")
    assert await _versions(db_session) == []


async def test_a_publish_without_the_csrf_token_gets_the_usual_csrf_error(
    db_session: AsyncSession, client_as: ClientAs, super_admin: httpx.AsyncClient
) -> None:
    sent = {"body": TEXT, "based_on_version": "built-in"}
    missing = await super_admin.post(PATH, json=sent, headers={"X-CSRF-Token": ""})
    foreign_origin = await super_admin.post(
        PATH, json=sent, headers={"Origin": "https://evil.example"}
    )
    other = client_as(await make_staff(db_session))
    super_admin.headers["X-CSRF-Token"] = other.headers["X-CSRF-Token"]
    someone_elses = await super_admin.post(PATH, json=sent)

    for resp in (missing, foreign_origin, someone_elses):
        assert resp.status_code == 403, resp.text
        assert resp.json() == {
            "error_code": "CSRF_FAILED",
            "message": "Please refresh the page and try again.",
        }
    assert await _versions(db_session) == []


# --- POST /admin/privacy: validation --------------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "message"),
    [
        pytest.param({"body": ""}, BODY_REQUIRED_MESSAGE, id="empty"),
        pytest.param({"body": "\n\n  \r\n\t\n"}, BODY_REQUIRED_MESSAGE, id="only-blank-lines"),
        pytest.param({"body": "\u200b\n\ufeff"}, BODY_REQUIRED_MESSAGE, id="only-invisible"),
        pytest.param(
            {"body": "x" * (PRIVACY_BODY_MAX_LENGTH + 1)}, BODY_TOO_LONG_MESSAGE, id="too-long"
        ),
        pytest.param({"body": "a\x00b"}, BODY_PLAIN_TEXT_MESSAGE, id="nul"),
        pytest.param({"body": "a\x07b"}, BODY_PLAIN_TEXT_MESSAGE, id="bell"),
        pytest.param({"body": "a\tb"}, BODY_PLAIN_TEXT_MESSAGE, id="tab-inside"),
        pytest.param({"body": "a\u202eb"}, BODY_PLAIN_TEXT_MESSAGE, id="rtl-override"),
        pytest.param({"body": "a\u2067b\u2069"}, BODY_PLAIN_TEXT_MESSAGE, id="rtl-isolate"),
    ],
)
async def test_bad_text_is_422_with_a_plain_message_and_nothing_is_written(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, body: dict[str, Any], message: str
) -> None:
    resp = await super_admin.post(PATH, json={"based_on_version": "built-in", **body})

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR"), resp.text
    assert message in resp.text
    assert await _versions(db_session) == []
    assert await _audits(db_session) == []


@pytest.mark.parametrize(
    "sent",
    [
        pytest.param({"body": TEXT}, id="no-based-on-version"),
        pytest.param({"based_on_version": "built-in"}, id="no-body"),
        pytest.param({"body": TEXT, "based_on_version": ""}, id="empty-based-on-version"),
        pytest.param({"body": TEXT, "based_on_version": "x" * 21}, id="based-on-version-21"),
        pytest.param({"body": TEXT, "based_on_version": 20261222}, id="based-on-a-number"),
        pytest.param({"body": TEXT, "based_on_version": None}, id="based-on-null"),
        pytest.param({"body": 7, "based_on_version": "built-in"}, id="body-a-number"),
        pytest.param({"body": [TEXT], "based_on_version": "built-in"}, id="body-a-list"),
        pytest.param({"body": None, "based_on_version": "built-in"}, id="body-null"),
        pytest.param(
            {"body": TEXT, "based_on_version": "built-in", "version": "2026-12-22"},
            id="extra-version",
        ),
        pytest.param(
            {"body": TEXT, "based_on_version": "built-in", "published_by_name": "Someone"},
            id="extra-publisher",
        ),
    ],
)
async def test_bad_request_bodies_are_422_and_nothing_is_written(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, sent: dict[str, Any]
) -> None:
    resp = await super_admin.post(PATH, json=sent)

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR"), resp.text
    assert await _versions(db_session) == []
    assert await _audits(db_session) == []


async def test_a_notice_at_the_limit_publishes(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    text = "x" * PRIVACY_BODY_MAX_LENGTH

    resp = await _publish(super_admin, text)

    assert resp.status_code == 201, resp.text
    assert [len(row.body) for row in await _versions(db_session)] == [PRIVACY_BODY_MAX_LENGTH]
