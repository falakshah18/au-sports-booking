"""Every change to ``users.verified_until`` goes through ``verification.set_verified_until`` (#80).

The expiry reminder is sent once per date because that function clears
``expiry_reminder_sent_at`` whenever the date changes. A direct assignment elsewhere would keep a
stale stamp (no reminder for a new date). The seed builds fresh rows and is exempt.
"""

import re
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"
ALLOWED = {APP / "services" / "verification.py"}
EXEMPT_DIRS = {APP / "seed"}
ASSIGNMENT = re.compile(r"\.verified_until\s*=(?!=)")


def test_verified_until_is_only_assigned_in_set_verified_until() -> None:
    offenders = [
        f"{path.relative_to(APP).as_posix()}:{number}"
        for path in sorted(APP.rglob("*.py"))
        if path not in ALLOWED and not any(path.is_relative_to(d) for d in EXEMPT_DIRS)
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1)
        if ASSIGNMENT.search(line)
    ]
    assert offenders == []


def test_the_pattern_catches_an_assignment_but_not_a_comparison() -> None:
    assert ASSIGNMENT.search("    user.verified_until = None")
    assert ASSIGNMENT.search("user.verified_until=date.today()")
    assert not ASSIGNMENT.search("if user.verified_until == today:")
    assert not ASSIGNMENT.search("User.verified_until.between(a, b)")
