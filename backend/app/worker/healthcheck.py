"""Docker healthcheck for the worker (#78): ``python -m app.worker.healthcheck``.

The scheduler loop touches the heartbeat file every 30 s; this exits 1 when the file is missing
or older than ``MAX_AGE_SECONDS`` (120), 0 otherwise.
"""

import sys
import time
from pathlib import Path

from app.worker.scheduler import HEARTBEAT_PATH

MAX_AGE_SECONDS = 120


def is_healthy(path: Path = HEARTBEAT_PATH, *, now: float | None = None) -> bool:
    """True when ``path`` exists and was touched at most ``MAX_AGE_SECONDS`` ago."""
    try:
        modified = path.stat().st_mtime
    except OSError:
        return False
    return (time.time() if now is None else now) - modified <= MAX_AGE_SECONDS


def main() -> None:
    """Exit non-zero when the heartbeat is stale."""
    if not is_healthy():
        print("worker heartbeat is missing or stale", file=sys.stderr)  # noqa: T201
        sys.exit(1)


if __name__ == "__main__":
    main()
