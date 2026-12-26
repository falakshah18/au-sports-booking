"""POST /api/v1/me/onboarding against PostgreSQL and a temporary storage directory (#35).

Photos are built in memory (``tests/imaging.py``); the storage root is ``tmp_path``, so the tests
can assert exactly which files exist after each request.
"""

import io
import logging
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import now_utc, today_ist
from app.models.enums import RejectionCode, Role, VerificationStatus
from app.models.user import User
from app.repositories import users as users_repo
from app.services import onboarding as onboarding_service
from app.services.id_card_images import MAX_FILE_BYTES
from app.storage.id_cards import is_valid_relative_path, write_id_card
from tests import imaging
from tests.conftest import ClientAs, MakeUser, make_test_config

pytestmark = pytest.mark.db

PATH = "/api/v1/me/onboarding"
ME_PATH = "/api/v1/me"
CSRF_FAILED = {"error_code": "CSRF_FAILED", "message": "Please refresh the page and try again."}


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    """The app under test stores photos in this test's own directory."""
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


def stored_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


def top_level_names(directory: Path) -> list[str]:
    return sorted(p.name for p in directory.iterdir())


def any_named(directory: Path, fragment: str) -> bool:
    return any(fragment in p.name for p in directory.rglob("*"))


def fields(**overrides: str) -> dict[str, str]:
    """The form fields: only ``consent`` since migration 0025 (no programme or year)."""
    values = {"consent": "true"}
    values.update(overrides)
    return values


def photos(
    front: bytes | None = None,
    back: bytes | None = None,
    *,
    front_name: str = "front.jpg",
    front_type: str = "image/jpeg",
) -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": (front_name, front or imaging.encode((640, 480), "JPEG"), front_type),
        "back_image": ("back.png", back or imaging.encode((640, 480), "PNG"), "image/png"),
    }


async def upload(
    client: httpx.AsyncClient,
    files: dict[str, tuple[str, bytes, str]] | None = None,
    /,
    **overrides: str,
) -> httpx.Response:
    return await client.post(PATH, data=fields(**overrides), files=files or photos())


async def reload(session: AsyncSession, user: User) -> User:
    await session.refresh(user)
    return user


def assert_error(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code
    return body


# --- Happy paths -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("front", "back"),
    [
        (imaging.encode((800, 600), "JPEG"), imaging.encode((800, 600), "PNG")),
        (imaging.encode((800, 600), "WEBP"), imaging.heic()),
    ],
)
async def test_first_upload_stores_two_webp_files_and_queues_the_check(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    front: bytes,
    back: bytes,
) -> None:
    student = await make_user()
    client = client_as(student)

    resp = await upload(client, photos(front, back))

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["verification_status"] == "PENDING"
    assert body["onboarding_complete"] is True
    assert "program" not in body and "admission_year" not in body
    assert body["id_card_uploaded_at"] is not None
    assert body["rejection"] is None
    assert "id_card_front_path" not in body
    assert body == (await client.get(ME_PATH)).json()

    row = await reload(db_session, student)
    assert row.verification_status == VerificationStatus.PENDING
    assert row.id_card_front_path and row.id_card_back_path
    assert row.id_card_front_path != row.id_card_back_path
    for rel in (row.id_card_front_path, row.id_card_back_path):
        assert is_valid_relative_path(rel)  # random name, never the user id or file name
        assert str(student.id) not in rel
        assert (storage / rel).is_file()
        with Image.open(storage / rel) as out:
            assert out.format == "WEBP"
            assert not {"exif", "icc_profile", "xmp"} & set(out.info)
    assert len(stored_files(storage)) == 2
    assert row.id_card_consent_at is not None
    assert row.id_card_uploaded_at is not None
    assert (row.program_id, row.admission_year) == (None, None)


