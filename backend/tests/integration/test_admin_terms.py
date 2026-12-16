"""``GET/POST /api/v1/admin/terms``: Super admins publish the rules & regulations (R3, #89).

Publishing creates a new terms version: students must accept it again (``GET /me``
``terms.must_accept``), booking is refused until they do, and ``GET /terms`` serves the new text.
"""

from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, TermsVersion
from app.models.enums import AuditAction, Role, VerificationStatus
from app.services.terms import TERMS_VERSION, current_terms
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/terms"
NOW = "2026-12-15T10:00:00+05:30"
ALUMNI = (
    "Alumni, past students and past faculty are not allowed to play; outside members and "
    "family are not allowed to play."
)
NEW_RULES = ["Wear sportswear.", "You are responsible for your own equipment."]
# The eligibility rule is locked (decided 16 Dec 2026, #89): always first, never edited.
PUBLISHED = [ALUMNI, *NEW_RULES]
BUILT_IN_EDITABLE = [rule for rule in current_terms().rules if rule != ALUMNI]
STALE = (
    "Someone else published new rules since you opened this page. Reload to see them; your "
    "changes stay in the editor."
)


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _body(client: httpx.AsyncClient, rules: object) -> dict[str, object]:
    """A publish body based on the version the caller reads now (the built-in one when the caller
    may not read it), as the editor sends it (decided 16 Dec 2026)."""
    current = await client.get(PATH)
    version = current.json().get("version", TERMS_VERSION) if current.status_code == 200 else None
    return {"rules": rules, "based_on_version": version or TERMS_VERSION}


async def _versions(db: AsyncSession) -> list[TermsVersion]:
    return list((await db.scalars(select(TermsVersion).order_by(TermsVersion.id))).all())


async def _audits(db: AsyncSession) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.action_type == AuditAction.TERMS_PUBLISHED.value)
    return list((await db.scalars(stmt)).all())


async def test_before_any_publication_the_built_in_text_is_current(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, full_name="Sonia Mehta")

    resp = await client_as(admin).get(PATH)

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json() == {
        "version": TERMS_VERSION,
        "locked_rules": [ALUMNI],
        "rules": BUILT_IN_EDITABLE,
        "published_at": None,
        "published_by_name": None,
    }


async def test_publishing_creates_a_new_version_students_then_see(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, full_name="Sonia Mehta")
    student = await make_student(db_session)
    student.terms_version = TERMS_VERSION
    await db_session.commit()

    resp = await client_as(admin).post(PATH, json=await _body(client_as(admin), NEW_RULES))

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["version"] == "2026-12-15"
    assert body["rules"] == NEW_RULES
    assert body["locked_rules"] == [ALUMNI]
    assert body["published_by_name"] == "Sonia Mehta"
    assert body["published_at"] is not None
    # GET /terms serves it, and the student must accept the new version.
    student_client = client_as(student)
    served = await student_client.get("/api/v1/terms")
    assert served.json() == {"version": "2026-12-15", "rules": PUBLISHED}
    terms = (await student_client.get("/api/v1/me")).json()["terms"]
    assert terms["current_version"] == "2026-12-15"
    assert terms["accepted_version"] == TERMS_VERSION
    assert terms["must_accept"] is True
    # The admin page now shows the published version.
    again = await client_as(admin).get(PATH)
    assert again.json()["version"] == "2026-12-15"
    assert again.json()["published_by_name"] == "Sonia Mehta"


