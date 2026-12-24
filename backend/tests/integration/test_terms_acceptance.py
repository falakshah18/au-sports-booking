"""Terms and conditions before every ID photo upload, against PostgreSQL (#150, G27, R3, ADR-014).

Sports office decision of 18 Dec 2026: the rules are part of the application. A student accepts
the current version with ``POST /me/terms`` BEFORE sending ID photos: the first time, again after
a rejection and again at a renewal. ``POST /me/onboarding`` is refused with ``403
TERMS_NOT_ACCEPTED`` until then (nothing stored). Approval does not clear the acceptance and does
not ask again: an approved student books straight away. A new published version asks everyone
again. ``GET /me`` ``terms`` says which applies and ``GET /terms`` serves the versioned text.
"""

from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.models import AuditLog, TermsVersion
from app.models.enums import Role, VerificationStatus
from app.models.user import User, tombstone_email
from app.repositories import users as users_repo
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.services.terms import current_terms
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, make_test_config
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T11:00:00+05:30"
TODAY = date(2026, 12, 14)
VERSION = "2026-12-21"  # the built-in version, written by hand
ONBOARDING = "/api/v1/me/onboarding"
ACCEPT = "/api/v1/me/terms"
ACCEPT_BODY = {"terms_accepted": True, "terms_version": VERSION, "privacy_version": "built-in"}
# The approval that started the student's last access period (well before NOW).
APPROVED_AT = datetime.fromisoformat("2026-06-10T10:00:00+05:30")
NOW_DT = datetime.fromisoformat(NOW)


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


def _photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
    }


async def _audits(db: AsyncSession, user: User, action: str) -> list[AuditLog]:
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(user.id), AuditLog.action_type == action
    )
    return list((await db.scalars(stmt.order_by(AuditLog.created_at))).all())


async def _me(client: httpx.AsyncClient) -> Any:
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _me_terms(client: httpx.AsyncClient) -> Any:
    return (await _me(client))["terms"]


async def _approve(
    db: AsyncSession, client_as: ClientAs, student: User, **body: Any
) -> httpx.Response:
    approver = await make_staff(db, role=Role.ADMIN)
    return await client_as(approver).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED", **body}
    )


def _stored_files(storage: Path) -> list[Path]:
    return [path for path in storage.rglob("*") if path.is_file()]


def _must_accept(terms: Any) -> bool:
    return bool(terms["must_accept"])


async def _assert_nothing_stored(db: AsyncSession, student: User, storage: Path) -> None:
    """A refused upload leaves the files, the status and the photo columns as they were."""
    before = (student.verification_status, student.id_card_front_path, student.id_card_uploaded_at)
    await db.refresh(student)
    after = (student.verification_status, student.id_card_front_path, student.id_card_uploaded_at)
    assert after == before
    assert _stored_files(storage) == []


# --- The rules come before the photos -----------------------------------------------


