"""``scripts/idcard_orphans.py`` finds a planted orphan and a missing file and changes nothing."""

import os
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.storage.id_cards import new_relative_path, write_id_card
from scripts.idcard_orphans import GRACE_SECONDS, find_problems
from tests.factories import make_student

pytestmark = pytest.mark.db


def _snapshot(root: Path) -> dict[str, float]:
    return {p.as_posix(): p.stat().st_mtime for p in sorted(root.rglob("*")) if p.is_file()}


async def test_reports_orphan_and_missing_and_is_read_only(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    kept = write_id_card(b"kept", tmp_path)
    back = write_id_card(b"back", tmp_path)
    await make_student(db_session, id_card_front_path=kept, id_card_back_path=back)
    orphan = write_id_card(b"orphan", tmp_path)
    young = write_id_card(b"just uploaded", tmp_path)
    old = os.stat(tmp_path / orphan).st_mtime - GRACE_SECONDS - 60
    os.utime(tmp_path / orphan, (old, old))
    gone = new_relative_path()
    await make_student(
        db_session, id_card_front_path=gone, id_card_back_path=write_id_card(b"x", tmp_path)
    )
    before = _snapshot(tmp_path)

    report = await find_problems(db_session, tmp_path)

    assert report.orphans == [orphan]
    assert young not in report.orphans
    assert report.missing == [gone]
    assert _snapshot(tmp_path) == before


async def test_clean_volume_reports_nothing(db_session: AsyncSession, tmp_path: Path) -> None:
    front, back = write_id_card(b"f", tmp_path), write_id_card(b"b", tmp_path)
    await make_student(db_session, id_card_front_path=front, id_card_back_path=back)
    report = await find_problems(db_session, tmp_path)
    assert (report.orphans, report.missing) == ([], [])
