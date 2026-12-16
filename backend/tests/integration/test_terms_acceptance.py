"""Terms and conditions at registration and at every renewal, against PostgreSQL (#150, G27, R3).

``POST /me/onboarding`` records an acceptance of the current version (``terms_accepted=true`` and
``terms_version`` = the version the student was shown) whenever one is due: at first registration,
at each renewal (``EXPIRED``, or re-applying after access was stopped) and whenever the version
changed. A student who already accepted the current version for this approval period (a rejected
first registration or renewal, sent again) is not asked again. ``GET /me`` says which applies
(``terms``) and ``GET /terms`` serves the versioned text. Approval needs the current version.
"""

from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import now_utc
from app.models import AuditLog
from app.models.enums import Role, VerificationStatus
from app.models.program import Program
from app.models.user import User
from app.repositories import users as users_repo
from app.services.terms import TERMS_VERSION, current_terms
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, make_test_config
from tests.factories import make_program, make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T11:00:00+05:30"
TODAY = date(2026, 12, 14)
ONBOARDING = "/api/v1/me/onboarding"
TERMS_REQUIRED = "Please tick the box to accept the terms and conditions."
TERMS_CHANGED = "The terms and conditions have changed. Please read them again and tick the box."
# A waiting student only agrees again (POST /me/terms), keeping their photos (16 Dec 2026, #86).
NOT_ACCEPTED = (
    "This student hasn't agreed to the current terms and conditions yet. The app asks them to "
    "agree when they next open it; you can approve them after that."
)
# The approval that started the student's last access period (well before NOW).
APPROVED_AT = datetime.fromisoformat("2026-06-10T10:00:00+05:30")


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _settings_and_clock(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def program(db_session: AsyncSession) -> Program:
    return await make_program(db_session, name="BTech terms")


def _photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((64, 48), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((64, 48), "PNG"), "image/png"),
    }


def _form(program: Program, *, terms: bool = True, **overrides: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "program_id": str(program.id),
        "admission_year": "2025",
        "graduation_year": "2029",
        "consent": "true",
    }
    if terms:
        data["terms_accepted"] = "true"
        data["terms_version"] = TERMS_VERSION
    data.update(overrides)
    return data


