"""Unit tests for the pure slot generator (no database); booking-engine.md section 1."""

import itertools
import random
from datetime import UTC, date, datetime, time, timedelta

import pytest

from app.api.deps import get_now
from app.core.time import IST
from app.services.slots import (
    BlockSpan,
    Segment,
    SettingsSnapshot,
    Window,
    build_day_segments,
    count_bookable,
    effective_slot_mins,
    find_bookable_segment,
    generate_windows,
    is_past,
    resolve_segments,
    spots_offered,
)

DAY = date(2026, 12, 14)
NAIVE = datetime(2026, 12, 14, 10)  # noqa: DTZ001


def at(h: int, m: int = 0, day: date = DAY) -> datetime:
    return datetime.combine(day, time(h, m), tzinfo=IST)


def snap(
    opening: time = time(8, 0),
    closing: time = time(20, 0),
    slot: int = 60,
    cutoff: int = 15,
) -> SettingsSnapshot:
    return SettingsSnapshot(opening, closing, slot, cutoff)


def block(sh: int, sm: int, eh: int, em: int, reason: str = "WSP", created: int = 0) -> BlockSpan:
    return BlockSpan(at(sh, sm), at(eh, em), reason, at(1) + timedelta(minutes=created))


def pairs(items: list[Window] | list[Segment]) -> list[tuple[str, str]]:
    return [(i.start.strftime("%H:%M"), i.end.strftime("%H:%M")) for i in items]


class _Sport:
    def __init__(self, override: int | None) -> None:
        self.slot_duration_override = override


# --- windows ---------------------------------------------------------------------------------


def test_full_day_gives_twelve_hour_windows() -> None:
    windows = generate_windows(DAY, snap())
    assert len(windows) == 12
    assert pairs(windows)[0] == ("08:00", "09:00")
    assert pairs(windows)[-1] == ("19:00", "20:00")
    assert all(w.start.tzinfo is IST for w in windows)


def test_short_last_window_kept_when_at_least_cutoff() -> None:
    windows = generate_windows(DAY, snap(opening=time(8, 10)))
    assert len(windows) == 12
    assert pairs(windows)[-2:] == [("18:10", "19:10"), ("19:10", "20:00")]
    assert windows[-1].minutes == 50


def test_leftover_below_cutoff_is_dropped() -> None:
    windows = generate_windows(DAY, snap(closing=time(20, 5)))
    assert len(windows) == 12
    assert pairs(windows)[-1] == ("19:00", "20:00")


@pytest.mark.parametrize(("leftover", "kept"), [(14, False), (15, True), (16, True), (0, False)])
def test_leftover_boundary(leftover: int, kept: bool) -> None:
    closing = (datetime.combine(DAY, time(20, 0)) + timedelta(minutes=leftover)).time()
    windows = generate_windows(DAY, snap(closing=closing))
    assert len(windows) == 12 + (1 if kept else 0)


def test_zero_cutoff_never_adds_empty_window() -> None:
    assert len(generate_windows(DAY, snap(cutoff=0))) == 12
    assert len(generate_windows(DAY, snap(closing=time(20, 1), cutoff=0))) == 13


def test_sport_override_changes_length() -> None:
    settings = snap()
    assert effective_slot_mins(settings, _Sport(90)) == 90
    assert effective_slot_mins(settings, _Sport(None)) == 60
    assert effective_slot_mins(settings, None) == 60
    windows = generate_windows(DAY, settings, 90)
    # 720 = 8 * 90 exactly.
    assert len(windows) == 8
    assert pairs(windows)[1] == ("09:30", "11:00")


def test_slot_longer_than_day_gives_one_short_window() -> None:
    windows = generate_windows(DAY, snap(slot=900))
    assert pairs(windows) == [("08:00", "20:00")]
    assert generate_windows(DAY, snap(slot=900, closing=time(8, 10))) == []


def test_invalid_hours_rejected() -> None:
    with pytest.raises(ValueError, match="before"):
        generate_windows(DAY, snap(opening=time(20), closing=time(8)))
    with pytest.raises(ValueError, match="positive"):
        generate_windows(DAY, snap(slot=-5))


def test_midnight_edges() -> None:
    windows = generate_windows(DAY, snap(opening=time(0, 0), closing=time(23, 59), slot=60))
    assert windows[0].start == at(0)
    assert windows[-1].end == at(23, 59)
    assert all(w.start.date() == DAY for w in windows)
    assert windows[-1].minutes == 59
    # A day boundary crossed by arithmetic only, never by a window.
    nxt = generate_windows(DAY + timedelta(days=1), snap(opening=time(0), closing=time(1)))
    assert nxt[0].start == at(0, day=DAY + timedelta(days=1))


