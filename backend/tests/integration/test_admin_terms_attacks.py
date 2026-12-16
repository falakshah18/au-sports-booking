"""Attacks on ``/api/v1/admin/terms`` and the student gate a publication starts (R3, #89; #86).

Every held defence is pinned here: odd bodies, limits at and past the edge, Unicode, CSRF,
methods, callers without the role, IST dates at midnight, the Activity log row; and, end to end
through a real publication, that booking, approval and onboarding refuse a student who accepted
only the older version until they accept the new one (``POST /me/terms``), and that a renewal at
the desk does not skip it.
"""

from datetime import date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, TermsVersion
from app.models.enums import AuditAction, Role, VerificationStatus
from app.models.user import User
from app.schemas.terms import TERMS_RULE_MAX_LENGTH, TERMS_RULES_MAX_COUNT
from app.services.terms import ELIGIBILITY_RULE, TERMS_VERSION
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
PATH = "/api/v1/admin/terms"
NOW = "2026-12-15T07:00:00+05:30"
NEW = "2026-12-15"
NEW_RULES = ["Wear sportswear.", "You are responsible for your own equipment."]
TERMS_FIRST = "Please accept the current terms and conditions before you book."
TERMS_CHANGED = "The terms and conditions have changed"


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession, client_as: ClientAs) -> httpx.AsyncClient:
    return client_as(await make_staff(db_session, full_name="Sonia Mehta"))


async def _body(client: httpx.AsyncClient, rules: object) -> dict[str, object]:
    """A publish body based on the version the caller reads now (the built-in one when the caller
    may not read it), as the editor sends it (decided 16 Dec 2026)."""
    current = await client.get(PATH)
    version = current.json().get("version", TERMS_VERSION) if current.status_code == 200 else None
    return {"rules": rules, "based_on_version": version or TERMS_VERSION}


async def _version_count(db: AsyncSession) -> int:
    return int(await db.scalar(select(func.count()).select_from(TermsVersion)) or 0)


async def _book(client: httpx.AsyncClient, venue_id: int) -> httpx.Response:
    start = datetime(2026, 12, 15, 9, tzinfo=IST)
    return await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": venue_id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
        },
    )


async def _accept(client: httpx.AsyncClient, version: object) -> httpx.Response:
    return await client.post(
        "/api/v1/me/terms", json={"terms_accepted": True, "terms_version": version}
    )