async def test_a_new_student_must_accept_before_sending_photos(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    assert await _me_terms(client) == {
        "current_version": VERSION,
        "accepted_version": None,
        "accepted_at": None,
        "privacy_current_version": "built-in",
        "privacy_accepted_version": None,
        "privacy_accepted_at": None,
        "must_accept": True,
    }

    refused = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    await _assert_nothing_stored(db_session, student, storage)
    accepted = await client.post(ACCEPT, json=ACCEPT_BODY)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["terms"]["must_accept"] is False
    assert accepted.json()["terms"]["accepted_version"] == VERSION
    assert accepted.json()["verification_status"] == "PENDING"

    sent = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert sent.status_code == 200, sent.text
    assert sent.json()["verification_status"] == "PENDING"
    assert sent.json()["onboarding_complete"] is True
    assert sent.json()["terms"]["must_accept"] is False
    (audit,) = await _audits(db_session, student, "TERMS_ACCEPTED")
    assert audit.details["before"] == {"terms_version": None, "privacy_version": None}
    assert audit.details["after"] == {
        "terms_version": VERSION,
        "privacy_version": BUILT_IN_PRIVACY_VERSION,
    }


@pytest.mark.parametrize(
    "extra",
    [
        {"terms_accepted": "true", "terms_version": VERSION},
        {"terms_accepted": "true", "terms_version": "1999-01-01"},
        {"terms_accepted": "banana"},
    ],
)
async def test_a_terms_tick_sent_with_the_photos_does_not_count(
    db_session: AsyncSession, client_as: ClientAs, storage: Path, extra: dict[str, str]
) -> None:
    """Only ``POST /me/terms`` records an acceptance: a tick inside the upload is ignored."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)

    resp = await client_as(student).post(
        ONBOARDING, data={"consent": "true", **extra}, files=_photos()
    )

    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (None, None)
    assert await _audits(db_session, student, "TERMS_ACCEPTED") == []
    assert _stored_files(storage) == []


async def test_a_rejected_student_accepts_again_before_sending_new_photos(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    """Every upload starts with the rules, even for the same version they accepted last time."""
    student = await make_student(
        db_session, status=S.REVOKED, rejected_at=NOW_DT - timedelta(days=1)
    )
    client = client_as(student)
    assert await _me_terms(client) == {
        "current_version": VERSION,
        "accepted_version": VERSION,
        "accepted_at": (await _me_terms(client))["accepted_at"],
        "privacy_current_version": "built-in",
        "privacy_accepted_version": "built-in",
        "privacy_accepted_at": (await _me_terms(client))["privacy_accepted_at"],
        "must_accept": True,
    }

    refused = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200
    sent = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())
    assert sent.status_code == 200, sent.text
    assert sent.json()["verification_status"] == "PENDING"
    assert sent.json()["terms"]["must_accept"] is False


async def test_an_expired_student_accepts_again_at_every_renewal(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        verified_until=TODAY - timedelta(days=4),
        approved_at=APPROVED_AT,
    )
    client = client_as(student)
    assert _must_accept(await _me_terms(client)) is True

    refused = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert (refused.status_code, refused.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    # The rules step never changes the status: they are still expired until their photos are in.
    accepted = await client.post(ACCEPT, json=ACCEPT_BODY)
    assert accepted.json()["verification_status"] == "EXPIRED"
    assert accepted.json()["terms"]["must_accept"] is False
    sent = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())
    assert sent.status_code == 200, sent.text
    assert sent.json()["verification_status"] == "PENDING"


async def test_a_waiting_student_changing_their_photos_is_not_asked_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Swapping photos inside one application keeps the acceptance they gave for it."""
    student = await make_student(db_session, status=S.PENDING)
    client = client_as(student)
    assert _must_accept(await _me_terms(client)) is False

    resp = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert resp.status_code == 200, resp.text


async def test_a_second_rejection_makes_the_student_accept_again(
    db_session: AsyncSession, client_as: ClientAs, storage: Path, frozen_time: FreezeTime
) -> None:
    """Accept, upload, rejected, accept, upload, rejected: each round needs its own acceptance."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    reviewer = await make_staff(db_session, role=Role.ADMIN)
    for round_ in range(2):
        # The clock moves between the steps, as it does for real (the frozen one would tie).
        frozen_time(NOW_DT + timedelta(hours=round_))
        assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200
        frozen_time(NOW_DT + timedelta(hours=round_, minutes=10))
        sent = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())
        assert sent.status_code == 200, sent.text
        await db_session.refresh(student)
        frozen_time(NOW_DT + timedelta(hours=round_, minutes=20))
        rejected = await client_as(reviewer).patch(
            f"/api/v1/admin/users/{student.id}/status",
            json={"status": "REVOKED", "reason_code": "PHOTO_UNCLEAR", "reason": "Retake it."},
        )
        assert rejected.status_code == 200, rejected.text
        assert _must_accept(await _me_terms(client)) is True
        again = await client.post(ONBOARDING, data={"consent": "true"}, files=_photos())
        assert (again.status_code, again.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")


async def test_the_upload_checks_the_terms_again_under_the_row_lock(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """New rules published between the first read and the lock: nothing is stored."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    assert (await client_as(student).post(ACCEPT, json=ACCEPT_BODY)).status_code == 200
    real = users_repo.get_for_update

    async def rules_changed_meanwhile(session: AsyncSession, user_id: Any) -> User | None:
        locked = await real(session, user_id)
        assert locked is not None
        locked.terms_version = "2026-01-01"
        return locked

    monkeypatch.setattr(users_repo, "get_for_update", rules_changed_meanwhile)

    resp = await client_as(student).post(ONBOARDING, data={"consent": "true"}, files=_photos())

    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert _stored_files(storage) == []


# --- Approval keeps the acceptance -----------------------------------------------


async def test_approval_keeps_the_acceptance_and_does_not_ask_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=APPROVED_AT, terms_version=VERSION
    )

    resp = await _approve(db_session, client_as, student)

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert (student.terms_accepted_at, student.terms_version) == (APPROVED_AT, VERSION)
    (audit,) = await _audits(db_session, student, "ID_APPROVED")
    assert "terms_version" not in audit.details["before"]
    assert "terms_version" not in audit.details["after"]
    assert await _me_terms(client_as(student)) == {
        "current_version": VERSION,
        "accepted_version": VERSION,
        "accepted_at": "2026-06-10T10:00:00+05:30",
        "privacy_current_version": "built-in",
        "privacy_accepted_version": "built-in",
        "privacy_accepted_at": "2026-06-10T10:00:00+05:30",
        "must_accept": False,
    }


