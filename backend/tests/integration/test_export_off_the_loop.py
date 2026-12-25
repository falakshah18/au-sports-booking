"""The staff downloads format their rows in a worker thread, never on the event loop.

One download of up to 100,000 rows used to hold the loop for seconds at a time, so every other
request on the instance waited (a student's slot summary went from 0.2 s to 7.5 s).
"""

import asyncio
import contextlib
import logging
import threading
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import anyio
import pytest
import uvicorn
from fastapi import FastAPI
from openpyxl.worksheet._writer import ALL_TEMP_FILES
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.session import SESSION_COOKIE, create_session_token
from app.core.config import AppConfig
from app.models import AuditLog, Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus, Role
from app.repositories import audit_logs as audit_repo
from app.repositories import booking_history as history_repo
from app.repositories.audit_logs import AuditLogFilters
from app.repositories.booking_history import HistoryFilters
from app.services import activity_export, activity_log, booking_history, spreadsheets
from app.services.spreadsheets import BATCH_ROWS
from tests.factories import make_staff, make_student, make_venue

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)
PAST = datetime(2026, 12, 1, 4, 30, tzinfo=UTC)
ROWS = BATCH_ROWS + 3  # two batches


async def _seed(db: AsyncSession) -> None:
    staff = await make_staff(db, role=Role.SUPER_ADMIN)
    student = await make_student(db)
    court = await make_venue(db)
    db.add_all(
        Booking(
            user_id=student.id,
            venue_id=court.id,
            sport_id=court.sport_id,
            booking_date=PAST.date(),
            start_time=PAST + timedelta(seconds=n),
            end_time=PAST + timedelta(hours=1, seconds=n),
            spot_no=1,
            status=BookingStatus.CANCELLED_BY_USER,
        )
        for n in range(ROWS)
    )
    db.add_all(
        AuditLog(
            actor_id=staff.id,
            action_type=str(AuditAction.SPORT_CREATED),
            target_type=str(AuditTarget.SPORT),
            target_id=str(court.sport_id),
            details={},
            created_at=PAST + timedelta(seconds=n),
        )
        for n in range(ROWS)
    )
    await db.flush()


def _history_filters() -> HistoryFilters:
    return booking_history.build_filters(
        now=NOW,
        user_id=None,
        sport_id=None,
        venue_id=None,
        status=None,
        outcome=None,
        from_date=PAST.date(),
        to_date=None,
        q=None,
    )


def _audit_filters() -> AuditLogFilters:
    return activity_log.build_filters(
        actor_id=None,
        action_types=(),
        target_type=None,
        target_id=None,
        from_date=None,
        to_date=None,
        q=None,
    )


def _watch(monkeypatch: pytest.MonkeyPatch, module: object, name: str) -> list[int]:
    """Record the thread of every call of ``module.name`` (which still does its work)."""
    real: Callable[..., Any] = getattr(module, name)
    threads: list[int] = []

    def spy(*args: Any, **kwargs: Any) -> Any:
        threads.append(threading.get_ident())
        return real(*args, **kwargs)

    monkeypatch.setattr(module, name, spy)
    return threads


def _assert_off_the_loop(threads: list[int]) -> None:
    assert len(threads) >= ROWS  # it did run, once per row at least
    assert threading.get_ident() not in threads  # pytest-asyncio's loop thread


async def test_history_csv_rows_are_formatted_off_the_loop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _seed(db_session)
    formatted = _watch(monkeypatch, booking_history, "_csv_row")

    async for _ in booking_history.csv_chunks(db_session, _history_filters()):
        pass

    _assert_off_the_loop(formatted)


async def test_history_xlsx_rows_are_formatted_off_the_loop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _seed(db_session)
    formatted = _watch(monkeypatch, booking_history, "_what_happened")

    (await booking_history.xlsx_file(db_session, _history_filters())).close()

    _assert_off_the_loop(formatted)


async def test_activity_csv_summaries_and_cells_are_made_off_the_loop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _seed(db_session)
    summarized = _watch(monkeypatch, activity_log, "summarize")
    formatted = _watch(monkeypatch, activity_export, "csv_cells")

    async for _ in activity_export.csv_chunks(db_session, _audit_filters()):
        pass

    _assert_off_the_loop(summarized)
    _assert_off_the_loop(formatted)


async def test_activity_xlsx_summaries_and_cells_are_made_off_the_loop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _seed(db_session)
    summarized = _watch(monkeypatch, activity_log, "summarize")
    formatted = _watch(monkeypatch, activity_export, "_plain_texts")

    (await activity_export.xlsx_file(db_session, _audit_filters())).close()

    _assert_off_the_loop(summarized)
    _assert_off_the_loop(formatted)


