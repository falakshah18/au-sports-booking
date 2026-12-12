"""SUPER_ADMIN_EMAILS bootstrap at first sign-in, pre-created staff, CLI, startup warning (#29).

Sign-ins go through ``FakeGoogleVerifier`` (no Google or GCP project involved). The bootstrap
emails below are made-up placeholders.
"""

import logging
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.google import get_google_verifier
from app.cli import EXIT_OK, EXIT_REFUSED, build_parser, run_grant_super_admin
from app.core.config import AppConfig
from app.db.session import get_session
from app.main import create_app
from app.models.audit_log import AuditLog
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.models.user import User
from app.services.bootstrap import warn_if_no_super_admin
from tests.conftest import TEST_BASE_URL, MakeUser, make_test_config
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

ALLOWED_ORIGIN = "http://localhost:5173"
BOSS = "boss.example@ahduni.edu.in"
OTHER_BOSS = "other.example@ahduni.edu.in"
STUDENT_EMAIL = "student.example@ahduni.edu.in"
STAFF_EMAIL = "reena.example@ahduni.edu.in"
TOKEN = "header.payload.signature"  # noqa: S105 (the fake verifier ignores it)
ALL_PERMISSIONS = [
    "block_courts",
    "delete_id_photos",
    "manage_bookings",
    "manage_setup",
    "manage_staff",
    "review_ids",
    "view_audit_log",
    "view_bookings",
    "view_dashboard",
    "view_history",
]


@pytest.fixture
def test_config() -> AppConfig:
    """Config whose bootstrap list is mixed-case and space-padded, with a duplicate."""
    return make_test_config(
        SUPER_ADMIN_EMAILS=f" Boss.Example@AhDuni.edu.in , {OTHER_BOSS},, {BOSS} "
    )


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


@pytest.fixture
def verifier(test_app: FastAPI) -> FakeGoogleVerifier:
    fake = FakeGoogleVerifier(au_identity(email=BOSS, name="Boss Example"))
    test_app.dependency_overrides[get_google_verifier] = lambda: fake
    return fake


@pytest.fixture
async def client(
    test_app: FastAPI, verifier: FakeGoogleVerifier
) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=test_app),
        base_url=TEST_BASE_URL,
        headers={"Origin": ALLOWED_ORIGIN},
    ) as http_client:
        yield http_client


async def _sign_in(client: httpx.AsyncClient) -> httpx.Response:
    return await client.post(GOOGLE_PATH, json={"id_token": TOKEN})


async def _user(db_session: AsyncSession, email: str) -> User:
    statement = select(User).where(User.email == email).execution_options(populate_existing=True)
    return (await db_session.execute(statement)).scalar_one()


async def _audit_rows(db_session: AsyncSession) -> list[AuditLog]:
    return list((await db_session.execute(select(AuditLog))).scalars())


async def _sign_in_with_list(
    db_session: AsyncSession, identity_email: str, emails: str
) -> httpx.Response:
    """Sign in through a second app whose SUPER_ADMIN_EMAILS is ``emails``."""
    app = create_app(make_test_config(SUPER_ADMIN_EMAILS=emails))

    async def _test_session() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_session] = _test_session
    fake = FakeGoogleVerifier(au_identity(email=identity_email))
    app.dependency_overrides[get_google_verifier] = lambda: fake
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=TEST_BASE_URL,
        headers={"Origin": ALLOWED_ORIGIN},
    ) as http_client:
        return await _sign_in(http_client)


# --- First sign-in of a bootstrap email --------------------------------------------------------


