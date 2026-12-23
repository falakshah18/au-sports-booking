"""Attacks on ``/api/v1/admin/terms`` and the student gate a publication starts (R3, #89; #86).

Every held defence is pinned here: odd bodies, limits at and past the edge, Unicode, CSRF,
methods, callers without the role, IST dates at midnight, the Activity log row; and, end to end
through a real publication, that booking is refused for an approved student who accepted only the
older version until they accept the new one (``POST /me/terms``), and that a publication never
holds up an approval, a bulk approval or a renewal at the desk (open item 23, 19 Dec 2026): any
agreement on file is enough for each (the renewal too, 19 Dec 2026), and only a student with no
agreement at all is held.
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
from app.services.terms import TERMS_VERSION, current_terms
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
            "companions": 0,
        },
    )


async def _accept(client: httpx.AsyncClient, version: object) -> httpx.Response:
    return await client.post(
        "/api/v1/me/terms",
        json={"terms_accepted": True, "terms_version": version, "privacy_version": "built-in"},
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
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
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


async def test_a_publication_never_holds_up_the_approval_of_a_waiting_student(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """Open item 23 (19 Dec 2026): rules published after a student accepted never block the
    desk. The waiting student is approved at once, keeps their photos and the acceptance they
    made, and agrees to the new version in the app before their first booking (the booking gate,
    which stays)."""
    venue = await make_venue(db_session, await make_sport(db_session))
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    waiting = await make_student(db_session, status=S.PENDING)
    accepted_at = waiting.terms_accepted_at
    photos = (waiting.id_card_front_path, waiting.id_card_back_path, waiting.id_card_uploaded_at)
    student = client_as(waiting)
    version = await _publish(admin)
    terms = await _me_terms(student)
    assert (terms["current_version"], terms["must_accept"]) == (version, True)

    approved = await desk.patch(
        f"/api/v1/admin/users/{waiting.id}/status", json={"status": "APPROVED"}
    )

    assert approved.status_code == 200, approved.text
    assert approved.json()["verification_status"] == "APPROVED"
    await db_session.refresh(waiting)
    assert (
        waiting.id_card_front_path,
        waiting.id_card_back_path,
        waiting.id_card_uploaded_at,
    ) == photos
    # Approval never writes an acceptance for the student.
    assert (waiting.terms_accepted_at, waiting.terms_version) == (accepted_at, TERMS_VERSION)
    assert (await _me_terms(student))["must_accept"] is True
    refused = await _book(student, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await _accept(student, version)).status_code == 200
    assert (await _book(student, venue.id)).status_code == 201


async def test_a_publication_never_holds_up_bulk_approval(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """Open item 23: "Select several" approves students who accepted an older version too; only a
    student who never accepted the rules for this application is left out (INCOMPLETE)."""
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    older = await make_student(db_session, status=S.PENDING)
    never = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=None, terms_version=None
    )
    version = await _publish(admin)
    fresh = await make_student(db_session, status=S.PENDING, terms_version=version)
    body = {
        "students": [
            {
                "user_id": str(s.id),
                "expected_id_card_uploaded_at": s.id_card_uploaded_at.isoformat(),  # type: ignore[union-attr]
            }
            for s in (older, never, fresh)
        ]
    }

    resp = await desk.post("/api/v1/admin/users/bulk-approve", json=body)

    assert resp.status_code == 200, resp.text
    assert {item["id"] for item in resp.json()["approved"]} == {str(older.id), str(fresh.id)}
    assert resp.json()["skipped"] == [{"id": str(never.id), "reason": "INCOMPLETE"}]


@pytest.mark.parametrize("how", ["approve", "extend"])
async def test_a_desk_renewal_takes_any_agreement_on_file_even_after_a_publication(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient, how: str
) -> None:
    """Product owner, 19 Dec 2026: the agreement the student gave before their access ended (an
    older version, since a Super admin has published new rules) is enough to renew at the desk.
    Booking still asks for the new version."""
    venue = await make_venue(db_session, await make_sport(db_session))
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    expired = await make_student(db_session, status=S.EXPIRED, verified_until=date(2026, 12, 10))
    student = client_as(expired)
    version = await _publish(admin)
    path = f"/api/v1/admin/users/{expired.id}"

    if how == "approve":
        renewed = await desk.patch(f"{path}/status", json={"status": "APPROVED"})
    else:
        renewed = await desk.patch(f"{path}/verification", json={"verified_until": "2027-06-15"})

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"
    assert (await _me_terms(student))["must_accept"] is True
    refused = await _book(student, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await _accept(student, version)).status_code == 200
    assert (await _book(student, venue.id)).status_code == 201


@pytest.mark.parametrize("how", ["approve", "extend"])
async def test_a_desk_renewal_with_no_agreement_on_file_is_held(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient, how: str
) -> None:
    """Attack: staff cannot renew a student who never agreed to any rules (nor slip one in by
    sending fields the endpoint does not take); the student agrees in the app first."""
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    expired = await make_student(
        db_session, status=S.EXPIRED, verified_until=date(2026, 12, 10), terms_accepted_at=None
    )
    await _publish(admin)
    path = f"/api/v1/admin/users/{expired.id}"
    sneaky = {"terms_accepted_at": NOW, "terms_version": TERMS_VERSION}

    if how == "approve":
        held = await desk.patch(f"{path}/status", json={"status": "APPROVED"})
        smuggled = await desk.patch(f"{path}/status", json={"status": "APPROVED", **sneaky})
    else:
        held = await desk.patch(f"{path}/verification", json={"verified_until": "2027-06-15"})
        smuggled = await desk.patch(
            f"{path}/verification", json={"verified_until": "2027-06-15", **sneaky}
        )

    assert (held.status_code, held.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert smuggled.status_code in (400, 422)
    await db_session.refresh(expired)
    assert expired.verification_status == S.EXPIRED
    assert expired.terms_accepted_at is None and expired.terms_version is None


@pytest.mark.parametrize("how", ["approve", "extend"])
async def test_rules_published_after_a_renewal_acceptance_never_hold_up_the_desk(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient, how: str
) -> None:
    """Open item 23: the student accepted for this renewal, then a Super admin published new
    rules. The desk renews ("Approve" or "Extend access" with a date) without waiting; the
    student agrees to the new version before booking."""
    venue = await make_venue(db_session, await make_sport(db_session))
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    expired = await make_student(db_session, status=S.EXPIRED, verified_until=date(2026, 12, 10))
    student = client_as(expired)
    assert (await _accept(student, TERMS_VERSION)).status_code == 200
    version = await _publish(admin)
    assert (await _me_terms(student))["must_accept"] is True
    path = f"/api/v1/admin/users/{expired.id}"

    if how == "approve":
        renewed = await desk.patch(f"{path}/status", json={"status": "APPROVED"})
    else:
        renewed = await desk.patch(f"{path}/verification", json={"verified_until": "2027-06-15"})

    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["verification_status"] == "APPROVED"
    refused = await _book(student, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await _accept(student, version)).status_code == 200
    assert (await _book(student, venue.id)).status_code == 201


async def test_staff_owe_the_new_rules_only_to_book_after_a_publication(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """Staff who play accept each new version before booking (ADR-017); their staff pages never
    depend on it."""
    desk_user = await make_staff(db_session, role=Role.ADMIN)
    desk = client_as(desk_user)
    old_version = (await desk.get("/api/v1/me")).json()["terms"]["current_version"]
    accepted = await desk.post(
        "/api/v1/me/terms",
        json={"terms_accepted": True, "terms_version": old_version, "privacy_version": "built-in"},
    )
    assert accepted.json()["terms"]["must_accept"] is False

    await _publish(admin)

    terms = (await desk.get("/api/v1/me")).json()["terms"]
    assert terms["must_accept"] is True
    assert terms["accepted_version"] == old_version
    assert (await desk.get("/api/v1/admin/home")).status_code == 200


# --- bodies --------------------------------------------------------------------------------------


async def test_the_limits_themselves_publish(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    rules = [f"{n:02d}" + "x" * (TERMS_RULE_MAX_LENGTH - 2) for n in range(TERMS_RULES_MAX_COUNT)]

    resp = await admin.post(PATH, json=await _body(admin, rules))

    assert resp.status_code == 201, resp.text
    assert resp.json()["rules"] == rules
    # Exactly what was sent: no rule is locked since 16 Dec 2026.
    stored = (await db_session.scalars(select(TermsVersion.rules))).one()
    assert stored == rules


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
    assert (await student.get("/api/v1/terms")).json()["rules"] == [rule]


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
    super_admin.role = Role.ADMIN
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
    assert row.details["after"] == {"version": version, "rules": NEW_RULES}


async def test_the_publisher_name_survives_on_the_admin_view(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    publisher: User = await make_staff(db_session, full_name="Sonia Mehta")
    await _publish(client_as(publisher))
    reader = client_as(await make_staff(db_session, full_name="Arjun Rao"))

    body = (await reader.get(PATH)).json()

    assert body["published_by_name"] == "Sonia Mehta"
    assert body["published_at"].endswith("+05:30")


# --- #291: sports rules in the built-in text, no alumni sentence, nothing locked -----------------

ALUMNI = (
    "Alumni, past students and past faculty are not allowed to play; outside members and family "
    "are not allowed to play."
)
# Two of the built-in sports rules (Sports Handbook 2026-27, terms version 2026-12-21).
SPORTS_RULES = [
    "Wear proper sports attire and suitable sports shoes. Use non-marking shoes on indoor "
    "courts; shoes with spikes or heels are not allowed on courts.",
    "Liquor, cigarettes, drugs and other intoxicants are prohibited in the sports complex.",
]


async def test_a_fresh_install_serves_the_sports_rules_and_no_alumni_sentence_to_both_views(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """Nothing published yet: the student's terms page and the Super admin's editor show the
    same built-in text, with the sports rules, no alumni sentence and no locked line."""
    served = (await client_as(await make_student(db_session)).get("/api/v1/terms")).json()
    editor = (await admin.get(PATH)).json()

    assert served == {"version": TERMS_VERSION, "rules": list(current_terms().rules)}
    assert editor["version"] == TERMS_VERSION
    assert editor["locked_rules"] == []
    assert editor["rules"] == served["rules"]
    assert editor["published_at"] is None
    assert all(rule in served["rules"] for rule in SPORTS_RULES)
    assert not any("alumni" in rule.lower() for rule in served["rules"])


@pytest.mark.parametrize(
    "old_version",
    [
        # #291: the 18 Dec text had the alumni sentence and no sports rules.
        pytest.param("2026-12-18", id="18-dec"),
        # 21 Dec 2026: the rules were rewritten to follow the Sports Handbook 2026-27, so everyone
        # who agreed to the 19 Dec text agrees again at their next booking (TODO.md, deploy note).
        pytest.param("2026-12-19", id="19-dec"),
    ],
)
async def test_an_acceptance_of_an_older_built_in_text_no_longer_counts(
    db_session: AsyncSession, client_as: ClientAs, old_version: str
) -> None:
    """The built-in text changed, so its version changed: a student who agreed to an older
    built-in text agrees again before booking, and cannot re-accept the old version."""
    assert old_version != TERMS_VERSION
    venue = await make_venue(db_session, await make_sport(db_session))
    student = client_as(await make_student(db_session, terms_version=old_version))

    terms = await _me_terms(student)
    assert terms["accepted_version"] == old_version
    assert (terms["current_version"], terms["must_accept"]) == (TERMS_VERSION, True)
    refused = await _book(student, venue.id)
    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    stale = await _accept(student, old_version)
    assert (stale.status_code, stale.json()["error_code"]) == (400, "INVALID_ONBOARDING")

    assert (await _accept(student, TERMS_VERSION)).status_code == 200
    assert (await _book(student, venue.id)).status_code == 201


async def test_a_version_published_before_291_keeps_the_alumni_sentence_as_an_editable_rule(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    """A database that already has a published version starting with the (then locked) alumni
    sentence: after #291 it is an ordinary rule in the editor, and publishing without it removes
    it from what students read."""
    publisher = await make_staff(db_session, full_name="Earlier Admin")
    db_session.add(
        TermsVersion(version="2026-12-17", rules=[ALUMNI, "Be kind."], published_by=publisher.id)
    )
    await db_session.commit()
    student = client_as(await make_student(db_session))

    before = (await admin.get(PATH)).json()
    assert (before["version"], before["locked_rules"]) == ("2026-12-17", [])
    assert before["rules"] == [ALUMNI, "Be kind."]

    version = await _publish(admin, ["Be kind.", *SPORTS_RULES])

    served = (await student.get("/api/v1/terms")).json()
    assert served == {"version": version, "rules": ["Be kind.", *SPORTS_RULES]}
    assert (await _me_terms(student))["must_accept"] is True


async def test_the_alumni_sentence_is_an_ordinary_rule_a_super_admin_can_add_and_remove(
    db_session: AsyncSession, client_as: ClientAs, admin: httpx.AsyncClient
) -> None:
    student = client_as(await make_student(db_session))

    with_it = await _publish(admin, ["Be kind.", ALUMNI])
    assert (await student.get("/api/v1/terms")).json()["rules"] == ["Be kind.", ALUMNI]
    view = (await admin.get(PATH)).json()
    assert (view["version"], view["locked_rules"], view["rules"]) == (
        with_it,
        [],
        ["Be kind.", ALUMNI],
    )

    await _publish(admin, ["Be kind."])

    assert (await student.get("/api/v1/terms")).json()["rules"] == ["Be kind."]
    assert await _version_count(db_session) == 2


@pytest.mark.parametrize(
    "rules",
    [
        pytest.param([], id="empty"),
        pytest.param([" ", "\u200b"], id="blank-and-invisible"),
    ],
)
async def test_nothing_left_to_publish_is_refused_and_saves_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient, rules: list[str]
) -> None:
    resp = await admin.post(PATH, json=await _body(admin, rules))

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    assert await _version_count(db_session) == 0
