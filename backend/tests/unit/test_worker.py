"""``python -m app.worker``: the loop runs until SIGTERM or SIGINT, then returns cleanly."""

import signal
import threading
from collections.abc import Callable
from types import FrameType

import pytest

from app.core.config import AppConfig
from app.worker import __main__ as worker

Handler = Callable[[int, FrameType | None], None]


@pytest.mark.parametrize("signum", [signal.SIGTERM, signal.SIGINT])
def test_the_loop_waits_until_a_stop_signal_arrives(
    test_config: AppConfig, monkeypatch: pytest.MonkeyPatch, signum: int
) -> None:
    handlers: dict[int, Handler] = {}
    waits: list[float | None] = []

    class _Event(threading.Event):
        def wait(self, timeout: float | None = None) -> bool:
            waits.append(timeout)
            if len(waits) == 3:  # the signal arrives while the worker is idle
                handlers[signum](signum, None)
            return self.is_set()

    monkeypatch.setattr(signal, "signal", lambda num, handler: handlers.__setitem__(num, handler))
    monkeypatch.setattr(threading, "Event", _Event)
    monkeypatch.setattr(worker, "get_config", lambda: test_config)

    worker.main()

    assert set(handlers) == {signal.SIGTERM, signal.SIGINT}
    assert waits == [1.0, 1.0, 1.0]