async def test_publishing_writes_one_audit_row_with_before_and_after(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    await client_as(admin).post(PATH, json=await _body(client_as(admin), NEW_RULES))

    (audit,) = await _audits(db_session)
    assert audit.actor_id == admin.id
    assert audit.actor_role == Role.SUPER_ADMIN.value
    assert audit.target_type == "terms"
    assert audit.target_id == "2026-12-15"
    assert audit.details["before"] == {
        "version": TERMS_VERSION,
        "rules": list(current_terms().rules),
    }
    assert audit.details["after"] == {"version": "2026-12-15", "rules": PUBLISHED}


async def test_the_same_rules_again_publish_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    client = client_as(admin)
    assert (await client.post(PATH, json=await _body(client, NEW_RULES))).status_code == 201

    again = await client.post(PATH, json=await _body(client, NEW_RULES))

    assert again.status_code == 200, again.text
    assert again.json()["version"] == "2026-12-15"
    assert len(await _versions(db_session)) == 1
    assert len(await _audits(db_session)) == 1


async def test_publishing_the_built_in_rules_unchanged_is_a_no_op(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    client = client_as(admin)

    # As the editor sends them (without the locked line), or with it: both change nothing.
    for rules in (BUILT_IN_EDITABLE, list(current_terms().rules)):
        resp = await client.post(PATH, json=await _body(client, rules))
        assert resp.status_code == 200, resp.text
        assert resp.json()["rules"] == BUILT_IN_EDITABLE
    assert await _versions(db_session) == []


async def test_a_second_change_on_the_same_day_gets_a_numbered_version(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    client = client_as(admin)
    await client.post(PATH, json=await _body(client, NEW_RULES))

    resp = await client.post(PATH, json=await _body(client, [*NEW_RULES, "Be kind."]))

    assert resp.status_code == 201, resp.text
    assert resp.json()["version"] == "2026-12-15.2"
    assert [v.version for v in await _versions(db_session)] == ["2026-12-15", "2026-12-15.2"]
    assert (await client_as(admin).get(PATH)).json()["rules"] == [*NEW_RULES, "Be kind."]
    assert (await _versions(db_session))[-1].rules == [ALUMNI, *NEW_RULES, "Be kind."]


async def test_a_version_never_repeats_the_built_in_version(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-14T10:00:00+05:30")  # the built-in version's date
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(PATH, json=await _body(client_as(admin), NEW_RULES))

    assert resp.status_code == 201, resp.text
    assert resp.json()["version"] == f"{TERMS_VERSION}.2"


async def test_the_eligibility_rule_is_always_first_and_never_dropped(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Decided 16 Dec 2026 (#89): a Super admin can't remove or edit the eligibility rule. The
    server keeps it as the first rule whatever the editor sends: left out, moved or repeated."""
    admin = await make_staff(db_session)
    client = client_as(admin)

    for rules, version in (
        (["Wear sportswear."], "2026-12-15"),
        (["Be kind.", f"  {ALUMNI}\u200b ", "Wear sportswear.", ALUMNI], "2026-12-15.2"),
    ):
        resp = await client.post(PATH, json=await _body(client, rules))
        assert resp.status_code == 201, resp.text
        assert resp.json()["version"] == version
        assert resp.json()["locked_rules"] == [ALUMNI]
        assert ALUMNI not in resp.json()["rules"]
        served = (await client_as(await make_student(db_session)).get("/api/v1/terms")).json()
        assert served["rules"][0] == ALUMNI
        assert served["rules"].count(ALUMNI) == 1
    assert [v.rules for v in await _versions(db_session)] == [
        [ALUMNI, "Wear sportswear."],
        [ALUMNI, "Be kind.", "Wear sportswear."],
    ]


async def test_only_the_eligibility_rule_is_refused_with_a_message_naming_it(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(PATH, json=await _body(client_as(admin), [ALUMNI]))

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    assert "eligibility rule" in resp.text
    assert await _versions(db_session) == []


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({}, id="missing"),
        pytest.param({"rules": []}, id="empty-list"),
        pytest.param({"rules": ["   "]}, id="blank"),
        pytest.param({"rules": ["ok", ""]}, id="empty-line"),
        pytest.param({"rules": ["x" * 501]}, id="too-long"),
        pytest.param({"rules": ["ok"] * 41}, id="too-many"),
        pytest.param({"rules": "one rule"}, id="not-a-list"),
        pytest.param({"rules": [1]}, id="not-text"),
        pytest.param({"rules": ["a\x00b"]}, id="nul"),
        pytest.param({"rules": ["a\u202eb"]}, id="direction-control"),
        pytest.param({"rules": ["ok"], "version": "9"}, id="extra-key"),
    ],
)
async def test_bad_bodies_are_refused_and_nothing_is_saved(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(PATH, json={"based_on_version": TERMS_VERSION, **body})

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    assert await _versions(db_session) == []
    assert await _audits(db_session) == []


async def test_rules_are_trimmed_and_keep_their_order(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(
        PATH, json=await _body(client_as(admin), ["  Second  ", "First\u200b"])
    )

    assert resp.json()["rules"] == ["Second", "First"]


@pytest.mark.parametrize("role", [Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_other_staff_roles_are_refused(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)
    client = client_as(staff)

    for resp in (
        await client.get(PATH),
        await client.post(PATH, json=await _body(client, NEW_RULES)),
    ):
        assert resp.status_code == 403, resp.text
        assert resp.json()["error_code"] == "FORBIDDEN_ROLE"
    assert await _versions(db_session) == []


async def test_students_and_signed_out_callers_are_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=VerificationStatus.APPROVED)

    resp = await client_as(student).post(PATH, json=await _body(client_as(student), NEW_RULES))

    assert resp.status_code == 403, resp.text
    count = await db_session.scalar(select(func.count()).select_from(TermsVersion))
    assert count == 0


# --- concurrent edits: based_on_version (decided 16 Dec 2026, #89) ------------------------------


async def test_publishing_based_on_an_older_version_is_refused_and_publishes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Two Super admins open the editor on the same version; the second to publish is told that
    someone else published first, instead of silently replacing their rules."""
    first = client_as(await make_staff(db_session))
    second = client_as(await make_staff(db_session))
    opened = {"based_on_version": TERMS_VERSION}
    assert (await first.post(PATH, json={**opened, "rules": NEW_RULES})).status_code == 201

    resp = await second.post(PATH, json={**opened, "rules": ["Bring your own racket."]})

    assert resp.status_code == 409, resp.text
    assert resp.json() == {"error_code": "TERMS_VERSION_CHANGED", "message": STALE}
    assert resp.headers["cache-control"] == "no-store"
    assert [v.version for v in await _versions(db_session)] == ["2026-12-15"]
    assert len(await _audits(db_session)) == 1
    # After reloading, the same draft publishes on top of the new version.
    again = await second.post(
        PATH, json={"based_on_version": "2026-12-15", "rules": ["Bring your own racket."]}
    )
    assert again.status_code == 201, again.text
    assert again.json()["version"] == "2026-12-15.2"


async def test_a_version_that_never_existed_is_refused_as_changed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(
        PATH, json={"based_on_version": "1999-01-01", "rules": NEW_RULES}
    )

    assert (resp.status_code, resp.json()["error_code"]) == (409, "TERMS_VERSION_CHANGED")
    assert await _versions(db_session) == []


async def test_the_same_rules_again_from_an_older_version_still_change_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A retry after a lost response (or the other admin published exactly this): nothing would
    be overwritten, so it is the usual ``200`` no-op, not a ``409``."""
    admin = client_as(await make_staff(db_session))
    body = {"based_on_version": TERMS_VERSION, "rules": NEW_RULES}
    assert (await admin.post(PATH, json=body)).status_code == 201

    resp = await admin.post(PATH, json=body)

    assert resp.status_code == 200, resp.text
    assert resp.json()["version"] == "2026-12-15"
    assert len(await _versions(db_session)) == 1


@pytest.mark.parametrize(
    "based_on",
    [
        pytest.param(None, id="null"),
        pytest.param(20261214, id="number"),
        pytest.param("", id="empty"),
        pytest.param("x" * 21, id="longer-than-a-version"),
        pytest.param(["2026-12-14"], id="list"),
    ],
)
async def test_a_bad_based_on_version_is_422(
    db_session: AsyncSession, client_as: ClientAs, based_on: object
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(
        PATH, json={"based_on_version": based_on, "rules": NEW_RULES}
    )

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    assert await _versions(db_session) == []


async def test_based_on_version_is_required(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(PATH, json={"rules": NEW_RULES})

    assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    assert await _versions(db_session) == []
