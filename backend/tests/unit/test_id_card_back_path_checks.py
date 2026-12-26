"""Defense-in-depth SQL checks: front_path OR back_path (#20)."""

import inspect

from app.repositories import personal_data
from app.worker import sweep_orphan_id_cards


def test_sweep_orphan_id_cards_checks_both_front_and_back_paths() -> None:
    src = inspect.getsource(sweep_orphan_id_cards.sweep_orphan_id_cards)
    assert "User.id_card_front_path.is_not(None)" in src
    assert "User.id_card_back_path.is_not(None)" in src


def test_personal_data_lock_batch_checks_both_front_and_back_paths() -> None:
    src = inspect.getsource(personal_data.lock_batch)
    assert "User.id_card_front_path.is_not(None)" in src
    assert "User.id_card_back_path.is_not(None)" in src