def _stored(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


async def _terms_audits(db: AsyncSession, user: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(user.id), AuditLog.action_type == "TERMS_ACCEPTED"
    )
    return list((await db.scalars(stmt.order_by(AuditLog.created_at))).all())


async def _me_terms(client: httpx.AsyncClient) -> Any:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    return resp.json()["terms"]


def _assert_refused(resp: httpx.Response, message: str) -> None:
    assert resp.status_code == 400, resp.text
    assert resp.json() == {"error_code": "INVALID_ONBOARDING", "message": message}


# --- First registration -----------------------------------------------------------------------


async def test_first_registration_records_the_version_with_one_audit_row(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    assert await _me_terms(client) == {
        "current_version": TERMS_VERSION,
        "accepted_version": None,
        "accepted_at": None,
        "must_accept": True,
    }

    resp = await client.post(ONBOARDING, data=_form(program), files=_photos())

    assert resp.status_code == 200, resp.text
    assert resp.json()["terms"] == {
        "current_version": TERMS_VERSION,
        "accepted_version": TERMS_VERSION,
        "accepted_at": NOW,
        "must_accept": False,
    }
    await db_session.refresh(student)
    assert student.terms_accepted_at == now_utc()
    assert student.terms_version == TERMS_VERSION
    (audit,) = await _terms_audits(db_session, student)
    assert audit.actor_id == student.id
    assert audit.details["before"] == {"terms_version": None}
    assert audit.details["after"] == {"terms_version": TERMS_VERSION}


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        pytest.param({"terms": False}, TERMS_REQUIRED, id="no-tick"),
        pytest.param({"terms_accepted": "false"}, TERMS_REQUIRED, id="false"),
        pytest.param({"terms_accepted": "True"}, TERMS_REQUIRED, id="True"),
        pytest.param({"terms_accepted": "1"}, TERMS_REQUIRED, id="one"),
        pytest.param({"terms_accepted": "on"}, TERMS_REQUIRED, id="on"),
        pytest.param({"terms_accepted": ""}, TERMS_REQUIRED, id="empty"),
        pytest.param({"terms_accepted": " true"}, TERMS_REQUIRED, id="padded"),
        # A version is only accepted with the tick: alone it accepts nothing.
        pytest.param(
            {"terms": False, "terms_version": TERMS_VERSION}, TERMS_REQUIRED, id="version-only"
        ),
        pytest.param(
            {"terms": False, "terms_accepted": "true"}, TERMS_CHANGED, id="tick-without-version"
        ),
        pytest.param({"terms_version": "2026-01-01"}, TERMS_CHANGED, id="old-version"),
        pytest.param({"terms_version": ""}, TERMS_CHANGED, id="empty-version"),
        pytest.param({"terms_version": f" {TERMS_VERSION}"}, TERMS_CHANGED, id="padded-version"),
        pytest.param({"terms_version": f"{TERMS_VERSION}\x00"}, TERMS_CHANGED, id="nul"),
        pytest.param({"terms_version": "x" * 50_000}, TERMS_CHANGED, id="huge-version"),
        pytest.param({"terms_version": TERMS_VERSION.upper() + "Z"}, TERMS_CHANGED, id="other"),
    ],
)
async def test_first_registration_needs_the_tick_and_the_current_version(
    db_session: AsyncSession,
    client_as: ClientAs,
    program: Program,
    storage: Path,
    overrides: dict[str, Any],
    message: str,
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    terms = overrides.pop("terms", True)

    resp = await client_as(student).post(
        ONBOARDING, data=_form(program, terms=terms, **overrides), files=_photos()
    )

    _assert_refused(resp, message)
    await db_session.refresh(student)
    assert student.terms_accepted_at is None
    assert student.terms_version is None
    assert student.id_card_front_path is None
    assert _stored(storage) == []
    assert await _terms_audits(db_session, student) == []


async def test_the_details_and_consent_are_checked_before_the_terms(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)

    no_consent = await client.post(
        ONBOARDING, data=_form(program, terms=False, consent="false"), files=_photos()
    )

    _assert_refused(no_consent, "Please tick the box to agree to us keeping your photos.")


@pytest.mark.parametrize(
    ("field", "values", "status"),
    [
        ("terms_accepted", ["false", "true"], 200),
        ("terms_accepted", ["true", "false"], 400),
        ("terms_version", ["2026-01-01", TERMS_VERSION], 200),
        ("terms_version", [TERMS_VERSION, "2026-01-01"], 400),
    ],
)
async def test_a_repeated_tick_or_version_uses_the_last_value(
    db_session: AsyncSession,
    client_as: ClientAs,
    program: Program,
    field: str,
    values: list[str],
    status: int,
) -> None:
    """Starlette's ``FormData.get`` returns the last value, as the MSW mock does."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)

    overrides: dict[str, Any] = {field: values}

    resp = await client_as(student).post(
        ONBOARDING, data=_form(program, **overrides), files=_photos()
    )

    assert resp.status_code == status, resp.text
    await db_session.refresh(student)
    assert student.terms_version == (TERMS_VERSION if status == 200 else None)


async def test_a_version_sent_as_a_file_is_refused(
    db_session: AsyncSession, client_as: ClientAs, program: Program, storage: Path
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    data = _form(program)
    del data["terms_version"]
    files = {"terms_version": ("v.txt", TERMS_VERSION.encode(), "text/plain"), **_photos()}

    resp = await client_as(student).post(ONBOARDING, data=data, files=files)

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    assert _stored(storage) == []


async def test_seven_text_fields_fit_and_an_eighth_is_an_unreadable_form(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    """The six fields plus one spare are read; more is refused before anything is processed."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    too_many = _form(program, extra_one="1", extra_two="2")

    refused = await client.post(ONBOARDING, data=too_many, files=_photos())
    sent = await client.post(ONBOARDING, data=_form(program, spare="1"), files=_photos())

    _assert_refused(refused, "We couldn't read that form. Please try again.")
    assert sent.status_code == 200, sent.text


# --- Sent again in the same approval period: not asked again ----------------------------------


async def test_a_rejected_first_registration_is_sent_again_without_ticking_again(
    db_session: AsyncSession, client_as: ClientAs, program: Program, frozen_time: FreezeTime
) -> None:
    accepted = now_utc() - timedelta(days=2)
    student = await make_student(
        db_session,
        status=S.REVOKED,
        program=program,
        terms_accepted_at=accepted,
        terms_version=TERMS_VERSION,
        rejected_at=now_utc() - timedelta(days=1),
    )
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is False

    resp = await client.post(ONBOARDING, data=_form(program, terms=False), files=_photos())

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "PENDING"
    await db_session.refresh(student)
    assert student.terms_accepted_at == accepted
    assert student.terms_version == TERMS_VERSION
    assert await _terms_audits(db_session, student) == []


async def test_a_waiting_student_changing_their_photos_is_not_asked_again(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    accepted = now_utc() - timedelta(hours=3)
    student = await make_student(
        db_session,
        status=S.PENDING,
        program=program,
        terms_accepted_at=accepted,
        terms_version=TERMS_VERSION,
    )

    resp = await client_as(student).post(
        ONBOARDING, data=_form(program, terms=False), files=_photos()
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.terms_accepted_at == accepted


async def test_ticking_again_when_not_asked_records_a_fresh_acceptance(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    student = await make_student(
        db_session,
        status=S.PENDING,
        program=program,
        terms_accepted_at=now_utc() - timedelta(days=1),
        terms_version=TERMS_VERSION,
    )

    resp = await client_as(student).post(ONBOARDING, data=_form(program), files=_photos())

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.terms_accepted_at == now_utc()
    assert len(await _terms_audits(db_session, student)) == 1


async def test_a_waiting_student_with_an_older_version_must_accept_the_new_one(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    student = await make_student(
        db_session,
        status=S.PENDING,
        program=program,
        terms_accepted_at=now_utc() - timedelta(days=1),
        terms_version="2026-01-01",
    )
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is True

    refused = await client.post(ONBOARDING, data=_form(program, terms=False), files=_photos())
    sent = await client.post(ONBOARDING, data=_form(program), files=_photos())

    _assert_refused(refused, TERMS_REQUIRED)
    assert sent.status_code == 200, sent.text
    (audit,) = await _terms_audits(db_session, student)
    assert audit.details["before"] == {"terms_version": "2026-01-01"}


# --- Renewal: always asked again --------------------------------------------------------------


async def test_a_renewal_asks_again_and_a_rejected_renewal_does_not_ask_twice(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    approver = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    first_acceptance = APPROVED_AT - timedelta(days=1)
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        program=program,
        verified_until=TODAY - timedelta(days=4),
        approved_at=APPROVED_AT,
        approved_by=approver.id,
        terms_accepted_at=first_acceptance,
        terms_version=TERMS_VERSION,
    )
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is True

    refused = await client.post(ONBOARDING, data=_form(program, terms=False), files=_photos())
    _assert_refused(refused, TERMS_REQUIRED)
    assert (await client.get("/api/v1/me")).json()["verification_status"] == "EXPIRED"

    renewed = await client.post(ONBOARDING, data=_form(program), files=_photos())
    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["terms"]["must_accept"] is False
    await db_session.refresh(student)
    assert student.terms_accepted_at == now_utc()
    (audit,) = await _terms_audits(db_session, student)
    assert audit.details["before"] == {"terms_version": TERMS_VERSION}

    rejected = await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={
            "status": "REVOKED",
            "reason_code": "PHOTO_UNCLEAR",
            "reason": "Your photo is blurry or too dark. Please retake it in good light.",
            "expected_status": "PENDING",
        },
    )
    assert rejected.status_code == 200, rejected.text
    assert (await _me_terms(client))["must_accept"] is False

    again = await client.post(ONBOARDING, data=_form(program, terms=False), files=_photos())

    assert again.status_code == 200, again.text
    assert len(await _terms_audits(db_session, student)) == 1


async def test_a_lapsed_approval_not_yet_swept_is_a_renewal(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    student = await make_student(
        db_session,
        status=S.APPROVED,
        program=program,
        verified_until=TODAY - timedelta(days=1),
        approved_at=APPROVED_AT,
        terms_accepted_at=APPROVED_AT - timedelta(days=1),
        terms_version=TERMS_VERSION,
    )

    resp = await client_as(student).post(
        ONBOARDING, data=_form(program, terms=False), files=_photos()
    )

    _assert_refused(resp, TERMS_REQUIRED)


async def test_re_applying_after_access_was_stopped_asks_again(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    student = await make_student(
        db_session,
        status=S.REVOKED,
        program=program,
        approved_at=APPROVED_AT,
        terms_accepted_at=APPROVED_AT - timedelta(days=1),
        terms_version=TERMS_VERSION,
        rejected_at=now_utc() - timedelta(days=3),
    )
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is True

    resp = await client.post(ONBOARDING, data=_form(program, terms=False), files=_photos())

    _assert_refused(resp, TERMS_REQUIRED)


# --- Attacks: IST midnight, the row lock ----------------------------------------------------


@pytest.mark.parametrize(
    ("instant", "must_accept"),
    [
        # verified_until = 13 Dec: still approved until 23:59:59 IST, a renewal from 00:00 IST.
        ("2026-12-13T18:29:59Z", False),
        ("2026-12-13T18:30:00Z", True),
    ],
)
async def test_the_renewal_tick_starts_at_ist_midnight_not_utc_midnight(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    instant: str,
    must_accept: bool,
) -> None:
    student = await make_student(
        db_session,
        status=S.APPROVED,
        verified_until=date(2026, 12, 13),
        approved_at=APPROVED_AT,
        terms_accepted_at=APPROVED_AT - timedelta(days=1),
        terms_version=TERMS_VERSION,
    )
    frozen_time(instant)

    assert (await _me_terms(client_as(student)))["must_accept"] is must_accept


async def test_the_terms_are_checked_again_under_the_row_lock(
    db_session: AsyncSession,
    client_as: ClientAs,
    program: Program,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A change between the first check and the lock (e.g. a new version, R3) is not missed."""
    student = await make_student(
        db_session,
        status=S.REVOKED,
        program=program,
        terms_accepted_at=now_utc() - timedelta(days=1),
        terms_version=TERMS_VERSION,
    )
    real = users_repo.get_for_update

    async def changed_meanwhile(session: AsyncSession, user_id: Any) -> User | None:
        locked = await real(session, user_id)
        assert locked is not None
        locked.terms_version = "2026-01-01"
        return locked

    monkeypatch.setattr(users_repo, "get_for_update", changed_meanwhile)

    resp = await client_as(student).post(
        ONBOARDING, data=_form(program, terms=False), files=_photos()
    )

    # Refused under the lock: the transaction is rolled back and the new files are deleted.
    _assert_refused(resp, TERMS_REQUIRED)
    assert _stored(storage) == []


# --- GET /me and GET /terms -------------------------------------------------------------------


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_staff_have_no_terms_in_me(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)
    assert await _me_terms(client_as(staff)) is None


async def test_an_approved_student_is_not_asked_again_for_the_current_version(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    accepted = APPROVED_AT - timedelta(days=1)
    student = await make_student(
        db_session,
        status=S.APPROVED,
        approved_at=APPROVED_AT,
        terms_accepted_at=accepted,
        terms_version=TERMS_VERSION,
    )

    assert await _me_terms(client_as(student)) == {
        "current_version": TERMS_VERSION,
        "accepted_version": TERMS_VERSION,
        "accepted_at": "2026-06-09T10:00:00+05:30",
        "must_accept": False,
    }


@pytest.mark.parametrize("role", [Role.STUDENT, Role.SUPER_ADMIN, Role.VIEW_ONLY])
async def test_get_terms_serves_the_current_version_to_anyone_signed_in(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    user = (
        await make_student(db_session, status=S.PENDING, with_id_card=False)
        if role == Role.STUDENT
        else await make_staff(db_session, role=role)
    )

    resp = await client_as(user).get("/api/v1/terms")

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    current = current_terms()
    assert resp.json() == {"version": current.version, "rules": list(current.rules)}


async def test_get_terms_needs_a_session(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/terms")
    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("method", ["post", "put", "patch", "delete"])
async def test_get_terms_is_read_only(
    db_session: AsyncSession, client_as: ClientAs, method: str
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    resp = await getattr(client_as(student), method)("/api/v1/terms")
    assert resp.status_code == 405


# --- Approval ---------------------------------------------------------------------------------


async def test_approval_is_refused_with_a_message_naming_the_terms(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.SUPER_ADMIN)
    student = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=None, terms_version=None
    )

    resp = await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "APPROVED", "expected_status": "PENDING"},
    )

    assert resp.status_code == 400, resp.text
    assert resp.json() == {"error_code": "INVALID_ONBOARDING", "message": NOT_ACCEPTED}


async def test_bulk_approval_skips_only_the_student_without_the_current_version(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    ready = await make_student(db_session, status=S.PENDING)
    old = await make_student(db_session, status=S.PENDING, terms_version="2026-01-01")
    body = {
        "students": [
            {
                "user_id": str(s.id),
                "expected_id_card_uploaded_at": s.id_card_uploaded_at.isoformat(),  # type: ignore[union-attr]
            }
            for s in (ready, old)
        ]
    }

    resp = await client_as(approver).post("/api/v1/admin/users/bulk-approve", json=body)

    assert resp.status_code == 200, resp.text
    assert [item["id"] for item in resp.json()["approved"]] == [str(ready.id)]
    assert resp.json()["skipped"] == [{"id": str(old.id), "reason": "INCOMPLETE"}]
    await db_session.refresh(old)
    assert old.verification_status == S.PENDING


async def test_an_approver_can_renew_at_the_desk_with_the_current_version_on_file(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Approving an EXPIRED student directly (no new photos) needs the current version only.

    The fresh tick at each renewal is asked when the student sends their details; a renewal done
    by an approver at the Reception Desk (approve, or #42 "Extend access") has no tick to ask.
    """
    approver = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        approved_at=APPROVED_AT,
        terms_accepted_at=APPROVED_AT - timedelta(days=1),
        terms_version=TERMS_VERSION,
    )

    resp = await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "APPROVED", "expected_status": "EXPIRED"},
    )

    assert resp.status_code == 200, resp.text


# --- The first-sign-in rules gate (#86, S-14) -------------------------------------------------


async def test_a_new_student_who_agreed_at_the_gate_is_not_asked_again_with_their_photos(
    db_session: AsyncSession, client_as: ClientAs, program: Program
) -> None:
    """The frontend's gate (/terms, ``POST /me/terms``) comes before Your details: the photos step
    then sends no tick, and the API must accept that without a second acceptance or audit row."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    body = {"terms_accepted": True, "terms_version": TERMS_VERSION}

    agreed = await client.post("/api/v1/me/terms", json=body)

    assert agreed.status_code == 200, agreed.text
    assert agreed.json()["onboarding_complete"] is False
    assert agreed.json()["terms"]["must_accept"] is False
    sent = await client.post(ONBOARDING, data=_form(program, terms=False), files=_photos())
    assert sent.status_code == 200, sent.text
    assert sent.json()["terms"]["must_accept"] is False
    assert len(await _terms_audits(db_session, student)) == 1


async def test_a_new_student_who_skipped_the_gate_must_still_tick_with_their_photos(
    db_session: AsyncSession, client_as: ClientAs, program: Program, storage: Path
) -> None:
    """Deep-linking past the gate (or calling the API directly) skips nothing: no acceptance on
    file means the photos are refused until the terms are ticked."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)

    resp = await client_as(student).post(
        ONBOARDING, data=_form(program, terms=False), files=_photos()
    )

    _assert_refused(resp, TERMS_REQUIRED)
    assert _stored(storage) == []


async def test_an_expired_student_without_photos_still_owes_the_terms_after_agreeing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Why the frontend never gates an EXPIRED student (photos deleted, onboarding incomplete):
    every renewal asks on the photos step, so ``POST /me/terms`` leaves ``must_accept`` true and a
    gate before Your details would send them back to itself forever."""
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        with_id_card=False,
        verified_until=TODAY - timedelta(days=4),
        approved_at=APPROVED_AT,
    )
    client = client_as(student)

    agreed = await client.post(
        "/api/v1/me/terms", json={"terms_accepted": True, "terms_version": TERMS_VERSION}
    )

    assert agreed.status_code == 200, agreed.text
    assert agreed.json()["onboarding_complete"] is False
    assert agreed.json()["terms"]["must_accept"] is True