def test_no_dst_offset_is_constant_all_year() -> None:
    for month in range(1, 13):
        day = date(2026, month, 15)
        for w in generate_windows(day, snap()):
            assert w.start.utcoffset() == timedelta(hours=5, minutes=30)
            assert w.minutes == 60


# --- resolve ---------------------------------------------------------------------------------


def resolve(blocks: list[BlockSpan], settings: SettingsSnapshot | None = None) -> list[Segment]:
    settings = settings or snap()
    return build_day_segments(DAY, settings, None, blocks)


def window_segments(segs: list[Segment], hour: int) -> list[Segment]:
    return [s for s in segs if at(hour) <= s.start < at(hour + 1)]


def desc(segs: list[Segment]) -> list[tuple[str, str, str, str | None]]:
    return [
        (s.start.strftime("%H:%M"), s.end.strftime("%H:%M"), s.kind, s.block_reason) for s in segs
    ]


def test_no_blocks_keeps_windows() -> None:
    segs = resolve([])
    assert len(segs) == 12
    assert all(s.kind == "bookable" and s.block_reason is None for s in segs)


def test_block_spanning_windows() -> None:
    segs = resolve([block(8, 0, 9, 30)])
    assert desc(segs[:3]) == [
        ("08:00", "09:00", "blocked", "WSP"),
        ("09:00", "09:30", "blocked", "WSP"),
        ("09:30", "10:00", "bookable", None),
    ]
    assert segs[2].minutes == 30


def test_mid_window_block_splits() -> None:
    segs = window_segments(resolve([block(16, 15, 16, 45)]), 16)
    assert desc(segs) == [
        ("16:00", "16:15", "bookable", None),
        ("16:15", "16:45", "blocked", "WSP"),
        ("16:45", "17:00", "bookable", None),
    ]


def test_short_remainder_absorbed_at_end() -> None:
    segs = window_segments(resolve([block(16, 0, 16, 50)]), 16)
    assert desc(segs) == [("16:00", "17:00", "blocked", "WSP")]


def test_short_remainder_absorbed_at_start() -> None:
    segs = window_segments(resolve([block(16, 10, 17, 0, "Cup")]), 16)
    assert desc(segs) == [("16:00", "17:00", "blocked", "Cup")]


def test_short_gap_between_blocks_merges_all() -> None:
    segs = window_segments(resolve([block(16, 0, 16, 25, "A"), block(16, 35, 17, 0, "B")]), 16)
    assert desc(segs) == [("16:00", "17:00", "blocked", "A")]


def test_long_gap_between_blocks_stays_bookable() -> None:
    segs = window_segments(resolve([block(16, 0, 16, 15, "A"), block(16, 45, 17, 0, "B")]), 16)
    assert desc(segs) == [
        ("16:00", "16:15", "blocked", "A"),
        ("16:15", "16:45", "bookable", None),
        ("16:45", "17:00", "blocked", "B"),
    ]


def test_remainder_exactly_cutoff_stays_bookable() -> None:
    segs = window_segments(resolve([block(16, 0, 16, 45)]), 16)
    assert desc(segs) == [
        ("16:00", "16:45", "blocked", "WSP"),
        ("16:45", "17:00", "bookable", None),
    ]


def test_touching_blocks_merge_with_earlier_reason() -> None:
    segs = window_segments(
        resolve([block(16, 30, 17, 0, "WSP"), block(16, 0, 16, 30, "Practice")]), 16
    )
    assert desc(segs) == [("16:00", "17:00", "blocked", "Practice")]


def test_overlapping_blocks_union_and_tie_uses_created_at() -> None:
    a = block(16, 0, 16, 40, "Late", created=5)
    b = block(16, 0, 17, 0, "Early", created=1)
    assert desc(window_segments(resolve([a, b]), 16)) == [("16:00", "17:00", "blocked", "Early")]


def test_blocks_outside_window_or_touching_edge_ignored() -> None:
    segs = resolve([block(7, 0, 8, 0), block(20, 0, 21, 0)])
    assert all(s.kind == "bookable" for s in segs)


def test_timestamptz_blocks_converted_to_ist() -> None:
    utc_block = BlockSpan(
        at(16, 0).astimezone(UTC), at(17, 0).astimezone(UTC), "UTC", at(1).astimezone(UTC)
    )
    seg = window_segments(resolve([utc_block]), 16)[0]
    assert seg.start.tzinfo is IST and seg.start == at(16)
    assert seg.kind == "blocked"


