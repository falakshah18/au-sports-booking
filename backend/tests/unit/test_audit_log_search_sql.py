"""The Activity log search condition, compiled (no database; review of #354, round 4).

Sport rows are matched by the names their line shows (``_sport_condition``); the database tests
are in ``tests/integration/test_activity_log_sport_search.py``.
"""

import re

from sqlalchemy.dialects import postgresql

from app.repositories import audit_logs
from app.services import audit_summaries

_PG = postgresql.dialect()  # type: ignore[no-untyped-call]


def _sql(q: str) -> tuple[str, dict[str, object]]:
    compiled = audit_logs._q_condition(q, matches_settings=False).compile(dialect=_PG)
    return str(compiled), dict(compiled.params)


def test_search_reads_stored_names_for_the_actions_whose_line_names_the_sport() -> None:
    """Kept in step with audit_summaries: an action that starts naming the sport as it was must
    be searched the same way (or a rename makes its lines unfindable again)."""
    named = {
        action.value
        for action, template in audit_summaries.TEMPLATES.items()
        if template in (audit_summaries._sport_created, audit_summaries._sport_updated)
    }
    assert set(audit_logs._NAMED_SPORT_ACTIONS) == named


def test_sport_rows_are_matched_on_the_stored_names() -> None:
    sql, params = _sql("Squash")
    keys = [value for value in params.values() if value != "%Squash%"]
    # details.sport_name, details -> 'after' ->> 'name' and details -> 'before' ->> 'name'.
    assert {"sport_name", "after", "before", "name"} <= {k for k in keys if isinstance(k, str)}
    # A blank stored name counts as none, as on the line (audit_summaries._text).
    assert "btrim" in sql


def test_stored_text_is_a_json_string_only() -> None:
    """->> alone turns 123, true or an object into text the line never shows (round 5)."""
    sql, _ = _sql("Squash")
    assert "jsonb_typeof" in sql
    # No ILIKE straight on ->> text: every stored value goes through _stored_text first.
    assert re.search(r"->> %\(\w+\)s\)?(::\w+)? ILIKE", sql) is None, sql


def test_the_whitespace_trimmed_is_exactly_what_python_strips() -> None:
    """str.strip() removes str.isspace() characters, U+3000 and tabs included."""
    everything = "".join(chr(code) for code in range(0x110000) if chr(code).isspace())
    assert everything == audit_logs._PY_WHITESPACE
    assert ("\u3000\t Squash \x85\xa0").strip(audit_logs._PY_WHITESPACE) == "Squash"


def test_q_is_a_bound_parameter_matched_literally() -> None:
    sql, params = _sql("50%_off' OR 1=1 --")
    assert "50%" not in sql
    assert "OR 1=1" not in sql
    patterns = {value for value in params.values() if isinstance(value, str) and "50" in value}
    assert patterns == {"%50\\%\\_off' OR 1=1 --%"}
