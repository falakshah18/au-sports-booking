"""The terms and conditions text: its placeholder default and length limit (migration 0014).

Students accept ``system_settings.terms_text`` once after every ID approval or renewal before they
can book (``GET /me`` ``must_accept_terms``, ``POST /me/terms/accept``). Until the sports office
writes the real terms, the server default is this clearly-marked placeholder. Migration 0014
repeats both values; ``alembic check`` and ``tests/unit/test_system_settings.py`` keep them equal.
"""

from typing import Final

DEFAULT_TERMS_TEXT: Final = (
    "These terms will be added by the sports office. Until then: play safely, respect the "
    "courts and other players, and follow staff instructions."
)
TERMS_TEXT_MAX_LENGTH: Final = 20_000