async def _me_terms(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    terms: dict[str, Any] = resp.json()["terms"]
    return terms


async def _publish(admin: httpx.AsyncClient, rules: list[str] = NEW_RULES) -> str:
    resp = await admin.post(PATH, json=await _body(admin, rules))
    assert resp.status_code == 201, resp.text
    version: str = resp.json()["version"]
    return version


# --- the student gate after a real publication -------------------------------------------------


async def test_me_and_terms_before_the_first_publication_serve_the_built_in_version(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = client_as(await make_student(db_session))

    assert (await student.get("/api/v1/terms")).json()["version"] == TERMS_VERSION
    terms = await _me_terms(student)
    assert terms["current_version"] == TERMS_VERSION
    assert terms["accepted_version"] == TERMS_VERSION
    assert terms["must_accept"] is False


async def test_a_publication_locks_booking_until_the_student_accepts_the_new_version(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    student = client_as(await make_student(db_session))
    version = await _publish(admin)

    terms = await _me_terms(student)
    assert (terms["current_version"], terms["must_accept"]) == (version, True)
    refused = await _book(student, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "ACCOUNT_UNVERIFIED")
    assert refused.json()["message"] == TERMS_FIRST
    # The version the student read before the publication no longer counts.
    stale = await _accept(student, TERMS_VERSION)
    assert (stale.status_code, stale.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert stale.json()["message"].startswith(TERMS_CHANGED)

    accepted = await _accept(student, version)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["terms"]["must_accept"] is False
    assert accepted.json()["terms"]["accepted_version"] == version
    assert (await _book(student, venue.id)).status_code == 201


async def test_a_waiting_student_who_accepted_the_old_version_is_approved_after_accepting(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """Approval asks for the current version; the student accepts it without new photos and keeps
    their place in the ID-check queue (decided 16 Dec 2026, #86): staff are told to wait for the
    acceptance, never to ask for new photos."""
    desk = client_as(await make_staff(db_session, role=Role.RECEPTION_ADMIN))
    waiting = await make_student(db_session, status=S.PENDING)
    photos = (waiting.id_card_front_path, waiting.id_card_back_path, waiting.id_card_uploaded_at)
    student = client_as(waiting)
    version = await _publish(admin)
    approve = f"/api/v1/admin/users/{waiting.id}/status"

    refused = await desk.patch(approve, json={"status": "APPROVED"})
    assert (refused.status_code, refused.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert "photo" not in refused.json()["message"].lower()
    assert "agree" in refused.json()["message"]
    assert (await _me_terms(student))["must_accept"] is True

    accepted = await _accept(student, version)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["verification_status"] == "PENDING"
    assert (await _me_terms(student))["must_accept"] is False
    await db_session.refresh(waiting)
    assert (
        waiting.id_card_front_path,
        waiting.id_card_back_path,
        waiting.id_card_uploaded_at,
    ) == photos
    queue = await desk.get("/api/v1/admin/users", params={"status": "PENDING"})
    assert [item["id"] for item in queue.json()["items"]] == [str(waiting.id)]
    approved = await desk.patch(approve, json={"status": "APPROVED"})
    assert approved.status_code == 200, approved.text


async def test_a_desk_renewal_after_a_publication_still_owes_the_new_version(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    desk = client_as(await make_staff(db_session, role=Role.RECEPTION_ADMIN))
    expired = await make_student(db_session, status=S.EXPIRED, verified_until=date(2026, 12, 10))
    student = client_as(expired)
    version = await _publish(admin)

    renewed = await desk.patch(
        f"/api/v1/admin/users/{expired.id}/status", json={"status": "APPROVED"}
    )

    assert renewed.status_code == 200, renewed.text
    assert (await _me_terms(student))["must_accept"] is True
    assert (await _book(student, venue.id)).status_code == 403
    assert (await _accept(student, version)).status_code == 200
    assert (await _book(student, venue.id)).status_code == 201


async def test_onboarding_with_the_version_read_before_a_publication_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    new_student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    await _publish(admin)
    program_id = (await make_student(db_session)).program_id

    resp = await client_as(new_student).post(
        "/api/v1/me/onboarding",
        data={
            "program_id": str(program_id),
            "admission_year": "2025",
            "graduation_year": "2029",
            "consent": "true",
            "terms_accepted": "true",
            "terms_version": TERMS_VERSION,
        },
        files={
            "front_image": ("f.jpg", b"\xff\xd8\xff", "image/jpeg"),
            "back_image": ("b.jpg", b"\xff\xd8\xff", "image/jpeg"),
        },
    )

    assert (resp.status_code, resp.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert resp.json()["message"].startswith(TERMS_CHANGED)


async def test_staff_have_no_terms_in_me_after_a_publication(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    await _publish(admin)
    desk = client_as(await make_staff(db_session, role=Role.RECEPTION_ADMIN))

    assert (await desk.get("/api/v1/me")).json()["terms"] is None


# --- bodies --------------------------------------------------------------------------------------


async def test_the_limits_themselves_publish(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    rules = [f"{n:02d}" + "x" * (TERMS_RULE_MAX_LENGTH - 2) for n in range(TERMS_RULES_MAX_COUNT)]

    resp = await admin.post(PATH, json=await _body(admin, rules))

    assert resp.status_code == 201, resp.text
    assert resp.json()["rules"] == rules
    # 40 editable rules, plus the locked eligibility rule first.
    stored = (await db_session.scalars(select(TermsVersion.rules))).one()
    assert stored == [ELIGIBILITY_RULE, *rules]


@pytest.mark.parametrize(
    "lookalike",
    [
        pytest.param(ELIGIBILITY_RULE.upper(), id="upper-case"),
        pytest.param(ELIGIBILITY_RULE.replace("Alumni", "Alumni\u200b"), id="zero-width-inside"),
        pytest.param(ELIGIBILITY_RULE[:-1], id="no-full-stop"),
    ],
)
async def test_a_changed_copy_of_the_eligibility_rule_never_replaces_it(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient, lookalike: str
) -> None:
    """Only the exact sentence is the locked one: a changed copy is an ordinary rule, and the
    locked sentence still comes first, word for word."""
    resp = await admin.post(PATH, json=await _body(admin, [lookalike]))

    assert resp.status_code == 201, resp.text
    student = client_as(await make_student(db_session))
    assert (await student.get("/api/v1/terms")).json()["rules"] == [ELIGIBILITY_RULE, lookalike]


@pytest.mark.parametrize(
    "rule",
    [
        pytest.param("🏸" * TERMS_RULE_MAX_LENGTH, id="emoji-counted-as-characters"),
        pytest.param("لا يُسمح للخريجين باللعب.", id="arabic-rtl"),
        pytest.param("שחקנים בלבד.", id="hebrew-rtl"),
        pytest.param("खेल के कपड़े पहनें।", id="devanagari"),
        pytest.param("<script>alert(1)</script> & 'quotes'", id="markup-is-just-text"),
        pytest.param("100% of players; _underscore_ and \\backslash", id="like-and-escapes"),
    ],
)
async def test_unicode_and_markup_are_stored_as_written(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient, rule: str
) -> None:
    resp = await admin.post(PATH, json=await _body(admin, [rule]))

    assert resp.status_code == 201, resp.text
    student = client_as(await make_student(db_session))
    # After the locked eligibility rule (decided 16 Dec 2026).
    assert (await student.get("/api/v1/terms")).json()["rules"] == [ELIGIBILITY_RULE, rule]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(None, id="null-body"),
        pytest.param([], id="list-body"),
        pytest.param({"rules": None}, id="null-rules"),
        pytest.param({"rules": [None]}, id="null-rule"),
        pytest.param({"rules": [True]}, id="bool-rule"),
        pytest.param({"rules": [["nested"]]}, id="nested-list"),
        pytest.param({"rules": [{"text": "a"}]}, id="object-rule"),
        pytest.param({"rules": {"0": "a"}}, id="object-rules"),
        pytest.param({"rules": ["🏸" * (TERMS_RULE_MAX_LENGTH + 1)]}, id="emoji-past-limit"),
        pytest.param({"rules": ["a\tb"]}, id="tab-inside"),
        pytest.param({"rules": ["a\nb"]}, id="newline-inside"),
        pytest.param({"rules": ["a\u2066b\u2069"]}, id="isolate-controls"),
        pytest.param({"rules": ["\u202e"]}, id="only-a-direction-control"),
        pytest.param({"rules": ["\u00a0\u200b\ufeff"]}, id="only-invisible"),
        pytest.param({"rules": ["a\x7fb"]}, id="del"),
        pytest.param({"rules": ["ok"] * 100_000}, id="huge-list"),
    ],
)
async def test_odd_bodies_are_422_and_publish_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient, body: object
) -> None:
    sent = {"based_on_version": TERMS_VERSION, **body} if isinstance(body, dict) else body
    resp = await admin.post(PATH, json=sent)

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR"), resp.text
    assert await _version_count(db_session) == 0


async def test_a_lone_surrogate_in_raw_json_is_422(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    resp = await admin.post(
        PATH,
        content=b'{"based_on_version": "2026-12-14", "rules": ["a\\ud800b"]}',
        headers={"Content-Type": "application/json"},
    )

    assert resp.status_code == 422, resp.text
    assert await _version_count(db_session) == 0


async def test_rules_that_differ_only_in_composition_or_spaces_publish_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    """A double click, or the same text pasted again, never makes every student agree twice."""
    await _publish(admin, ["Caf\u00e9 rules."])

    again = await admin.post(PATH, json=await _body(admin, ["  Cafe\u0301 rules.\u200b "]))

    assert again.status_code == 200, again.text
    assert await _version_count(db_session) == 1


async def test_reordering_the_rules_is_a_new_version(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    await _publish(admin)

    assert (await admin.post(PATH, json=await _body(admin, NEW_RULES[::-1]))).status_code == 201
    assert await _version_count(db_session) == 2


async def test_both_answers_are_never_cached(admin: httpx.AsyncClient) -> None:
    created = await admin.post(PATH, json=await _body(admin, NEW_RULES))
    unchanged = await admin.post(PATH, json=await _body(admin, NEW_RULES))

    assert (created.status_code, unchanged.status_code) == (201, 200)
    assert created.headers["cache-control"] == "no-store"
    assert unchanged.headers["cache-control"] == "no-store"


# --- versions and IST dates ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("instant", "version"),
    [
        pytest.param("2026-12-15T23:59:59+05:30", "2026-12-15", id="last-second-of-the-ist-day"),
        pytest.param("2026-12-15T18:30:00+00:00", "2026-12-16", id="ist-midnight-is-utc-evening"),
    ],
)
async def test_the_version_is_the_ist_date(
    admin: httpx.AsyncClient, frozen_time: FreezeTime, instant: str, version: str
) -> None:
    frozen_time(instant)

    assert await _publish(admin) == version


async def test_a_new_day_starts_again_without_a_number(
    admin: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    clock = frozen_time(NOW)
    assert await _publish(admin, ["One."]) == "2026-12-15"
    assert await _publish(admin, ["Two."]) == "2026-12-15.2"
    clock.shift(timedelta(days=1))

    assert await _publish(admin, ["Three."]) == "2026-12-16"


async def test_going_back_to_older_rules_is_still_a_new_version(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """Students who accepted the first text must agree again when it comes back."""
    first = await _publish(admin, ["One."])
    await _publish(admin, ["Two."])
    student = client_as(await make_student(db_session, terms_version=first))

    third = await _publish(admin, ["One."])

    assert third == "2026-12-15.3"
    assert (await _me_terms(student))["must_accept"] is True


# --- who may call it -----------------------------------------------------------------------------


async def test_signed_out_callers_are_refused(
    db_session: AsyncSession, client: httpx.AsyncClient
) -> None:
    """A read is ``401``; a write without a session never gets past the CSRF check (``403``)."""
    assert (await client.get(PATH)).status_code == 401
    resp = await client.post(PATH, json=await _body(client, NEW_RULES))
    assert (resp.status_code, resp.json()["error_code"]) == (403, "CSRF_FAILED")
    assert await _version_count(db_session) == 0


async def test_students_cannot_read_the_admin_view(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    resp = await client_as(await make_student(db_session)).get(PATH)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")


async def test_a_demoted_super_admin_cannot_publish_with_the_same_cookie(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A demoted Super admin keeps their cookie but loses the page on the next request."""
    super_admin = await make_staff(db_session)
    client = client_as(super_admin)
    super_admin.role = Role.VIEW_ONLY
    await db_session.flush()

    resp = await client.post(PATH, json=await _body(client, NEW_RULES))

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert await _version_count(db_session) == 0


@pytest.mark.parametrize("origin", ["https://evil.example", "null", ""])
async def test_a_foreign_origin_is_refused(
    db_session: AsyncSession, admin: httpx.AsyncClient, origin: str
) -> None:
    resp = await admin.post(PATH, json=await _body(admin, NEW_RULES), headers={"Origin": origin})

    assert (resp.status_code, resp.json()["error_code"]) == (403, "CSRF_FAILED")
    assert await _version_count(db_session) == 0


async def test_a_missing_or_foreign_csrf_token_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    other = client_as(await make_staff(db_session))
    missing = await admin.post(
        PATH, json=await _body(admin, NEW_RULES), headers={"X-CSRF-Token": ""}
    )
    admin.headers["X-CSRF-Token"] = other.headers["X-CSRF-Token"]
    foreign = await admin.post(PATH, json=await _body(admin, NEW_RULES))

    for resp in (missing, foreign):
        assert (resp.status_code, resp.json()["error_code"]) == (403, "CSRF_FAILED")
    assert await _version_count(db_session) == 0


@pytest.mark.parametrize("method", ["PUT", "PATCH", "DELETE"])
async def test_other_methods_are_not_allowed(
    db_session: AsyncSession, admin: httpx.AsyncClient, method: str
) -> None:
    resp = await admin.request(method, PATH, json=await _body(admin, NEW_RULES))

    assert resp.status_code == 405
    assert await _version_count(db_session) == 0


# --- the Activity log ----------------------------------------------------------------------------


async def test_the_activity_log_shows_the_publication_with_the_role_at_the_time(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    version = await _publish(admin)

    resp = await admin.get("/api/v1/admin/audit-logs", params={"action_type": "TERMS_PUBLISHED"})

    assert resp.status_code == 200, resp.text
    (item,) = resp.json()["items"]
    assert item["summary"] == f"Sonia Mehta published new rules & regulations (version {version})"
    assert item["actor_role"] == "super_admin"
    assert item["target_label"] == "Rules & regulations"
    row = (
        await db_session.scalars(
            select(AuditLog).where(AuditLog.action_type == AuditAction.TERMS_PUBLISHED.value)
        )
    ).one()
    assert row.details["after"] == {"version": version, "rules": [ELIGIBILITY_RULE, *NEW_RULES]}


async def test_the_publisher_name_survives_on_the_admin_view(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    publisher: User = await make_staff(db_session, full_name="Sonia Mehta")
    await _publish(client_as(publisher))
    reader = client_as(await make_staff(db_session, full_name="Arjun Rao"))

    body = (await reader.get(PATH)).json()

    assert body["published_by_name"] == "Sonia Mehta"
    assert body["published_at"].endswith("+05:30")
