"""Attacks on the privacy notice routes (21 Dec 2026): ``/privacy`` and ``/admin/privacy``.

Every held defence is pinned here: markup stays text and the API only ever answers JSON, a huge
body is refused on its length before any cleaning, Unicode tricks (direction overrides, isolates,
zero-width characters, lone surrogates), callers who lose the role mid-session, other methods,
odd JSON, and that neither the public answer nor an error ever leaks who published or the text.
"""

import json
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog
from app.models.enums import AuditAction, Role
from app.models.privacy_version import PrivacyVersion
from app.schemas.privacy import (
    BODY_PLAIN_TEXT_MESSAGE,
    BODY_TOO_LONG_MESSAGE,
    PRIVACY_BODY_MAX_LENGTH,
)
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/privacy"
PUBLIC = "/api/v1/privacy"
NOW = "2026-12-22T10:00:00+05:30"
TEXT = "## Who we are\nThe Sports Office runs the app."


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def super_admin(db_session: AsyncSession, client_as: ClientAs) -> httpx.AsyncClient:
    return client_as(await make_staff(db_session, full_name="Sonia Mehta"))


async def _current(client: httpx.AsyncClient) -> str:
    version: str = (await client.get(PATH)).json()["version"]
    return version


async def _publish(client: httpx.AsyncClient, body: object) -> httpx.Response:
    return await client.post(PATH, json={"body": body, "based_on_version": await _current(client)})


async def _count(db: AsyncSession) -> tuple[int, int]:
    versions = await db.scalar(select(func.count()).select_from(PrivacyVersion))
    audits = await db.scalar(
        select(func.count())
        .select_from(AuditLog)
        .where(AuditLog.action_type == AuditAction.PRIVACY_PUBLISHED.value)
    )
    return int(versions or 0), int(audits or 0)


# --- markup is text; the API answers JSON only ----------------------------------------------------


@pytest.mark.parametrize(
    "markup",
    [
        pytest.param("<script>alert(document.cookie)</script>", id="script"),
        pytest.param('<img src=x onerror="alert(1)">', id="img-onerror"),
        pytest.param("<a href='javascript:alert(1)'>Contact</a>", id="javascript-link"),
        pytest.param("[Contact](javascript:alert(1))", id="markdown-javascript-link"),
        pytest.param("</textarea><svg onload=alert(1)>", id="break-out-of-textarea"),
        pytest.param("&lt;b&gt; &amp; &#x3C;script&#x3E;", id="entities-stay-as-typed"),
        pytest.param("{{constructor.constructor('alert(1)')()}}", id="template-injection"),
        pytest.param("'; DROP TABLE privacy_versions; --", id="sql"),
    ],
)
async def test_markup_is_stored_and_served_as_plain_text(
    db_session: AsyncSession,
    client: httpx.AsyncClient,
    super_admin: httpx.AsyncClient,
    markup: str,
) -> None:
    body = f"## Who we are\n{markup}"

    published = await _publish(super_admin, body)
    public = await client.get(PUBLIC, headers={"Accept": "text/html"})

    assert published.status_code == 201, published.text
    assert public.status_code == 200
    # JSON, never a page, whatever the caller asks for; the text comes back exactly as stored.
    for resp in (published, public):
        assert resp.headers["content-type"] == "application/json"
        assert resp.json()["body"] == body
    stored = (await db_session.scalars(select(PrivacyVersion.body))).one()
    assert stored == body
    assert await db_session.scalar(text("SELECT to_regclass('public.privacy_versions')"))


async def test_the_api_sets_no_sniffing_on_the_public_answer(client: httpx.AsyncClient) -> None:
    resp = await client.get(PUBLIC)

    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["content-type"] == "application/json"