async def test_a_student_who_never_accepted_the_rules_cannot_be_approved(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    # Only a student whose photos predate the rules gate (migration 0025 cleared every stored
    # acceptance) can be waiting without one; they agree in the app first.
    student = await make_student(db_session, status=S.PENDING, terms_accepted_at=None)

    resp = await _approve(db_session, client_as, student)

    assert (resp.status_code, resp.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert resp.json()["message"] == (
        "This student hasn't agreed to the terms and conditions yet. The app asks them to agree "
        "when they next open it; you can approve them after that."
    )
    await db_session.refresh(student)
    assert student.verification_status == S.PENDING


async def test_a_student_who_accepted_an_older_version_is_approved(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    # Open item 23 (19 Dec 2026): rules published after they accepted never block the approval.
    student = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=APPROVED_AT, terms_version="2026-01-01"
    )

    resp = await _approve(db_session, client_as, student)

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.verification_status == S.APPROVED
    # The acceptance on file is kept as it was, so the app still asks for the current version
    # before the first booking.
    assert (student.terms_accepted_at, student.terms_version) == (APPROVED_AT, "2026-01-01")
    assert _must_accept(await _me_terms(client_as(student))) is True


async def test_a_re_approval_after_rejection_is_not_refused_for_the_terms(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Reversing a mistaken rejection: they accepted before the photos that were rejected."""
    student = await make_student(
        db_session,
        status=S.REVOKED,
        approved_at=APPROVED_AT,
        rejected_at=APPROVED_AT + timedelta(days=1),
        rejection_code="PHOTO_UNCLEAR",
        rejection_message="Please retake the photo.",
    )

    resp = await _approve(db_session, client_as, student, expected_status="REVOKED")

    assert resp.status_code == 200, resp.text
    assert _must_accept(await _me_terms(client_as(student))) is False


async def test_bulk_approval_keeps_acceptances_and_skips_only_a_student_who_never_accepted(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.ADMIN)
    accepted = await make_student(db_session, status=S.PENDING)
    older = await make_student(
        db_session, status=S.PENDING, terms_accepted_at=APPROVED_AT, terms_version="2026-01-01"
    )
    never = await make_student(db_session, status=S.PENDING, terms_accepted_at=None)
    body = {
        "students": [
            {
                "user_id": str(s.id),
                "expected_id_card_uploaded_at": s.id_card_uploaded_at.isoformat(),  # type: ignore[union-attr]
            }
            for s in (accepted, older, never)
        ]
    }

    resp = await client_as(approver).post("/api/v1/admin/users/bulk-approve", json=body)

    assert resp.status_code == 200, resp.text
    assert [item["id"] for item in resp.json()["approved"]] == [str(accepted.id), str(older.id)]
    assert resp.json()["skipped"] == [{"id": str(never.id), "reason": "INCOMPLETE"}]
    await db_session.refresh(accepted)
    await db_session.refresh(older)
    assert accepted.terms_version == VERSION
    assert older.terms_version == "2026-01-01"
    assert _must_accept(await _me_terms(client_as(accepted))) is False
    assert _must_accept(await _me_terms(client_as(older))) is True


async def test_an_approved_student_who_accepted_is_not_asked_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.APPROVED, approved_at=APPROVED_AT)

    assert _must_accept(await _me_terms(client_as(student))) is False


# --- A new published version -----------------------------------------------


async def test_a_newly_published_version_asks_every_approved_student_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)  # approved, accepted the built-in version
    client = client_as(student)
    assert (await _me_terms(client))["must_accept"] is False
    db_session.add(TermsVersion(version="2026-12-18.2", rules=["Be kind.", "Be on time."]))
    await db_session.flush()

    terms = await _me_terms(client)

    assert terms == {
        "current_version": "2026-12-18.2",
        "accepted_version": VERSION,
        "accepted_at": terms["accepted_at"],
        "privacy_current_version": "built-in",
        "privacy_accepted_version": "built-in",
        "privacy_accepted_at": terms["privacy_accepted_at"],
        "must_accept": True,
    }
    stale = await client.post(ACCEPT, json=ACCEPT_BODY)
    assert (stale.status_code, stale.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    fresh = await client.post(
        ACCEPT,
        json={
            "terms_accepted": True,
            "terms_version": "2026-12-18.2",
            "privacy_version": "built-in",
        },
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["terms"]["must_accept"] is False
    assert fresh.json()["terms"]["accepted_version"] == "2026-12-18.2"
    # Accepting is not an approval or a renewal: the status and expiry stay as they were.
    assert fresh.json()["verification_status"] == "APPROVED"
    await db_session.refresh(student)
    assert student.verified_until == TODAY + timedelta(days=180)


async def test_a_new_version_asks_a_waiting_student_who_keeps_their_place_in_the_queue(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.PENDING)
    client = client_as(student)
    db_session.add(TermsVersion(version="2026-12-18.2", rules=["Be kind."]))
    await db_session.flush()

    terms = await _me_terms(client)
    assert (terms["current_version"], terms["must_accept"]) == ("2026-12-18.2", True)
    uploaded_at = student.id_card_uploaded_at
    # Agreeing needs no new photos and keeps the place in the queue ...
    fresh = await client.post(
        ACCEPT,
        json={
            "terms_accepted": True,
            "terms_version": "2026-12-18.2",
            "privacy_version": "built-in",
        },
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["verification_status"] == "PENDING"
    await db_session.refresh(student)
    assert student.id_card_uploaded_at == uploaded_at
    assert (await _approve(db_session, client_as, student)).status_code == 200


async def test_a_new_version_never_holds_up_the_approval_of_a_waiting_student(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    # ... but the desk need not wait for it (open item 23, 19 Dec 2026).
    student = await make_student(db_session, status=S.PENDING)
    db_session.add(TermsVersion(version="2026-12-18.2", rules=["Be kind."]))
    await db_session.flush()

    resp = await _approve(db_session, client_as, student)

    assert resp.status_code == 200, resp.text
    terms = await _me_terms(client_as(student))
    assert (terms["accepted_version"], terms["must_accept"]) == (VERSION, True)


# --- POST /me/terms -----------------------------------------------


@pytest.mark.parametrize("status", [S.PENDING, S.APPROVED, S.REVOKED, S.EXPIRED])
async def test_any_student_can_accept_whatever_their_status(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    student = await make_student(db_session, status=status)

    resp = await client_as(student).post(ACCEPT, json=ACCEPT_BODY)

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == status.value
    assert resp.json()["terms"]["must_accept"] is False


async def test_accepting_twice_records_one_audit_row_and_keeps_the_first_time(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)

    assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200
    await db_session.refresh(student)
    first_at = student.terms_accepted_at
    frozen_time("2026-12-14T15:00:00+05:30")
    assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200

    await db_session.refresh(student)
    assert student.terms_accepted_at == first_at
    assert len(await _audits(db_session, student, "TERMS_ACCEPTED")) == 1


async def test_a_student_cannot_grow_the_audit_log_by_repeating_the_acceptance(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, status=S.APPROVED)
    client = client_as(student)

    for _ in range(5):
        assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200

    # An approved student who already accepted the current version owes nothing: no row at all.
    assert await _audits(db_session, student, "TERMS_ACCEPTED") == []


async def test_a_rejected_student_who_accepted_before_the_rejection_records_again(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The repeat is only a no-op while nothing is owed: after a rejection it is owed again."""
    student = await make_student(
        db_session,
        status=S.REVOKED,
        rejected_at=NOW_DT - timedelta(hours=1),
        terms_accepted_at=NOW_DT - timedelta(days=1),
    )

    for _ in range(2):
        assert (await client_as(student).post(ACCEPT, json=ACCEPT_BODY)).status_code == 200

    assert len(await _audits(db_session, student, "TERMS_ACCEPTED")) == 1
    await db_session.refresh(student)
    assert student.terms_accepted_at == NOW_DT


@pytest.mark.parametrize(
    ("change", "status", "code"),
    [
        pytest.param("gone", 401, "UNAUTHENTICATED", id="deleted-meanwhile"),
        pytest.param("anonymised", 401, "UNAUTHENTICATED", id="personal-data-deleted-meanwhile"),
        # Staff accept the rules too (ADR-017), but a personal-account Super admin never books.
        pytest.param("personal", 403, "FORBIDDEN_ROLE", id="made-personal-super-admin-meanwhile"),
    ],
)
async def test_the_acceptance_checks_the_account_again_under_the_row_lock(
    db_session: AsyncSession,
    client_as: ClientAs,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
    status: int,
    code: str,
) -> None:
    """The account changed between the route's check and the lock: nothing is recorded."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    client = client_as(student)
    real = users_repo.get_for_update

    async def changed_meanwhile(session: AsyncSession, user_id: Any) -> User | None:
        locked = await real(session, user_id)
        assert locked is not None
        if change == "gone":
            return None
        if change == "anonymised":
            locked.email = tombstone_email(locked.id)
        else:
            locked.role = Role.SUPER_ADMIN
            locked.email = "someone.personal@gmail.com"
        return locked

    monkeypatch.setattr(users_repo, "get_for_update", changed_meanwhile)

    resp = await client.post(ACCEPT, json=ACCEPT_BODY)

    assert (resp.status_code, resp.json()["error_code"]) == (status, code)
    monkeypatch.undo()
    await db_session.rollback()
    assert await _audits(db_session, student, "TERMS_ACCEPTED") == []


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_accept_the_rules_before_they_book(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    """ADR-017 (19 Dec 2026): staff who play accept the same rules, once per version."""
    staff = await make_staff(db_session, role=role)
    client = client_as(staff)

    resp = await client.post(ACCEPT, json=ACCEPT_BODY)

    assert resp.status_code == 200, resp.text
    terms = resp.json()["terms"]
    assert terms["accepted_version"] == VERSION
    assert terms["must_accept"] is False
    assert resp.json()["verification_status"] == "APPROVED"
    assert resp.json()["role"] == role
    (row,) = await _audits(db_session, staff, "TERMS_ACCEPTED")
    assert row.actor_id == staff.id
    assert row.actor_role == role
    # A repeat records nothing more.
    assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200
    assert len(await _audits(db_session, staff, "TERMS_ACCEPTED")) == 1


# --- GET /me and GET /terms -----------------------------------------------


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_see_the_rules_they_owe_in_me(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    """Staff with an AU account owe the current rules before booking (ADR-017)."""
    staff = await make_staff(db_session, role=role)
    assert await _me_terms(client_as(staff)) == {
        "current_version": VERSION,
        "accepted_version": None,
        "accepted_at": None,
        "privacy_current_version": "built-in",
        "privacy_accepted_version": None,
        "privacy_accepted_at": None,
        "must_accept": True,
    }


@pytest.mark.parametrize("role", [Role.STUDENT, Role.SUPER_ADMIN, Role.ADMIN])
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
    assert resp.json() == {"version": VERSION, "rules": list(current.rules)}
    assert "no-show" not in " ".join(resp.json()["rules"]).lower()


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
