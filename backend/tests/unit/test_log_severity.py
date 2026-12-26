"""Cloud Logging takes an entry's severity from the ``severity`` field of a JSON line.

Without it every line lands as ``DEFAULT``, so ``severity>=ERROR`` finds nothing and a log-based
error alert can never fire (logging.md, "Application log format").
"""

import json
import logging

import pytest

from app.core.logging import JsonFormatter


@pytest.mark.parametrize(
    "level", [logging.DEBUG, logging.INFO, logging.WARNING, logging.ERROR, logging.CRITICAL]
)
def test_each_line_carries_the_severity_cloud_logging_reads(level: int) -> None:
    record = logging.LogRecord("app.test", level, __file__, 1, "hello", None, None)

    entry = json.loads(JsonFormatter().format(record))

    assert entry["severity"] == logging.getLevelName(level)
    assert entry["level"] == logging.getLevelName(level)


def test_a_caller_cannot_overwrite_the_severity() -> None:
    record = logging.LogRecord("app.test", logging.ERROR, __file__, 1, "boom", None, None)
    record.severity = "DEBUG"  # what ``extra={"severity": "DEBUG"}`` leaves on the record

    entry = json.loads(JsonFormatter().format(record))

    assert entry["severity"] == "ERROR"
