"""GET /api/v1/admin/users/{id}/id-card/{side} against PostgreSQL and a temporary storage (#36)."""

import logging
import os
import uuid
from pathlib import Path

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.models.enums import Role
from app.models.user import User
from app.storage.id_cards import write_id_card
from tests import imaging
from tests.conftest import ClientAs, make_test_config
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

NOT_FOUND = {"error_code": "NOT_FOUND", "message": "We couldn't find that photo."}


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


def url(user_id: uuid.UUID | str, side: str = "front") -> str:
    return f"/api/v1/admin/users/{user_id}/id-card/{side}"


async def student_with_photos(
    db: AsyncSession, storage: Path
) -> tuple[User, bytes, bytes, str, str]:
    front = imaging.encode((64, 48), "WEBP")
    back = imaging.encode((48, 64), "WEBP")
    front_path = write_id_card(front, storage)
    back_path = write_id_card(back, storage)
    student = await make_student(db, id_card_front_path=front_path, id_card_back_path=back_path)
    return student, front, back, front_path, back_path


async def test_approver_gets_the_stored_bytes_with_no_cache_headers(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, back, _, _ = await student_with_photos(db_session, storage)
    admin = await make_staff(db_session)

    for side, expected in (("front", front), ("back", back)):
        resp = await client_as(admin).get(url(student.id, side))

        assert resp.status_code == 200
        assert resp.content == expected
        assert resp.headers["content-type"] == "image/webp"
        assert resp.headers["cache-control"] == "no-store, private"
        assert resp.headers["pragma"] == "no-cache"
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert resp.headers["content-disposition"] == f'inline; filename="id-{side}.webp"'
        assert resp.headers["cross-origin-resource-policy"] == "same-origin"
        # frame-ancestors on every response (#31): the photo is never framed by another site.
        assert (
            resp.headers["content-security-policy"]
            == "default-src 'none'; frame-ancestors 'none'; sandbox"
        )
        assert resp.headers["referrer-policy"] == "no-referrer"
        # The route's own values and the API middleware's defaults never add a second copy.
        for name in (
            "content-security-policy",
            "x-content-type-options",
            "cache-control",
            "cross-origin-resource-policy",
            "referrer-policy",
        ):
            assert len(resp.headers.get_list(name)) == 1, name
        assert resp.headers["content-length"] == str(len(expected))
        assert "etag" not in resp.headers
        assert "last-modified" not in resp.headers


async def test_stored_bytes_are_never_sniffed_as_a_page(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    # Uploads are re-encoded to WebP, but even a tampered file holding HTML must not render as a
    # page: the type is fixed, sniffing is off and the sandbox CSP blocks scripts (#31 audit).
    page = b"<!doctype html><html><script>alert(document.cookie)</script></html>"
    student = await make_student(
        db_session,
        id_card_front_path=write_id_card(page, storage),
        id_card_back_path=write_id_card(page, storage),
    )
    admin = await make_staff(db_session)

    resp = await client_as(admin).get(url(student.id))

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/webp"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["content-disposition"] == 'inline; filename="id-front.webp"'
    csp = resp.headers["content-security-policy"]
    assert "sandbox" in csp
    assert "default-src 'none'" in csp


async def test_reception_admin_is_allowed_view_only_and_students_are_not(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, *_ = await student_with_photos(db_session, storage)
    reception = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    viewer = await make_staff(db_session, role=Role.VIEW_ONLY)
    other = await make_student(db_session)

    ok = await client_as(reception).get(url(student.id))
    view_only = await client_as(viewer).get(url(student.id))
    own = await client_as(student).get(url(student.id))
    other_student = await client_as(other).get(url(student.id))

    assert ok.status_code == 200
    assert ok.content == front
    assert view_only.status_code == 403
    assert view_only.json()["error_code"] == "FORBIDDEN_ROLE"
    assert own.status_code == 403
    assert own.json()["error_code"] == "FORBIDDEN"
    assert other_student.status_code == 403
    assert other_student.content != front


async def test_signed_out_is_401(
    db_session: AsyncSession, client: httpx.AsyncClient, storage: Path
) -> None:
    student, front, *_ = await student_with_photos(db_session, storage)

    resp = await client.get(url(student.id))

    assert resp.status_code == 401
    assert resp.content != front


async def test_reception_admin_loses_access_when_removed_from_id_approver_roles(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, *_ = await student_with_photos(db_session, storage)
    reception = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    client = client_as(reception)
    assert (await client.get(url(student.id))).status_code == 200

    await db_session.execute(text("UPDATE system_settings SET id_approver_roles = '{super_admin}'"))

    resp = await client.get(url(student.id))
    assert resp.status_code == 403
    assert resp.json()["error_code"] == "FORBIDDEN_ROLE"


async def test_permission_is_checked_before_the_target_or_any_file(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    viewer = await make_staff(db_session, role=Role.VIEW_ONLY)
    missing_target = await client_as(viewer).get(url(uuid.uuid4()))
    bad_side = await client_as(viewer).get(url(uuid.uuid4(), "left"))

    assert missing_target.status_code == 403
    assert bad_side.status_code == 403


async def test_every_miss_is_the_same_404(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, *_ = await student_with_photos(db_session, storage)
    admin = await make_staff(db_session)
    staff_target = await make_staff(db_session, role=Role.VIEW_ONLY)
    no_photos = await make_student(db_session, with_id_card=False)
    client = client_as(admin)

    responses = [
        await client.get(url(uuid.uuid4())),
        await client.get(url(staff_target.id)),
        await client.get(url(admin.id)),
        await client.get(url(no_photos.id)),
        await client.get(url(student.id, "left")),
        await client.get(url(student.id, "FRONT")),
    ]

    for resp in responses:
        assert resp.status_code == 404
        assert resp.json() == NOT_FOUND


async def test_a_non_uuid_id_is_not_served(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).get(url("not-a-uuid", "front"))

    assert resp.status_code in (404, 422)


async def test_missing_file_is_404_with_an_error_log_and_no_path(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    student, _, _, front_path, _ = await student_with_photos(db_session, storage)
    (storage / front_path).unlink()
    admin = await make_staff(db_session)

    with caplog.at_level(logging.INFO):
        resp = await client_as(admin).get(url(student.id))

    assert resp.status_code == 404
    assert resp.json() == NOT_FOUND
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(errors) == 1
    assert front_path not in resp.text
    assert front_path not in caplog.text
    assert str(storage) not in caplog.text
    assert str(storage) not in resp.text


@pytest.mark.parametrize(
    "bad_path",
    [
        "../../etc/passwd",
        "/etc/passwd",
        "ab/../../x.webp",
        "AB/" + "0" * 32 + ".webp",
        "ab/" + "0" * 32 + ".webp\n",
        "ab/" + "0" * 32 + ".png",
    ],
)
async def test_a_malformed_stored_path_is_never_served(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    caplog: pytest.LogCaptureFixture,
    bad_path: str,
) -> None:
    secret = storage.parent / "secret.webp"
    secret.write_bytes(b"secret")
    # The CHECK constraint refuses these paths, so lift it for this transaction only.
    await db_session.execute(text("ALTER TABLE users DROP CONSTRAINT ck_users_id_card_path_format"))
    student = await make_student(db_session, id_card_front_path=bad_path)
    admin = await make_staff(db_session)

    with caplog.at_level(logging.INFO):
        resp = await client_as(admin).get(url(student.id))

    assert resp.status_code == 404
    assert resp.json() == NOT_FOUND
    assert b"secret" not in resp.content
    assert bad_path not in caplog.text


@pytest.mark.skipif(os.name == "nt", reason="symlinks need privileges on Windows")
async def test_a_symlink_out_of_the_root_is_never_served(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    outside = storage.parent / "outside.webp"
    outside.write_bytes(b"outside")
    rel = "ab/" + "1" * 32 + ".webp"
    (storage / "ab").mkdir()
    (storage / rel).symlink_to(outside)
    student = await make_student(db_session, id_card_front_path=rel)
    admin = await make_staff(db_session)

    resp = await client_as(admin).get(url(student.id))

    assert resp.status_code == 404
    assert b"outside" not in resp.content


async def test_view_is_logged_without_any_path(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    student, _, _, front_path, _ = await student_with_photos(db_session, storage)
    admin = await make_staff(db_session)

    with caplog.at_level(logging.INFO):
        resp = await client_as(admin).get(url(student.id))

    assert resp.status_code == 200
    views = [r for r in caplog.records if r.getMessage() == "ID card photo viewed"]
    assert len(views) == 1
    record = views[0]
    assert record.__dict__["actor_id"] == str(admin.id)
    assert record.__dict__["student_id"] == str(student.id)
    assert record.__dict__["side"] == "front"
    assert front_path not in caplog.text
    assert str(storage) not in caplog.text


async def test_the_link_in_the_admin_record_is_this_route(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, *_ = await student_with_photos(db_session, storage)
    admin = await make_staff(db_session)
    client = client_as(admin)

    record = (await client.get(f"/api/v1/admin/users/{student.id}")).json()
    resp = await client.get(record["front_photo_url"])

    assert resp.status_code == 200
    assert resp.content == front