async def test_the_filename_and_content_type_are_ignored(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    tmp_path: Path,
) -> None:
    student = await make_user()
    traversal = photos(
        imaging.encode((640, 480), "PNG"),
        front_name="../../../evil.pdf",
        front_type="application/pdf",
    )

    resp = await upload(client_as(student), traversal)

    assert resp.status_code == 200, resp.text
    row = await reload(db_session, student)
    assert row.id_card_front_path is not None
    assert is_valid_relative_path(row.id_card_front_path)
    assert len(stored_files(storage)) == 2
    # Nothing was written next to, or above, the storage directory.
    assert top_level_names(tmp_path) == ["id-cards"]
    assert not any_named(tmp_path, "evil")


async def test_phone_photos_with_a_thumbnail_or_a_trailer_are_accepted(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    """Phones embed an EXIF thumbnail and append data after the picture's end (Samsung, MPF);
    the completeness check must not refuse them. The smallest allowed photo (400 px) passes."""
    front = imaging.jpeg_with_embedded_thumbnail() + b"SEFH" + b"\x00" * 2048 + b"SEFT"
    back = imaging.encode((400, 400), "PNG")

    resp = await upload(client_as(await make_user()), photos(front, back))

    assert resp.status_code == 200, resp.text
    assert len(stored_files(storage)) == 2


async def test_exif_gps_is_stripped_and_the_photo_is_upright(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
) -> None:
    student = await make_user()
    source = imaging.jpeg_with_gps_and_rotation((4000, 3000))

    resp = await upload(client_as(student), photos(front=source))

    assert resp.status_code == 200, resp.text
    row = await reload(db_session, student)
    assert row.id_card_front_path is not None
    data = (storage / row.id_card_front_path).read_bytes()
    assert imaging.GPS_MARKER not in data
    with Image.open(io.BytesIO(data)) as out:
        assert out.size == (1200, 1600)  # rotated upright, long edge 1600
        assert len(out.getexif()) == 0
        assert not {"exif", "icc_profile", "xmp"} & set(out.info)


@pytest.mark.parametrize(("orientation", "expected"), [(1, (1600, 1200)), (6, (1200, 1600))])
async def test_a_48_mp_phone_jpeg_is_accepted_upright(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    orientation: int,
    expected: tuple[int, int],
) -> None:
    """S-01: a full-size photo from a 48 MP phone camera still goes through (decoded by libjpeg
    at half size, one photo at a time), under the 5 MB limit."""
    exif = Image.Exif()
    exif[0x0112] = orientation
    front = imaging.encode((8064, 6048), "JPEG", quality=70, exif=exif)
    assert len(front) <= MAX_FILE_BYTES
    student = await make_user()

    resp = await upload(client_as(student), photos(front=front, back=imaging.heic((4032, 3024))))

    assert resp.status_code == 200, resp.text
    row = await reload(db_session, student)
    assert row.id_card_front_path and row.id_card_back_path
    with Image.open(storage / row.id_card_front_path) as out:
        assert out.size == expected
    with Image.open(storage / row.id_card_back_path) as out:
        assert out.size == (1600, 1200)  # a 12 MP HEIC


async def test_a_5k_screenshot_png_is_accepted(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    resp = await upload(client_as(await make_user()), photos(back=imaging.png_rgba(5120, 2880)))
    assert resp.status_code == 200, resp.text
    assert len(stored_files(storage)) == 2


@pytest.mark.parametrize("status", [VerificationStatus.PENDING, VerificationStatus.EXPIRED])
async def test_allowed_states_can_upload(
    make_user: MakeUser,
    client_as: ClientAs,
    status: VerificationStatus,
) -> None:
    student = await make_user(verification_status=status)
    resp = await upload(client_as(student))
    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "PENDING"


async def test_an_effectively_expired_student_can_re_verify(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs
) -> None:
    # Stored APPROVED, but verified_until passed and the nightly job has not run yet (#37).
    student = await make_user(
        verification_status=VerificationStatus.APPROVED,
        verified_until=today_ist() - timedelta(days=1),
    )
    resp = await upload(client_as(student))
    assert resp.status_code == 200, resp.text
    row = await reload(db_session, student)
    assert row.verification_status == VerificationStatus.PENDING
    assert row.verified_until == today_ist() - timedelta(days=1)  # kept as history


async def test_re_upload_after_rejection_replaces_files_and_hides_the_rejection(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
) -> None:
    staff = await make_user(role=Role.ADMIN)
    old_front = write_id_card(b"old-front", storage)
    old_back = write_id_card(b"old-back", storage)
    student = await make_user(
        verification_status=VerificationStatus.REVOKED,
        id_card_front_path=old_front,
        id_card_back_path=old_back,
        id_card_uploaded_at=now_utc() - timedelta(days=3),
        id_card_consent_at=now_utc() - timedelta(days=3),
        rejection_code=RejectionCode.PHOTO_UNCLEAR,
        rejection_message="Blurry",
        rejected_at=now_utc() - timedelta(days=1),
        rejected_by=staff.id,
    )

    resp = await upload(client_as(student))

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"] is None
    row = await reload(db_session, student)
    assert row.verification_status == VerificationStatus.PENDING
    # The student no longer sees it (/me above); the approver still does as previous_rejection
    # until an approval clears it (decision G16).
    assert (row.rejection_code, row.rejection_message) == (RejectionCode.PHOTO_UNCLEAR, "Blurry")
    assert row.rejected_by == staff.id
    assert {row.id_card_front_path, row.id_card_back_path}.isdisjoint({old_front, old_back})
    assert not (storage / old_front).exists()
    assert not (storage / old_back).exists()
    assert len(stored_files(storage)) == 2


async def test_pending_student_can_send_new_photos(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
) -> None:
    client = client_as(await make_user())
    assert (await upload(client)).status_code == 200
    first = stored_files(storage)
    assert (await upload(client)).status_code == 200
    second = stored_files(storage)
    assert len(first) == len(second) == 2
    assert set(first).isdisjoint(second)  # new random names every time


# --- Refused callers and details ---------------------------------------------------------------


async def test_approved_student_is_refused(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
) -> None:
    student = await make_user(verification_status=VerificationStatus.APPROVED)
    resp = await upload(client_as(student))
    body = assert_error(resp, 400, "INVALID_ONBOARDING")
    assert body["message"] == "Your ID is already approved."
    assert stored_files(storage) == []
    assert (await reload(db_session, student)).verification_status == VerificationStatus.APPROVED


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_are_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path, role: Role
) -> None:
    resp = await upload(client_as(await make_user(role=role)))
    assert_error(resp, 403, "FORBIDDEN_ROLE")
    assert stored_files(storage) == []


async def test_signed_out_is_refused(client: httpx.AsyncClient) -> None:
    resp = await client.post(PATH, data=fields(), files=photos())
    assert resp.status_code in (401, 403)


async def test_missing_csrf_token_is_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    resp = await client.post(
        PATH, data=fields(), files=photos(), headers={"X-CSRF-Token": "forged.token"}
    )
    assert resp.status_code == 403
    assert resp.json() == CSRF_FAILED
    assert stored_files(storage) == []


async def test_wrong_origin_is_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    resp = await client.post(
        PATH, data=fields(), files=photos(), headers={"Origin": "https://evil.example"}
    )
    assert resp.status_code == 403
    assert stored_files(storage) == []


@pytest.mark.parametrize(
    "overrides",
    [
        {"consent": "false"},
        {"consent": "True"},
        {"consent": ""},
        {"consent": "1"},
        {"consent": "yes"},
        {"consent": "true "},
    ],
)
async def test_bad_details_are_refused_and_nothing_is_written(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    overrides: dict[str, str],
) -> None:
    student = await make_user()
    resp = await upload(client_as(student), **overrides)
    assert_error(resp, 400, "INVALID_ONBOARDING")
    assert stored_files(storage) == []
    row = await reload(db_session, student)
    assert row.id_card_front_path is None
    assert row.id_card_consent_at is None


@pytest.mark.parametrize(
    "legacy",
    [
        {"program_id": "1", "admission_year": "2024"},
        # Values the old validation refused: now never even parsed.
        {"program_id": "999999", "admission_year": "abc"},
        {"program_id": "9" * 5000, "admission_year": "9" * 5000},
        {"program_id": "'; DROP TABLE programs; --"},
        # Also retired: the graduation year and the terms tick that used to travel with the photos.
        {"graduation_year": "abc", "terms_accepted": "true", "terms_version": "2026-12-14"},
    ],
)
async def test_a_programme_or_year_sent_anyway_is_ignored_and_never_stored(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    legacy: dict[str, str],
) -> None:
    """An SPA loaded before migration 0025 still sends them: the upload works, nothing is kept."""
    await db_session.execute(text("INSERT INTO programs (id, name) VALUES (1, 'BTech')"))
    student = await make_user()
    accepted = (student.terms_accepted_at, student.terms_version)

    resp = await upload(client_as(student), **legacy)

    assert resp.status_code == 200, resp.text
    # Check the parsed response keys, never the raw text: the student's random UUID can contain
    # "2024" (the flake this replaced). The retired fields are absent at every level of the body.
    payload = resp.json()

    def response_keys(value: object) -> set[str]:
        if isinstance(value, dict):
            return set(value) | {key for item in value.values() for key in response_keys(item)}
        if isinstance(value, list):
            return {key for item in value for key in response_keys(item)}
        return set()

    assert not {"program", "program_id", "admission_year", "graduation_year"} & response_keys(
        payload
    )
    row = await reload(db_session, student)
    assert (row.program_id, row.admission_year, row.graduation_year) == (None, None, None)
    # A terms tick in the form is ignored: only POST /me/terms records an acceptance.
    assert (row.terms_accepted_at, row.terms_version) == accepted
    assert row.id_card_front_path is not None
    assert len(stored_files(storage)) == 2


async def test_a_re_upload_never_touches_a_programme_stored_before_0025(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
) -> None:
    await db_session.execute(text("INSERT INTO programs (id, name) VALUES (1, 'BTech')"))
    student = await make_user(program_id=1, admission_year=2023)

    resp = await upload(client_as(student), program_id="1", admission_year="2025")

    assert resp.status_code == 200, resp.text
    row = await reload(db_session, student)
    assert (row.program_id, row.admission_year) == (1, 2023)


async def test_missing_fields_are_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    no_consent = fields()
    del no_consent["consent"]
    resp = await client.post(PATH, data=no_consent, files=photos())
    assert_error(resp, 400, "INVALID_ONBOARDING")
    assert stored_files(storage) == []


# --- Refused files -----------------------------------------------------------------------------


def _cut(data: bytes, fraction: float) -> bytes:
    return data[: int(len(data) * fraction)]


BAD_FILES: dict[str, Callable[[], bytes]] = {
    "too-big": lambda: imaging.encode((10, 10), "PNG").ljust(MAX_FILE_BYTES + 1, b"\x00"),
    "empty": lambda: b"",
    "gif": lambda: b"GIF89a" + b"\x00" * 100,
    "pdf-named-jpg": lambda: b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n",
    "truncated-jpeg": lambda: imaging.encode((800, 600), "JPEG")[:400],
    "declared-30000-png": lambda: imaging.png_declaring(30000, 30000),
    "just-over-pixel-limit": lambda: imaging.png_declaring(7100, 7100),
    # S-01 (25 Dec 2026): a ~200 KB PNG that decodes to 196 MB; two at once killed a 1 GiB api.
    "declared-7000-png": lambda: imaging.png_declaring(7000, 7000),
    "transparent-7000-png": lambda: imaging.png_rgba(7000, 7000),
    "png-over-16-mp": lambda: imaging.png_declaring(4000, 4001),
    "jpeg-over-50-mp": lambda: imaging.jpeg_declaring(7100, 7100),
    "garbage-with-jpeg-magic": lambda: b"\xff\xd8\xff" + b"\x00" * 300,
    # Raters, 23 Dec 2026: these were accepted end to end.
    "one-pixel-png": lambda: imaging.encode((1, 1), "PNG"),
    "small-jpeg": lambda: imaging.encode((640, 399), "JPEG"),
    "jpeg-cut-at-90%": lambda: _cut(imaging.encode((800, 600), "JPEG"), 0.9),
    "jpeg-without-its-end": lambda: imaging.encode((800, 600), "JPEG")[:-2],
    "png-without-iend": lambda: imaging.encode((800, 600), "PNG")[:-12],
    "webp-cut-at-99%": lambda: _cut(imaging.encode((800, 600), "WEBP"), 0.99),
}


NOT_AN_IMAGE = {"gif", "pdf-named-jpg"}  # refused by type
TOO_SMALL = {"one-pixel-png", "small-jpeg"}
TOO_MANY_PIXELS = {  # refused from the header, before any pixel is decoded
    "declared-30000-png",
    "just-over-pixel-limit",
    "declared-7000-png",
    "transparent-7000-png",
    "png-over-16-mp",
    "jpeg-over-50-mp",
}
UNREADABLE = {
    "truncated-jpeg",
    "garbage-with-jpeg-magic",
    "jpeg-cut-at-90%",
    "jpeg-without-its-end",
    "png-without-iend",
    "webp-cut-at-99%",
}


@pytest.mark.parametrize("name", list(BAD_FILES))
@pytest.mark.parametrize("side", ["front", "back"])
async def test_bad_files_are_refused_naming_the_side_and_nothing_is_written(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    name: str,
    side: str,
) -> None:
    student = await make_user()
    files = photos()
    files[f"{side}_image"] = ("photo.jpg", BAD_FILES[name](), "image/jpeg")

    resp = await upload(client_as(student), files)

    body = assert_error(resp, 400, "INVALID_ID_CARD_FILE")
    assert body["message"].startswith(f"The {side} photo ")
    # Only that photo is marked wrong on the page: the side is also given as data.
    assert body["details"] == {"side": side}
    if name in NOT_AN_IMAGE:
        assert body["message"] == (
            f"The {side} photo isn't a photo we can read. "
            "Please send a JPEG, PNG, WebP or HEIC photo."
        )
    elif name in TOO_SMALL:
        assert body["message"] == (
            f"The {side} photo is too small to read. "
            "Take it again with your phone camera, close to the card."
        )
    elif name in UNREADABLE:
        assert body["message"] == f"The {side} photo could not be read. Please send another photo."
    elif name in TOO_MANY_PIXELS:
        assert body["message"] == (
            f"The {side} photo has too many pixels. Please use a smaller photo."
        )
    assert stored_files(storage) == []  # not even the good photo of the pair
    row = await reload(db_session, student)
    assert row.id_card_front_path is None
    assert row.verification_status == VerificationStatus.PENDING
    assert row.id_card_consent_at is None


async def test_the_too_big_message_says_5_mb(make_user: MakeUser, client_as: ClientAs) -> None:
    files = photos(back=BAD_FILES["too-big"]())
    resp = await upload(client_as(await make_user()), files)
    body = assert_error(resp, 400, "INVALID_ID_CARD_FILE")
    assert body["message"] == "The back photo is too big. Please use a photo under 5 MB."


async def test_a_missing_photo_is_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    only_front = {"front_image": photos()["front_image"]}
    resp = await upload(client_as(await make_user()), only_front)
    body = assert_error(resp, 400, "INVALID_ID_CARD_FILE")
    assert "back photo" in body["message"]
    assert body["details"] == {"side": "back"}
    assert stored_files(storage) == []


async def test_a_photo_sent_as_a_text_field_is_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    data = fields(front_image="not a file")
    resp = await client.post(PATH, data=data, files={"back_image": photos()["back_image"]})
    assert_error(resp, 400, "INVALID_ID_CARD_FILE")
    assert stored_files(storage) == []


async def test_more_than_two_files_are_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    files = [(name, value) for name, value in photos().items()]
    files.append(("extra_image", ("e.jpg", imaging.encode((10, 10), "JPEG"), "image/jpeg")))
    resp = await client.post(PATH, data=fields(), files=files)
    assert resp.status_code == 400
    assert stored_files(storage) == []


async def test_more_than_seven_fields_are_refused(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    data = fields(**{f"extra{n}": "x" for n in range(1, 8)})  # consent + 7 = over the 7 allowed
    resp = await client.post(PATH, data=data, files=photos())
    assert resp.status_code == 400
    assert stored_files(storage) == []


async def test_a_huge_declared_body_is_refused_early(
    make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    client = client_as(await make_user())
    resp = await client.post(
        PATH,
        data=fields(),
        files=photos(),
        headers={"Content-Length": str(40 * 1024 * 1024)},
    )
    assert resp.status_code in (400, 413) or resp.status_code >= 400
    assert stored_files(storage) == []


# --- Failure handling and logging ----------------------------------------------------------------


async def test_a_database_failure_deletes_the_new_files_and_keeps_the_old_ones(
    db_session: AsyncSession,
    make_user: MakeUser,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    old_front = write_id_card(b"old-front", storage)
    old_back = write_id_card(b"old-back", storage)
    student = await make_user(
        id_card_front_path=old_front,
        id_card_back_path=old_back,
        id_card_uploaded_at=now_utc(),
        id_card_consent_at=now_utc(),
    )
    await db_session.commit()  # the service rolls back only what happens after this point

    async def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("database went away")

    monkeypatch.setattr(users_repo, "replace_id_card", boom)

    with pytest.raises(RuntimeError, match="database went away"):
        await onboarding_service.submit_onboarding(
            db_session,
            student,
            storage_root=storage,
            consent=True,
            front=imaging.encode((640, 480), "JPEG"),
            back=imaging.encode((640, 480), "PNG"),
        )

    assert sorted(p.name for p in stored_files(storage)) == sorted(
        [Path(old_front).name, Path(old_back).name]
    )
    row = await reload(db_session, student)
    assert (row.id_card_front_path, row.id_card_back_path) == (old_front, old_back)


async def test_a_failed_delete_of_old_files_does_not_fail_the_upload(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    old_front = write_id_card(b"old-front", storage)
    old_back = write_id_card(b"old-back", storage)
    student = await make_user(
        id_card_front_path=old_front,
        id_card_back_path=old_back,
        id_card_uploaded_at=now_utc(),
        id_card_consent_at=now_utc(),
    )

    def fail(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "unlink", fail)
    with caplog.at_level(logging.WARNING):
        resp = await upload(client_as(student))

    assert resp.status_code == 200, resp.text
    assert (storage / old_front).exists()  # left for the orphan sweep
    assert any(r.levelno == logging.WARNING for r in caplog.records)


async def test_nothing_about_the_photos_is_logged(
    db_session: AsyncSession,
    make_user: MakeUser,
    client_as: ClientAs,
    caplog: pytest.LogCaptureFixture,
) -> None:
    student = await make_user()
    source = imaging.jpeg_with_gps_and_rotation()
    files = photos(front=source, front_name="my-secret-id-card.jpg")
    caplog.clear()

    with caplog.at_level(logging.DEBUG):
        resp = await upload(client_as(student), files)
    assert resp.status_code == 200, resp.text
    row = await reload(db_session, student)

    logged = "\n".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    assert "my-secret-id-card" not in logged
    assert imaging.GPS_MARKER.decode() not in logged
    for rel in (row.id_card_front_path, row.id_card_back_path):
        assert rel is not None
        assert rel not in logged
        assert Path(rel).stem not in logged
    summary = [r for r in caplog.records if r.getMessage() == "ID card photos uploaded"]
    assert len(summary) == 1
    assert summary[0].__dict__["user_id"] == str(student.id)
    assert {"bytes_in", "bytes_out", "duration_ms"} <= set(summary[0].__dict__)
