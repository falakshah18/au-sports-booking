"""``list_storage`` (#119) while uploads and deletions run, as the #103 read-only check uses it.

A photo deleted after commit (a re-upload or a Super admin deletion), or a shard folder removed
once empty, can disappear between ``os.scandir`` yielding it and the listing looking at it. That
must skip just that entry: not report the whole folder as unexpected, and not drop the folder's
other files from the candidates.
"""

import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest

import app.storage.id_card_sweep as sweep_module
from app.storage.id_card_sweep import list_storage
from app.storage.id_cards import write_id_card


def _same_shard_pair(root: Path) -> tuple[str, str]:
    """Two stored files in the same two-hex folder."""
    first = write_id_card(b"first", root)
    shard = first.split("/")[0]
    while True:
        other = write_id_card(b"other", root)
        if other.split("/")[0] == shard:
            return first, other
        (root / other).unlink()


def test_a_file_deleted_mid_listing_skips_only_that_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vanishing, kept = _same_shard_pair(tmp_path)
    real_scandir = os.scandir

    @contextmanager
    def scandir_deleting(path: Any) -> Iterator[Any]:
        with real_scandir(path) as entries:

            def walk() -> Iterator[os.DirEntry[str]]:
                for entry in entries:
                    if entry.name == Path(vanishing).name:
                        os.unlink(entry.path)  # the post-commit delete lands right now
                    yield entry

            yield walk()

    monkeypatch.setattr(sweep_module.os, "scandir", scandir_deleting)

    listing = list_storage(tmp_path)

    assert set(listing.candidates) == {kept}
    assert listing.unexpected == []


def test_a_folder_removed_mid_listing_is_skipped_not_unexpected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lonely = write_id_card(b"only file in its folder", tmp_path)
    shard = tmp_path / lonely.split("/")[0]
    real_scandir = os.scandir

    def scandir_after_removal(path: Any) -> Any:
        if Path(path) == shard:  # the sweep removed the emptied folder meanwhile
            (tmp_path / lonely).unlink()
            shard.rmdir()
        return real_scandir(path)

    monkeypatch.setattr(sweep_module.os, "scandir", scandir_after_removal)

    listing = list_storage(tmp_path)

    assert listing.candidates == {}
    assert listing.unexpected == []
