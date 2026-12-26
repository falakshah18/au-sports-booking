"""POST /api/v1/me/onboarding while the one ID photo decode slot is taken (IDPHOTO-0, 25 Dec 2026).

One decode runs at a time per process (S-01). An upload that cannot get the slot in time is told
to try again (``503 SERVICE_UNAVAILABLE``, the standard envelope with ``request_id``) and nothing
is stored; it used to wait behind a slow decode until Cloud Run's 300 s timeout.
"""

from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.models.enums import VerificationStatus
from app.services import id_card_images
from tests import imaging
from tests.conftest import ClientAs, MakeUser, make_test_config

pytestmark = pytest.mark.db

PATH = "/api/v1/me/onboarding"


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
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


@pytest.fixture
def short_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(id_card_images, "DECODE_WAIT_SECONDS", 0.3)


@pytest.fixture
async def slot_taken() -> AsyncIterator[None]:
    """Another request's decode holds the slot for the whole test."""
    borrower = object()
    await id_card_images._LIMITER.acquire_on_behalf_of(borrower)
    try:
        yield
    finally:
        id_card_images._LIMITER.release_on_behalf_of(borrower)


def photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
    }


def stored_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


@pytest.mark.usefixtures("short_wait", "slot_taken")
async def test_an_upload_that_cannot_get_the_decode_slot_is_told_to_try_again(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    student = await make_user()

    resp = await client_as(student).post(PATH, data={"consent": "true"}, files=photos())

    assert resp.status_code == 503, resp.text
    body = resp.json()
    assert body["error_code"] == "SERVICE_UNAVAILABLE"
    assert body["message"] == id_card_images.DECODE_BUSY_MESSAGE
    assert body["request_id"] == resp.headers["X-Request-ID"]
    assert "details" not in body  # not about either photo: both are fine
    assert stored_files(storage) == []
    await db_session.refresh(student)
    assert student.id_card_front_path is None
    assert student.id_card_back_path is None


@pytest.mark.usefixtures("short_wait")
async def test_the_same_upload_succeeds_once_the_slot_is_free(
    db_session: AsyncSession, make_user: MakeUser, client_as: ClientAs, storage: Path
) -> None:
    student = await make_user()
    client = client_as(student)
    borrower = object()
    await id_card_images._LIMITER.acquire_on_behalf_of(borrower)
    try:
        busy = await client.post(PATH, data={"consent": "true"}, files=photos())
    finally:
        id_card_images._LIMITER.release_on_behalf_of(borrower)
    assert busy.status_code == 503

    resp = await client.post(PATH, data={"consent": "true"}, files=photos())

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == VerificationStatus.PENDING.value
    assert len(stored_files(storage)) == 2
    stats = id_card_images._LIMITER.statistics()
    assert stats.borrowed_tokens == 0 and stats.tasks_waiting == 0
