"""``python -m app.e2e_fixtures`` (#91) refuses to touch a database unless APP_ENV is exactly test.

The seed empties users, bookings and audit logs, so a production or development database must
never reach it, whatever else is in the environment.
"""

from datetime import UTC, datetime, timedelta

import pytest

from app.core.time import IST
from app.e2e_fixtures import EXIT_OK, EXIT_REFUSED, main, pick_slot
from app.seed.slots import Slot, day_slots


@pytest.mark.parametrize(
    "env",
    ["production", "PRODUCTION", "development", "", "Test", "TEST", " test", "test ", "staging"],
)
@pytest.mark.parametrize(
    "argv",
    [
        ["reset"],
        ["clock"],
        ["seed-booking", "--student", "a@ahduni.edu.in", "--venue", "V", "--slot", "next"],
    ],
)
def test_every_command_is_refused_unless_app_env_is_exactly_test(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], env: str, argv: list[str]
) -> None:
    monkeypatch.setenv("APP_ENV", env)
    # A reachable-looking production URL: the refusal comes before any connection.
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://u:p@prod-db.invalid:5432/au_sports")

    assert main(argv) == EXIT_REFUSED
    assert "APP_ENV=test" in capsys.readouterr().err


def test_a_missing_app_env_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("APP_ENV", raising=False)

    assert main(["reset"]) == EXIT_REFUSED


def test_clock_prints_the_servers_now_with_the_test_offset(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("TEST_CLOCK_OFFSET_SECONDS", "-7200")

    assert main(["clock"]) == EXIT_OK

    printed = datetime.fromisoformat(capsys.readouterr().out.strip())
    assert printed.tzinfo is not None
    assert abs(printed - (datetime.now(UTC) - timedelta(hours=2))) < timedelta(seconds=5)


def test_unknown_commands_and_slots_are_usage_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    for argv in (
        ["drop-everything"],
        ["seed-booking", "--student", "a@ahduni.edu.in", "--venue", "V", "--slot", "yesterday"],
        ["seed-booking", "--venue", "V", "--slot", "next"],
    ):
        with pytest.raises(SystemExit) as exc_info:
            main(argv)
        assert exc_info.value.code == EXIT_REFUSED


def _slots(day_count: int, now: datetime) -> list[Slot]:
    return [
        slot
        for offset in range(day_count)
        for slot in day_slots(
            now.date() + timedelta(days=offset),
            opening=datetime.min.time(),
            closing=datetime.max.time().replace(second=0, microsecond=0),
            slot_mins=60,
            walk_in_cutoff_mins=0,
        )
    ]


@pytest.mark.parametrize(
    ("now", "current_hour"),
    [
        (datetime(2026, 12, 15, 0, 0, tzinfo=IST), 0),  # IST midnight starts the first slot
        (datetime(2026, 12, 15, 9, 59, 59, tzinfo=IST), 9),
        (datetime(2026, 12, 15, 23, 30, tzinfo=IST), 23),  # the short last slot 23:00-23:59
    ],
)
def test_current_slot_at_ist_edges(now: datetime, current_hour: int) -> None:
    assert pick_slot(_slots(2, now), "current", now).start.hour == current_hour


def test_next_after_the_last_slot_of_the_day_is_tomorrows_first() -> None:
    now = datetime(2026, 12, 15, 23, 30, tzinfo=IST)

    slot = pick_slot(_slots(2, now), "next", now)

    assert slot.start == datetime(2026, 12, 16, 0, 0, tzinfo=IST)


def test_next_on_the_last_slot_with_no_tomorrow_is_a_clear_error() -> None:
    now = datetime(2026, 12, 15, 23, 30, tzinfo=IST)

    with pytest.raises(ValueError, match="next"):
        pick_slot(_slots(1, now), "next", now)


def test_no_current_slot_in_the_gap_before_midnight_is_a_clear_error() -> None:
    now = datetime(2026, 12, 15, 23, 59, 30, tzinfo=IST)  # closing 23:59, before midnight

    with pytest.raises(ValueError, match="current"):
        pick_slot(_slots(2, now), "current", now)


def test_pick_slot_finds_current_next_and_tomorrow_at_ten() -> None:
    now = datetime(2026, 12, 14, 10, 30, tzinfo=IST)
    slots = _slots(2, now)

    assert pick_slot(slots, "current", now).start.hour == 10
    assert pick_slot(slots, "next", now).start.hour == 11
    assert pick_slot(slots, "tomorrow-10:00", now).start == datetime(2026, 12, 15, 10, tzinfo=IST)
