"""Accessibility of every email (#92 finding 7, the #76 and #77 templates).

For every template and variant: a plain-text part, no text under 16 px, descriptive link text
(never "click here" or a bare URL), and the language and direction declared both on ``<html>``
and on the outer wrapper inside ``<body>`` (Gmail and some webmail drop ``<html>`` and ``<head>``,
so a declaration only there is lost; ``dir="ltr"`` keeps the English text left-to-right in a
right-to-left mail client and around an Arabic or Hebrew name).
"""

import re
from collections.abc import Iterator
from email.message import EmailMessage
from html import unescape
from typing import Any

import pytest

from app.models.enums import EmailTemplate
from app.services.email import layout, preview
from app.services.email.render import RenderedEmail, render
from app.services.email.smtp import SmtpSettings, build_message
from app.services.notifications import CancellationCause
from tests.conftest import make_test_config

VARIANTS: list[tuple[str, EmailTemplate, dict[str, Any]]] = [
    ("approved", EmailTemplate.VERIFICATION_APPROVED, {}),
    ("id_rejected", EmailTemplate.VERIFICATION_REVOKED, {}),
    ("id_rejected_no_reupload", EmailTemplate.VERIFICATION_REVOKED, {"allow_reupload": False}),
    ("access_revoked", EmailTemplate.VERIFICATION_REVOKED, {"kind": "access_revoked"}),
    (
        "access_revoked_reupload",
        EmailTemplate.VERIFICATION_REVOKED,
        {"kind": "access_revoked", "allow_reupload": True},
    ),
    *[
        (f"expiring_{days}", EmailTemplate.VERIFICATION_EXPIRING, {"days_left": days})
        for days in (0, 1, 7, 30)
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
]
IDS = [v[0] for v in VARIANTS]

# Generic link text that says nothing out of context (WCAG 2.4.4).
_VAGUE = re.compile(r"^(click here|here|click|link|this link|more|read more|learn more|go)$", re.I)


@pytest.fixture(autouse=True)
def _config(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    cfg = make_test_config(APP_BASE_URL=preview.BASE)
    monkeypatch.setattr(layout, "get_config", lambda: cfg)
    yield


def _mail(template: EmailTemplate, options: dict[str, Any]) -> RenderedEmail:
    return render(template, preview.sample_payload(template, **options))


def _html(mail: RenderedEmail) -> str:
    assert mail.html is not None
    return mail.html


def test_every_template_is_covered() -> None:
    assert {t for _, t, _ in VARIANTS} == set(EmailTemplate)


@pytest.mark.parametrize(("name", "template", "options"), VARIANTS, ids=IDS)
def test_every_email_has_a_plain_text_part_sent_first(
    name: str, template: EmailTemplate, options: dict[str, Any]
) -> None:
    mail = _mail(template, options)
    assert mail.text.strip()
    settings = SmtpSettings(
        host="mailpit",
        port=1025,
        security="none",
        from_address="AU Sports Booking <team@example.test>",
    )
    message: EmailMessage = build_message(settings, "aarav.p@ahduni.edu.in", mail)
    assert message.get_content_type() == "multipart/alternative"
    parts = list(message.iter_parts())
    # Plain text first, HTML last: clients show the last part they can render.
    assert parts[0].get_content_type() == "text/plain"
    assert parts[-1].get_content_type() in {"multipart/related", "text/html"}
    plain = message.get_body(preferencelist=("plain",))
    assert plain is not None and plain.get_content() == mail.text


@pytest.mark.parametrize(("name", "template", "options"), VARIANTS, ids=IDS)
def test_no_text_is_smaller_than_16px(
    name: str, template: EmailTemplate, options: dict[str, Any]
) -> None:
    sizes = [int(px) for px in re.findall(r"font-size:\s*(\d+)px", _html(_mail(template, options)))]
    assert sizes, "every text block sets its size inline"
    assert min(sizes) >= 16, sizes
    assert not re.search(r"font-size:\s*[\d.]+(em|rem|pt|%)", _html(_mail(template, options)))


@pytest.mark.parametrize(("name", "template", "options"), VARIANTS, ids=IDS)
def test_link_text_says_where_it_goes(
    name: str, template: EmailTemplate, options: dict[str, Any]
) -> None:
    mail = _mail(template, options)
    links = re.findall(r"<a\b[^>]*>(.*?)</a>", _html(mail), flags=re.S)
    assert links
    for raw in links:
        label = unescape(re.sub(r"<[^>]+>", "", raw)).strip()
        assert len(label.split()) >= 2, label
        assert not _VAGUE.match(label), label
        assert "http" not in label and "www." not in label, label
        # The text part writes the same label before the URL ("Book a court: https://...").
        assert re.search(rf"^{re.escape(label)}: {re.escape(preview.BASE)}/", mail.text, re.M)
    assert not re.search(r"click here", mail.text + _html(mail), re.I)


@pytest.mark.parametrize(("name", "template", "options"), VARIANTS, ids=IDS)
def test_language_and_direction_are_declared_where_webmail_keeps_them(
    name: str, template: EmailTemplate, options: dict[str, Any]
) -> None:
    html = _html(_mail(template, options))
    assert '<html lang="en" dir="ltr">' in html
    body = html.split("<body", 1)[1]
    # The first element inside <body> is the outer wrapper every client keeps.
    first = re.search(r">\s*(<[a-z]+\b[^>]*>)", body)
    assert first is not None
    assert 'lang="en"' in first.group(1) and 'dir="ltr"' in first.group(1), first.group(1)


@pytest.mark.parametrize(("name", "template", "options"), VARIANTS, ids=IDS)
def test_every_image_has_a_text_alternative(
    name: str, template: EmailTemplate, options: dict[str, Any]
) -> None:
    for img in re.findall(r"<img\b[^>]*>", _html(_mail(template, options))):
        assert re.search(r'alt="[^"]+"', img), img
