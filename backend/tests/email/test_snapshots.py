"""Golden-file tests of every email, text and HTML (#76): the exact words and markup sent.

The samples are the preview command's (``python -m app.services.email.preview``), so what the
sports office reviews in UAT is exactly what these files pin. After an intended wording or layout
change, regenerate them and review the diff::

    UPDATE_EMAIL_SNAPSHOTS=1 uv run pytest tests/email
"""

import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from app.models.enums import EmailTemplate
from app.services.email import layout, preview
from app.services.email.render import render
from app.services.notifications import CancellationCause
from tests.conftest import make_test_config

SNAPSHOTS = Path(__file__).parent / "snapshots"
UPDATE = os.environ.get("UPDATE_EMAIL_SNAPSHOTS") == "1"

# (snapshot name, template, sample options, SMTP_REPLY_TO)
CASES: list[tuple[str, EmailTemplate, dict[str, Any], str | None]] = [
    ("verification_approved", EmailTemplate.VERIFICATION_APPROVED, {}, None),
    (
        "verification_approved_with_reply_to",
        EmailTemplate.VERIFICATION_APPROVED,
        {},
        "sports.office@ahduni.edu.in",
    ),
    ("verification_revoked_id_rejected", EmailTemplate.VERIFICATION_REVOKED, {}, None),
    (
        "verification_revoked_id_rejected_no_reupload",
        EmailTemplate.VERIFICATION_REVOKED,
        {"allow_reupload": False},
        None,
    ),
    (
        "verification_revoked_access_revoked",
        EmailTemplate.VERIFICATION_REVOKED,
        {"kind": "access_revoked"},
        None,
    ),
    (
        "verification_revoked_access_revoked_reupload",
        EmailTemplate.VERIFICATION_REVOKED,
        {"kind": "access_revoked", "allow_reupload": True},
        None,
    ),
    ("verification_expiring", EmailTemplate.VERIFICATION_EXPIRING, {}, None),
    ("booking_cancelled_by_admin", EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, {}, None),
]

# #77: the wording of every variant, text part only (the HTML shares the layout pinned above).
TEXT_CASES: list[tuple[str, EmailTemplate, dict[str, Any]]] = [
    *[
        (
            f"verification_expiring_{days}_days",
            EmailTemplate.VERIFICATION_EXPIRING,
            {"days_left": days},
        )
        for days in (0, 1, 30)
    ],
    *[
        (
            f"cancelled_{cause.value.lower()}_{count}",
            EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
            {"cause": cause, "bookings": count},
        )
        for cause in CancellationCause
        for count in (1, 3)
    ],
    (
        "cancelled_more_than_20",
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
        {"cause": CancellationCause.STAFF_CANCEL, "bookings": 25},
    ),
]


@pytest.fixture(autouse=True)
def _fixed_config(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(layout, "get_config", lambda: make_test_config(APP_BASE_URL=preview.BASE))
    yield


def _check(path: Path, actual: str) -> None:
    if UPDATE:
        path.parent.mkdir(exist_ok=True)
        path.write_text(actual, encoding="utf-8", newline="\n")
        return
    assert path.exists(), f"{path.name} is missing: run with UPDATE_EMAIL_SNAPSHOTS=1"
    assert actual == path.read_text(encoding="utf-8"), (
        f"{path.name} differs: review the change, then run with UPDATE_EMAIL_SNAPSHOTS=1"
    )


@pytest.mark.parametrize(
    ("name", "template", "options", "reply_to"), CASES, ids=[c[0] for c in CASES]
)
def test_email_matches_its_snapshot(
    name: str,
    template: EmailTemplate,
    options: dict[str, Any],
    reply_to: str | None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = make_test_config(APP_BASE_URL=preview.BASE, SMTP_REPLY_TO=reply_to)
    monkeypatch.setattr(layout, "get_config", lambda: cfg)
    mail = render(template, preview.sample_payload(template, **options))
    assert mail.html is not None
    _check(SNAPSHOTS / f"{name}.txt", f"Subject: {mail.subject}\n\n{mail.text}")
    _check(SNAPSHOTS / f"{name}.html", mail.html)


@pytest.mark.parametrize(
    ("name", "template", "options"), TEXT_CASES, ids=[c[0] for c in TEXT_CASES]
)
def test_email_variant_matches_its_text_snapshot(
    name: str, template: EmailTemplate, options: dict[str, Any]
) -> None:
    mail = render(template, preview.sample_payload(template, **options))
    _check(SNAPSHOTS / f"{name}.txt", f"Subject: {mail.subject}\n\n{mail.text}")


def test_every_snapshot_file_belongs_to_a_case() -> None:
    expected = {f"{name}.{ext}" for name, *_ in CASES for ext in ("txt", "html")}
    expected |= {f"{name}.txt" for name, *_ in TEXT_CASES}
    assert {p.name for p in SNAPSHOTS.iterdir()} == expected