# --- a huge body ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        # Each just under the API's 1 MB body cap once JSON-encoded ("\n" is two bytes).
        pytest.param("ab\n" * 240_000, id="short-lines"),
        pytest.param("a" + "\n" * 480_000 + "b", id="blank-lines-that-clean-to-3-chars"),
        pytest.param("x" * 1_000_000, id="one-line"),
    ],
)
async def test_a_huge_body_is_refused_on_its_length_and_writes_nothing(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, body: str
) -> None:
    """Cleaning a 1 MB body of short lines held the event loop for about 2 s; the length alone
    now refuses it, even when cleaning would have shrunk it under the limit."""
    assert len(json.dumps({"body": body, "based_on_version": "built-in"})) < 1024 * 1024
    resp = await super_admin.post(PATH, json={"body": body, "based_on_version": "built-in"})

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    assert BODY_TOO_LONG_MESSAGE in resp.text
    # The refusal never echoes the text back.
    assert len(resp.content) < 2_000
    assert await _count(db_session) == (0, 0)


async def test_a_body_over_one_megabyte_never_reaches_the_route(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    resp = await super_admin.post(
        PATH, json={"body": "x" * (1024 * 1024), "based_on_version": "built-in"}
    )

    assert resp.status_code == 413
    assert resp.json() == {
        "error_code": "VALIDATION_ERROR",
        "message": "That request is too large.",
    }
    assert await _count(db_session) == (0, 0)


async def test_one_character_past_the_limit_is_refused_and_the_limit_itself_publishes(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    over = await super_admin.post(
        PATH, json={"body": "x" * (PRIVACY_BODY_MAX_LENGTH + 1), "based_on_version": "built-in"}
    )
    at = await super_admin.post(
        PATH, json={"body": "\U0001f3f8" * PRIVACY_BODY_MAX_LENGTH, "based_on_version": "built-in"}
    )

    assert over.status_code == 422
    assert at.status_code == 201, at.text
    assert await _count(db_session) == (1, 1)


async def test_a_huge_audit_row_is_still_one_row_with_both_texts(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    """Two notices at the limit: the audit row keeps both whole texts (40,000 characters)."""
    first = "a" * PRIVACY_BODY_MAX_LENGTH
    second = "b" * PRIVACY_BODY_MAX_LENGTH
    assert (await _publish(super_admin, first)).status_code == 201

    assert (await _publish(super_admin, second)).status_code == 201

    row = (
        await db_session.scalars(
            select(AuditLog)
            .where(AuditLog.action_type == AuditAction.PRIVACY_PUBLISHED.value)
            .order_by(AuditLog.target_id.desc())
        )
    ).first()
    assert row is not None
    assert (row.details["before"]["body"], row.details["after"]["body"]) == (first, second)
    log = await super_admin.get(
        "/api/v1/admin/audit-logs", params={"target_type": "privacy_notice"}
    )
    assert log.status_code == 200, log.text
    assert sorted(item["summary"] for item in log.json()["items"]) == [
        "Sonia Mehta published a new privacy notice (version 2026-12-22)",
        "Sonia Mehta published a new privacy notice (version 2026-12-22.2)",
    ]


# --- Unicode tricks -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        pytest.param("Contact us at moc.elpmaxe@\u202esports", id="rtl-override-spoofing"),
        pytest.param("a\u202db", id="ltr-override"),
        pytest.param("a\u202ab\u202c", id="embedding"),
        pytest.param("a\u2066b\u2069", id="ltr-isolate"),
        pytest.param("a\u2068b\u2069", id="first-strong-isolate"),
        pytest.param("## Heading\n\u202e", id="on-its-own-line"),
        pytest.param("a\x00b", id="nul"),
        pytest.param("a\x1b[31mred", id="terminal-escape"),
        pytest.param("a\x85b", id="c1-next-line"),
    ],
)
async def test_direction_and_control_characters_are_refused(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, body: str
) -> None:
    resp = await super_admin.post(PATH, json={"body": body, "based_on_version": "built-in"})

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    assert BODY_PLAIN_TEXT_MESSAGE in resp.text
    assert await _count(db_session) == (0, 0)


async def test_a_lone_surrogate_in_raw_json_is_refused(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    resp = await super_admin.post(
        PATH,
        content=b'{"based_on_version": "built-in", "body": "a\\ud800b"}',
        headers={"Content-Type": "application/json"},
    )

    assert resp.status_code == 422, resp.text
    assert await _count(db_session) == (0, 0)


async def test_zero_width_characters_are_trimmed_at_line_ends_and_kept_inside(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    """Joiners inside a word are kept (Gujarati and emoji need them); invisible characters at
    the ends of a line, or a line of nothing else, are dropped like spaces."""
    gujarati = "ક્\u200dષ"
    raw = f"\u200b## Who we are\ufeff\n\u200b\u2060\n\n{gujarati} \U0001f468\u200d\U0001f469\u200b"

    resp = await _publish(super_admin, raw)

    assert resp.status_code == 201, resp.text
    assert resp.json()["body"] == f"## Who we are\n\n{gujarati} \U0001f468\u200d\U0001f469"


@pytest.mark.parametrize(
    "body",
    [
        pytest.param("## من نحن\nيدير مكتب الرياضة التطبيق.", id="arabic"),
        pytest.param("## מי אנחנו\nמשרד הספורט.", id="hebrew"),
        pytest.param("## અમે કોણ છીએ\nસ્પોર્ટ્સ ઓફિસ.", id="gujarati"),
        pytest.param("## हम कौन हैं\nखेल कार्यालय।", id="devanagari"),
    ],
)
async def test_right_to_left_and_indic_text_is_stored_as_written(
    client: httpx.AsyncClient, super_admin: httpx.AsyncClient, body: str
) -> None:
    assert (await _publish(super_admin, body)).status_code == 201

    assert (await client.get(PUBLIC)).json()["body"] == body


async def test_text_differing_only_in_composition_is_the_same_notice(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    assert (await _publish(super_admin, "Caf\u00e9 rules.")).status_code == 201

    again = await _publish(super_admin, "Cafe\u0301 rules.")

    assert again.status_code == 200, again.text
    assert await _count(db_session) == (1, 1)


# --- who may call it ------------------------------------------------------------------------------


async def test_a_super_admin_demoted_mid_session_can_no_longer_publish_or_read(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Same cookie, next request: the role is read from the database each time."""
    sonia = await make_staff(db_session)
    client = client_as(sonia)
    assert (await client.get(PATH)).status_code == 200
    sonia.role = Role.ADMIN
    await db_session.flush()

    read = await client.get(PATH)
    publish = await client.post(PATH, json={"body": TEXT, "based_on_version": "built-in"})

    for resp in (read, publish):
        assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert await _count(db_session) == (0, 0)


async def test_a_super_admin_removed_from_staff_mid_session_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sonia = await make_staff(db_session)
    client = client_as(sonia)
    await db_session.execute(
        text("UPDATE users SET role = 'student', verification_status = 'PENDING' WHERE id = :id"),
        {"id": sonia.id},
    )

    resp = await client.post(PATH, json={"body": TEXT, "based_on_version": "built-in"})

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")
    assert await _count(db_session) == (0, 0)


async def test_an_admin_promoted_mid_session_can_publish_on_the_next_request(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    ravi = await make_staff(db_session, role=Role.ADMIN)
    client = client_as(ravi)
    assert (await client.get(PATH)).status_code == 403
    ravi.role = Role.SUPER_ADMIN
    await db_session.flush()

    resp = await client.post(PATH, json={"body": TEXT, "based_on_version": "built-in"})

    assert resp.status_code == 201, resp.text


@pytest.mark.parametrize("method", ["PUT", "PATCH", "DELETE"])
async def test_other_methods_are_not_allowed_on_the_editor(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, method: str
) -> None:
    resp = await super_admin.request(
        method, PATH, json={"body": TEXT, "based_on_version": "built-in"}
    )

    assert resp.status_code == 405
    assert await _count(db_session) == (0, 0)


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_the_public_notice_is_read_only(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, method: str
) -> None:
    """Writing goes only through ``/admin/privacy``: even a Super admin cannot write here."""
    resp = await super_admin.request(
        method, PUBLIC, json={"body": TEXT, "based_on_version": "built-in"}
    )

    assert resp.status_code == 405
    assert await _count(db_session) == (0, 0)


# --- odd JSON -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw",
    [
        pytest.param(b"null", id="null"),
        pytest.param(b"[]", id="list"),
        pytest.param(b'"## Who we are"', id="string"),
        pytest.param(b"{", id="truncated"),
        pytest.param(b"", id="empty"),
        pytest.param(
            b'{"based_on_version": "built-in", "body": "a", "body": {"x": 1}}',
            id="duplicate-key-last-wins-and-is-refused",
        ),
    ],
)
async def test_odd_json_is_422_and_writes_nothing(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, raw: bytes
) -> None:
    resp = await super_admin.post(PATH, content=raw, headers={"Content-Type": "application/json"})

    assert resp.status_code == 422, resp.text
    assert await _count(db_session) == (0, 0)


async def test_a_form_post_is_not_json_and_is_refused(
    db_session: AsyncSession, super_admin: httpx.AsyncClient
) -> None:
    resp = await super_admin.post(PATH, data={"body": TEXT, "based_on_version": "built-in"})

    assert resp.status_code == 422, resp.text
    assert await _count(db_session) == (0, 0)


@pytest.mark.parametrize(
    "based_on",
    [
        "built-in' OR '1'='1",
        "2026-12-22;--",
        "../../etc/passwd",
        "%00",
        "\u202ebuilt-in",
    ],
)
async def test_a_hostile_based_on_version_is_only_ever_a_409_or_422(
    db_session: AsyncSession, super_admin: httpx.AsyncClient, based_on: str
) -> None:
    resp = await super_admin.post(PATH, json={"body": TEXT, "based_on_version": based_on})

    assert resp.status_code in (409, 422), resp.text
    assert await _count(db_session) == (0, 0)


# --- nothing leaks --------------------------------------------------------------------------------


async def test_a_409_never_carries_the_current_text_or_publisher(
    db_session: AsyncSession, client_as: ClientAs, super_admin: httpx.AsyncClient
) -> None:
    just_published = "## Draft\nThe text Sonia just published."
    assert (await _publish(super_admin, just_published)).status_code == 201
    other = client_as(await make_staff(db_session, full_name="Arjun Rao"))

    resp = await other.post(PATH, json={"body": TEXT, "based_on_version": "built-in"})

    assert resp.status_code == 409
    assert set(resp.json()) == {"error_code", "message"}
    assert "Sonia" not in resp.text
    assert "The text Sonia" not in resp.text


async def test_the_public_answer_never_names_the_publisher(
    db_session: AsyncSession, client: httpx.AsyncClient, super_admin: httpx.AsyncClient
) -> None:
    assert (await _publish(super_admin, TEXT)).status_code == 201

    resp = await client.get(PUBLIC)

    assert set(resp.json()) == {"version", "body", "published_at"}
    assert "Sonia" not in resp.text
    assert "@" not in json.dumps(resp.json())


async def test_students_read_the_same_public_notice_as_everyone(
    db_session: AsyncSession, client: httpx.AsyncClient, client_as: ClientAs
) -> None:
    super_admin = client_as(await make_staff(db_session))
    assert (await _publish(super_admin, TEXT)).status_code == 201
    student = client_as(await make_student(db_session))

    signed_out: dict[str, Any] = (await client.get(PUBLIC)).json()
    signed_in: dict[str, Any] = (await student.get(PUBLIC)).json()

    assert signed_out == signed_in
    assert signed_in["body"] == TEXT