async def test_first_sign_in_of_a_listed_email_creates_a_super_admin(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    resp = await _sign_in(client)

    assert resp.status_code == 200
    user = await _user(db_session, BOSS)
    assert user.role == Role.SUPER_ADMIN
    assert user.verification_status == VerificationStatus.APPROVED
    assert user.verified_until is None
    assert user.full_name == "Boss Example"
    assert user.last_sign_in_at is not None
    body = resp.json()
    assert body["role"] == "super_admin"
    assert body["verification_status"] == "APPROVED"
    assert body["verified_until"] is None
    assert body["onboarding_complete"] is True
    assert body["permissions"] == ALL_PERMISSIONS


async def test_first_sign_in_writes_one_staff_bootstrapped_audit_row(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await _sign_in(client)

    user = await _user(db_session, BOSS)
    rows = await _audit_rows(db_session)
    assert len(rows) == 1
    row = rows[0]
    assert row.actor_id == user.id
    assert row.action_type == AuditAction.STAFF_BOOTSTRAPPED.value
    assert row.target_type == AuditTarget.USER.value
    assert row.target_id == str(user.id)
    assert row.details["source"] == "SUPER_ADMIN_EMAILS"
    assert row.details["after"] == {"role": "super_admin"}


async def test_the_session_of_a_bootstrapped_super_admin_works_for_me(
    client: httpx.AsyncClient,
) -> None:
    sign_in = await _sign_in(client)

    me = await client.get("/api/v1/me")

    assert me.status_code == 200
    assert me.json() == sign_in.json()


async def test_mixed_case_identity_email_matches_the_list(
    client: httpx.AsyncClient, db_session: AsyncSession, verifier: FakeGoogleVerifier
) -> None:
    verifier.result = au_identity(email="OTHER.Example@AHDUNI.edu.in")

    resp = await _sign_in(client)

    assert resp.status_code == 200
    assert resp.json()["role"] == "super_admin"
    assert (await _user(db_session, OTHER_BOSS)).role == Role.SUPER_ADMIN


async def test_an_email_not_in_the_list_is_a_student(
    client: httpx.AsyncClient, db_session: AsyncSession, verifier: FakeGoogleVerifier
) -> None:
    verifier.result = au_identity(email=STUDENT_EMAIL)

    resp = await _sign_in(client)

    assert resp.status_code == 200
    assert resp.json()["role"] == "student"
    assert (await _user(db_session, STUDENT_EMAIL)).role == Role.STUDENT
    assert await _audit_rows(db_session) == []


# --- Existing rows are never re-checked --------------------------------------------------------


async def test_removing_the_email_later_demotes_nobody(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await _sign_in(client)

    resp = await _sign_in_with_list(db_session, BOSS, OTHER_BOSS)

    assert resp.status_code == 200
    assert resp.json()["role"] == "super_admin"
    assert (await _user(db_session, BOSS)).role == Role.SUPER_ADMIN
    assert len(await _audit_rows(db_session)) == 1


async def test_a_second_sign_in_writes_no_second_audit_row(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await _sign_in(client)
    await _sign_in(client)

    assert len(await _audit_rows(db_session)) == 1


async def test_a_role_changed_on_staff_and_roles_stays_at_sign_in(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await _sign_in(client)
    user = await _user(db_session, BOSS)
    user.role = Role.VIEW_ONLY
    await db_session.commit()

    resp = await _sign_in(client)

    assert resp.status_code == 200
    assert resp.json()["role"] == "view_only"
    assert (await _user(db_session, BOSS)).role == Role.VIEW_ONLY
    assert len(await _audit_rows(db_session)) == 1


async def test_a_listed_email_that_is_already_a_student_stays_a_student(
    client: httpx.AsyncClient, db_session: AsyncSession, make_user: MakeUser
) -> None:
    await make_user(email=BOSS, role=Role.STUDENT)

    resp = await _sign_in(client)

    assert resp.status_code == 200
    assert resp.json()["role"] == "student"
    assert (await _user(db_session, BOSS)).role == Role.STUDENT
    assert await _audit_rows(db_session) == []


# --- Pre-created staff -------------------------------------------------------------------------


async def test_pre_created_reception_admin_signs_in_with_the_role_kept(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    make_user: MakeUser,
    verifier: FakeGoogleVerifier,
) -> None:
    verifier.result = au_identity(email=STAFF_EMAIL, name="Reena Example")
    staff = await make_user(
        email=STAFF_EMAIL, role=Role.RECEPTION_ADMIN, full_name=None, last_sign_in_at=None
    )

    resp = await _sign_in(client)

    assert resp.status_code == 200
    user = await _user(db_session, STAFF_EMAIL)
    assert user.id == staff.id
    assert user.role == Role.RECEPTION_ADMIN
    assert user.verification_status == VerificationStatus.APPROVED
    assert user.verified_until is None
    assert user.full_name == "Reena Example"
    assert user.last_sign_in_at is not None
    body: dict[str, Any] = resp.json()
    assert body["role"] == "reception_admin"
    assert body["onboarding_complete"] is True
    assert await _audit_rows(db_session) == []


async def test_a_pre_created_super_admin_row_is_not_bootstrapped_again(
    client: httpx.AsyncClient, db_session: AsyncSession, make_user: MakeUser
) -> None:
    await make_user(email=BOSS, role=Role.SUPER_ADMIN, full_name=None, last_sign_in_at=None)

    resp = await _sign_in(client)

    assert resp.status_code == 200
    assert (await _user(db_session, BOSS)).full_name == "Boss Example"
    assert await _audit_rows(db_session) == []


# --- Break-glass CLI ---------------------------------------------------------------------------


async def test_cli_creates_a_pre_created_style_super_admin(
    db_session: AsyncSession, capsys: pytest.CaptureFixture[str]
) -> None:
    code = await run_grant_super_admin(db_session, "  Boss.Example@AhDuni.edu.in ")

    assert code == EXIT_OK
    user = await _user(db_session, BOSS)
    assert user.role == Role.SUPER_ADMIN
    assert user.verification_status == VerificationStatus.APPROVED
    assert user.verified_until is None
    assert user.full_name is None
    assert user.last_sign_in_at is None
    rows = await _audit_rows(db_session)
    assert len(rows) == 1
    assert rows[0].actor_id is None
    assert rows[0].action_type == AuditAction.SUPER_ADMIN_GRANTED_CLI.value
    assert rows[0].target_type == AuditTarget.USER.value
    assert rows[0].target_id == str(user.id)
    assert rows[0].details["source"] == "cli"
    assert rows[0].details["after"]["role"] == "super_admin"
    assert "before" not in rows[0].details
    out = capsys.readouterr().out
    assert BOSS in out
    assert "Created" in out


async def test_cli_promotes_an_existing_student(
    db_session: AsyncSession, make_user: MakeUser, capsys: pytest.CaptureFixture[str]
) -> None:
    student = await make_user(
        email=STUDENT_EMAIL, role=Role.STUDENT, verification_status=VerificationStatus.APPROVED
    )
    assert student.verified_until is not None

    code = await run_grant_super_admin(db_session, STUDENT_EMAIL)

    assert code == EXIT_OK
    user = await _user(db_session, STUDENT_EMAIL)
    assert user.id == student.id
    assert user.role == Role.SUPER_ADMIN
    assert user.verification_status == VerificationStatus.APPROVED
    assert user.verified_until is None
    rows = await _audit_rows(db_session)
    assert len(rows) == 1
    assert rows[0].actor_id is None
    assert rows[0].details["source"] == "cli"
    assert rows[0].details["before"]["role"] == "student"
    assert rows[0].details["after"]["role"] == "super_admin"
    out = capsys.readouterr().out
    assert "role: student -> super_admin" in out


async def test_cli_promotes_a_view_only_staff_row_and_reapplies_safely(
    db_session: AsyncSession, make_user: MakeUser, capsys: pytest.CaptureFixture[str]
) -> None:
    await make_user(email=STUDENT_EMAIL, role=Role.VIEW_ONLY)

    first = await run_grant_super_admin(db_session, STUDENT_EMAIL)
    second = await run_grant_super_admin(db_session, STUDENT_EMAIL)

    assert first == second == EXIT_OK
    assert (await _user(db_session, STUDENT_EMAIL)).role == Role.SUPER_ADMIN
    # Every use is audited, even one that changes nothing.
    assert len(await _audit_rows(db_session)) == 2
    assert "nothing changed" in capsys.readouterr().out


@pytest.mark.parametrize(
    "email",
    [
        "someone@gmail.com",
        "someone@ahduni.edu.in.evil.com",
        "someone@sub.ahduni.edu.in",
        "ahduni.edu.in",
        "@ahduni.edu.in",
        "",
    ],
)
async def test_cli_rejects_a_non_au_email(
    db_session: AsyncSession, capsys: pytest.CaptureFixture[str], email: str
) -> None:
    count_sql = text("SELECT count(*) FROM users")
    before = (await db_session.execute(count_sql)).scalar_one()

    code = await run_grant_super_admin(db_session, email)

    assert code == EXIT_REFUSED
    assert (await db_session.execute(count_sql)).scalar_one() == before
    assert await _audit_rows(db_session) == []
    assert "Refused" in capsys.readouterr().err


def test_cli_parser_needs_an_email() -> None:
    parser = build_parser()

    assert parser.parse_args(["grant-super-admin", BOSS]).email == BOSS
    with pytest.raises(SystemExit):
        parser.parse_args(["grant-super-admin"])


# --- Startup warning ---------------------------------------------------------------------------


@pytest.fixture
def warnings_captured(caplog: pytest.LogCaptureFixture) -> Iterator[pytest.LogCaptureFixture]:
    with caplog.at_level(logging.WARNING, logger="app.services.bootstrap"):
        yield caplog


async def test_warns_when_no_super_admin_exists_and_the_list_is_empty(
    db_session: AsyncSession, warnings_captured: pytest.LogCaptureFixture
) -> None:
    warned = await warn_if_no_super_admin(db_session, [])

    assert warned is True
    assert [r.levelno for r in warnings_captured.records] == [logging.WARNING]


async def test_no_warning_when_the_list_is_not_empty(
    db_session: AsyncSession, warnings_captured: pytest.LogCaptureFixture
) -> None:
    warned = await warn_if_no_super_admin(db_session, [BOSS])

    assert warned is False
    assert warnings_captured.records == []
    assert BOSS not in warnings_captured.text


async def test_no_warning_when_a_super_admin_row_exists(
    db_session: AsyncSession, make_user: MakeUser, warnings_captured: pytest.LogCaptureFixture
) -> None:
    await make_user(role=Role.SUPER_ADMIN)

    warned = await warn_if_no_super_admin(db_session, [])

    assert warned is False
    assert warnings_captured.records == []
