"""Fixtures for the concurrency suite: the real app with a session per request, clock frozen."""

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.concurrency.harness import NOW, Race
from tests.conftest import CommittedDb, FreezeTime


@pytest.fixture
def race(migrated_engine: AsyncEngine, committed_db: CommittedDb, frozen_time: FreezeTime) -> Race:
    """A ``Race`` on the migrated test database, tables emptied around the test."""
    frozen_time(NOW)
    return Race(migrated_engine)
