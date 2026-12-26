"""What the docs say about the logged, rate-limited client address matches the code (25 Dec 2026).

LP-01 changed ``TRUSTED_PROXY_HOPS`` to "exactly n entries: the n-th from the right, otherwise
the right-most", but the comment on the setting kept the old rule (BACKEND-2), and two docs said
the access log's ``client_ip`` could not be chosen by a caller, which the documented residual risk
contradicts (BACKEND-3).
"""

import re
from pathlib import Path

from app.core.client_ip import trusted_client_ip

REPO = Path(__file__).resolve().parents[3]


def _setting_comment() -> str:
    source = (REPO / "backend" / "app" / "core" / "config.py").read_text(encoding="utf-8")
    match = re.search(r"((?:[ \t]*#[^\n]*\n)+)[ \t]*TRUSTED_PROXY_HOPS:", source)
    assert match, "TRUSTED_PROXY_HOPS has no comment"
    return " ".join(line.strip().lstrip("#").strip() for line in match.group(1).splitlines())


def test_the_setting_comment_states_the_rule_the_code_uses() -> None:
    comment = _setting_comment()
    assert "the n-th entry from the right is the client" not in comment  # the rule before LP-01
    assert "exactly n entries" in comment
    assert "right-most" in comment
    # The finding's example, read both ways: exactly two entries -> the left one; three -> the
    # right-most, never the second from the right.
    assert trusted_client_ip(["203.0.113.9", "198.51.100.66"], None, 2) == "203.0.113.9"
    forged = ["1.1.1.1", "203.0.113.9", "198.51.100.66"]
    assert trusted_client_ip(forged, None, 2) == "198.51.100.66"


def test_no_doc_says_a_caller_can_never_choose_the_logged_client_ip() -> None:
    security = (REPO / "docs" / "04-engineering" / "security.md").read_text(encoding="utf-8")
    backend = (REPO / "handover" / "code-reference" / "backend.md").read_text(encoding="utf-8")
    assert "so clients cannot spoof it" not in security
    assert "never one the caller chose" not in backend
    # Both now point at the residual risk instead.
    line = next(row for row in backend.splitlines() if row.startswith("| `AccessLogMiddleware`"))
    assert "forges exactly one" in line and "edge_ip" in line
    assert "forges exactly one `X-Forwarded-For` entry still picks it" in security
