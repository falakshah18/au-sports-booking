"""Unit tests for recurrence empty-range error wording (#22)."""

from datetime import date, datetime, time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.core.errors import ApiError
from app.core.time import IST
from app.schemas.blocks import BlockCreateRequest, BlockRecurrence
from app.services import blocks as blocks_service


def _fake_settings() -> SimpleNamespace:
    return SimpleNamespace(block_granularity_mins=15, max_block_series_days=90)


async def test_recurrence_matching_only_ended_today_explains_it_already_ended(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        blocks_service, "get_system_settings", AsyncMock(return_value=_fake_settings())
    )
    today = date(2026, 12, 26)  # Saturday (weekday=5)
    now = datetime.combine(today, time(14, 0), tzinfo=IST)
    req = BlockCreateRequest(
        venue_ids=[1],
        start_time="08:00",
        end_time="09:00",
        reason="Morning maintenance",
        recurrence=BlockRecurrence(from_date=today, to_date=today, weekdays=[5]),
    )
    with pytest.raises(ApiError) as exc:
        await blocks_service.plan_blocks(AsyncMock(), req, now=now)
    assert exc.value.details == {"field": "end_time"}
    assert exc.value.message == "Every matching block in that range has already ended today."


async def test_recurrence_with_no_matching_weekdays_keeps_weekday_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        blocks_service, "get_system_settings", AsyncMock(return_value=_fake_settings())
    )
    today = date(2026, 12, 26)  # Saturday (weekday=5)
    now = datetime.combine(today, time(14, 0), tzinfo=IST)
    req = BlockCreateRequest(
        venue_ids=[1],
        start_time="08:00",
        end_time="09:00",
        reason="Morning maintenance",
        recurrence=BlockRecurrence(from_date=today, to_date=today, weekdays=[0]),  # Monday
    )
    with pytest.raises(ApiError) as exc:
        await blocks_service.plan_blocks(AsyncMock(), req, now=now)
    assert exc.value.details == {"field": "recurrence.weekdays"}
    assert exc.value.message == "No date in that range falls on those weekdays."