def test_block_validation() -> None:
    with pytest.raises(ValueError, match="before"):
        BlockSpan(at(10), at(10), "x", at(1))
    with pytest.raises(ValueError, match="Naive"):
        BlockSpan(NAIVE, at(11), "x", at(1))


def test_short_final_window_with_block() -> None:
    settings = snap(opening=time(8, 10))
    segs = build_day_segments(DAY, settings, None, [block(19, 10, 19, 40)])
    last = [s for s in segs if s.start >= at(19, 10)]
    assert desc(last) == [
        ("19:10", "19:40", "blocked", "WSP"),
        ("19:40", "20:00", "bookable", None),
    ]


# --- find / past / counts --------------------------------------------------------------------


def test_find_bookable_segment() -> None:
    segs = resolve([block(17, 0, 18, 0)])
    assert find_bookable_segment(segs, at(16), at(17)) is not None
    assert find_bookable_segment(segs, at(16), at(18)) is None
    assert find_bookable_segment(segs, at(16, 5), at(17, 5)) is None
    assert find_bookable_segment(segs, at(17), at(18)) is None
    assert find_bookable_segment(segs, at(16).astimezone(UTC), at(17).astimezone(UTC)) is not None
    with pytest.raises(ValueError, match="aware"):
        find_bookable_segment(segs, NAIVE, at(17))


def test_is_past_boundary() -> None:
    settings = snap()
    seg = Segment(at(16), at(17), "bookable")
    assert not is_past(seg, at(16, 45), settings)  # exactly 15:00 left
    assert is_past(seg, at(16, 45) + timedelta(seconds=1), settings)  # 14:59 left
    assert not is_past(seg, at(8), settings)
    with pytest.raises(ValueError, match="aware"):
        is_past(seg, NAIVE, settings)


def test_counts() -> None:
    segs = resolve([block(8, 0, 10, 0)])
    assert count_bookable(segs) == 10
    assert spots_offered(segs, 1) == 10
    assert spots_offered(segs, 4) == 40
    with pytest.raises(ValueError, match="capacity"):
        spots_offered(segs, 0)


def test_get_now_is_aware_ist() -> None:
    assert get_now().utcoffset() == timedelta(hours=5, minutes=30)


# --- property-style --------------------------------------------------------------------------


@pytest.mark.parametrize("seed", range(40))
def test_random_invariants(seed: int) -> None:
    rng = random.Random(seed)  # noqa: S311
    opening = time(rng.randint(0, 10), rng.choice([0, 5, 10, 15, 30, 45]))
    closing = time(rng.randint(12, 23), rng.choice([0, 5, 10, 15, 30, 45, 59]))
    settings = SettingsSnapshot(
        opening, closing, rng.choice([30, 45, 60, 90, 120]), rng.choice([0, 5, 15, 30])
    )
    windows = generate_windows(DAY, settings)
    blocks: list[BlockSpan] = []
    cursor = datetime.combine(DAY, opening, tzinfo=IST)
    end_of_day = datetime.combine(DAY, closing, tzinfo=IST)
    while cursor < end_of_day and len(blocks) < 6:
        start = cursor + timedelta(minutes=15 * rng.randint(0, 8))
        stop = start + timedelta(minutes=15 * rng.randint(1, 8))
        if start >= end_of_day:
            break
        blocks.append(BlockSpan(start, stop, f"r{len(blocks)}", at(1)))
        cursor = stop + timedelta(minutes=15 * rng.randint(0, 2))

    segs = resolve_segments(windows, blocks, settings)

    assert segs == sorted(segs, key=lambda s: s.start)
    for a, b in itertools.pairwise(segs):
        assert a.end <= b.start
    for s in segs:
        assert s.start < s.end
        assert any(w.start <= s.start and s.end <= w.end for w in windows)
        assert (s.kind == "blocked") == (s.block_reason is not None)
        if s.kind == "bookable":
            assert not any(b.start < s.end and b.end > s.start for b in blocks)
    # Coverage: segments tile every window exactly, so they cover [opening, closing) minus the
    # dropped leftover.
    for w in windows:
        inside = [s for s in segs if w.start <= s.start and s.end <= w.end]
        assert inside[0].start == w.start and inside[-1].end == w.end
        for a, b in itertools.pairwise(inside):
            assert a.end == b.start
            assert not (a.kind == "blocked" and b.kind == "blocked")
    if windows:
        assert windows[0].start == datetime.combine(DAY, opening, tzinfo=IST)
        dropped = end_of_day - windows[-1].end
        assert dropped < timedelta(minutes=settings.walk_in_cutoff_mins) or dropped == timedelta(0)