async def test_a_cancelled_download_waits_for_the_running_batch(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A client that goes away must not tear the download down under the worker thread."""
    await _seed(db_session)
    real = booking_history._csv_row
    started, release = threading.Event(), threading.Event()
    order: list[str] = []

    def slow(*args: Any) -> Any:
        if not started.is_set():
            started.set()
            release.wait(timeout=5)  # holds this batch open while the request is cancelled
            order.append("batch running")
        return real(*args)

    monkeypatch.setattr(booking_history, "_csv_row", slow)

    async def download() -> None:
        try:
            async for _ in booking_history.csv_chunks(db_session, _history_filters()):
                order.append("chunk sent")
        finally:
            order.append("download closed")

    async with anyio.create_task_group() as tasks:
        tasks.start_soon(download)
        await _until(started.is_set)
        tasks.cancel_scope.cancel()
        threading.Timer(0.2, release.set).start()

    assert order == ["batch running", "download closed"]


async def test_off_the_loop_runs_one_batch_at_a_time() -> None:
    """More formatting threads would only take the interpreter lock from the event loop."""
    running, most = 0, 0
    lock = threading.Lock()

    def job(_: int) -> int:
        nonlocal running, most
        with lock:
            running += 1
            most = max(most, running)
        threading.Event().wait(0.05)
        with lock:
            running -= 1
        return threading.get_ident()

    threads = await asyncio.gather(*(spreadsheets.off_the_loop(job, n) for n in range(3)))

    assert most == 1
    assert threading.get_ident() not in threads


async def _until(condition: Callable[[], object], *, seconds: float = 20) -> None:
    """Poll: what is waited for here (a thread, Uvicorn's requests) sets no asyncio event."""
    async with asyncio.timeout(seconds):
        while not condition():  # noqa: ASYNC110
            await asyncio.sleep(0.01)


@contextlib.asynccontextmanager
async def _serving(app: FastAPI) -> AsyncIterator[tuple[uvicorn.Server, int]]:
    """``app`` behind a real Uvicorn on this event loop, as in production."""
    config = uvicorn.Config(app, host="127.0.0.1", port=0, lifespan="off", log_config=None)
    server = uvicorn.Server(config)
    serving = asyncio.create_task(server.serve())
    try:
        await _until(lambda: server.started)
        yield server, server.servers[0].sockets[0].getsockname()[1]
    finally:
        server.should_exit = True
        await serving


_HISTORY = "/api/v1/admin/bookings/history?from_date=2026-12-01&format="
_ACTIVITY = "/api/v1/admin/audit-logs?format="


@pytest.mark.parametrize(
    ("path", "repo", "module", "per_row"),
    [
        (f"{_HISTORY}xlsx", history_repo, booking_history, "_what_happened"),
        (f"{_ACTIVITY}xlsx", audit_repo, activity_export, "_plain_texts"),
        (f"{_HISTORY}csv", history_repo, booking_history, "_what_happened"),
        (f"{_ACTIVITY}csv", audit_repo, activity_export, "_plain_texts"),
    ],
    ids=["history-xlsx", "activity-xlsx", "history-csv", "activity-csv"],
)
async def test_a_download_stops_building_once_the_client_is_gone(
    db_session: AsyncSession,
    test_app: FastAPI,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    path: str,
    repo: object,
    module: object,
    per_row: str,
) -> None:
    """A workbook is built before the response starts, so nothing else noticed a client that
    left: a big one went on for minutes, its transaction open. (The CSV stream is cancelled by
    Starlette, which this pins down now that its rows are made in a thread.)"""
    await _seed(db_session)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    token, _ = create_session_token(admin.id, test_config)
    monkeypatch.setattr(repo, "STREAM_BATCH", 100)  # ROWS rows in six batches
    real: Callable[..., Any] = getattr(module, per_row)
    building, client_left = threading.Event(), threading.Event()
    formatted: list[object] = []

    def spy(*args: Any) -> Any:
        formatted.append(args)
        if not building.is_set():
            building.set()
            client_left.wait(timeout=5)  # hold the first batch while the client goes away
        return real(*args)

    monkeypatch.setattr(module, per_row, spy)
    temporary_files = list(ALL_TEMP_FILES)

    async with _serving(test_app) as (server, port):
        _, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(
            f"GET {path} HTTP/1.1\r\nHost: testserver\r\n"
            f"Cookie: {SESSION_COOKIE}={token}\r\n\r\n".encode()
        )
        await writer.drain()
        await _until(building.is_set)
        writer.close()
        await writer.wait_closed()
        await asyncio.sleep(0.3)  # the server sees the connection drop
        client_left.set()
        await _until(lambda: not server.server_state.tasks)  # until the request has ended

    assert len(formatted) == 100  # the batch that was running, then no more
    assert list(ALL_TEMP_FILES) == temporary_files  # the half-written sheet is removed
    assert not [record for record in caplog.records if record.levelno >= logging.ERROR]
