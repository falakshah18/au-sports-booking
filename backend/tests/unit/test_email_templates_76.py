"""Rendering of the ID approved / ID rejected / access stopped emails (#76).

Wording from the issue (decision F7: ship it, the office reviews it in UAT), the footer from F6
(no inbox the office reads yet: "please don't reply, visit the sports office"), the reject reason
rules from R1 (always there, never an empty quote) and the re-upload choice from H16.
"""

import re
from collections.abc import Iterator
from html import unescape
from pathlib import Path
from typing import Any

import pytest

from app.core.config import AppConfig
from app.models.enums import EmailTemplate, RejectionCode
from app.services.email import layout
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.render import EmailRenderError, RenderedEmail, render
from tests.conftest import make_test_config

BASE = "https://sports.example.test"
NO_REPLY = "Please don't reply to this email. Visit the sports office if you need help."
REPLY = "Reply to this email or visit the sports office if you need help."
SENT_BY = (
    "Sent by the Sports Office of Ahmedabad University through its Sports Booking app. "
    "You get this email because you use the app."
)

_REVOKED: dict[str, Any] = {
    "full_name": "Asha Rao",
    "reason": "The photo is too dark to read.",
    "reason_code": "PHOTO_UNCLEAR",
    "reupload_path": "/onboarding/photos",
}
_APPROVED: dict[str, Any] = {"full_name": "Asha Rao", "verified_until": "2027-06-30"}


@pytest.fixture(autouse=True)
def config(monkeypatch: pytest.MonkeyPatch) -> Iterator[AppConfig]:
    cfg = make_test_config(APP_BASE_URL=BASE + "/")
    monkeypatch.setattr(layout, "get_config", lambda: cfg)
    yield cfg


def _revoked(**extra: object) -> RenderedEmail:
    return render(EmailTemplate.VERIFICATION_REVOKED, {**_REVOKED, **extra})


def _approved(**extra: object) -> RenderedEmail:
    return render(EmailTemplate.VERIFICATION_APPROVED, {**_APPROVED, **extra})


def _html(mail: RenderedEmail) -> str:
    assert mail.html is not None
    return mail.html


def _visible_html_text(mail: RenderedEmail) -> str:
    """The HTML part as a reader sees it: tags dropped, entities decoded, spaces collapsed."""
    without_tags = re.sub(r"<[^>]+>", " ", _html(mail).replace("<br>", "\n"))
    return re.sub(r"\s+", " ", unescape(without_tags)).strip()


def _all_variants() -> list[RenderedEmail]:
    return [
        _approved(),
        _revoked(),
        _revoked(allow_reupload=False),
        _revoked(kind="access_revoked"),
        _revoked(kind="access_revoked", allow_reupload=True),
    ]


# --- Wording -------------------------------------------------------------------------------


def test_approved() -> None:
    mail = _approved()
    assert mail.subject == "You can now book sports courts at Ahmedabad University"
    assert mail.text.startswith("Hi Asha,\n\n")
    assert (
        "Good news: the sports office has checked your ID card. You can now book a court on "
        "the University's sports courts." in mail.text
    )
    assert "Your access lasts until 30 June 2027. We'll email you before it ends." in mail.text
    assert f"Book a court: {BASE}/book\n" in mail.text
    # One booking takes the whole court (ADR-014), so friends come along instead of booking.
    assert (
        'tap "Invite friends" to share the details. Your friends play on your court and '
        "don't need to book separately." in mail.text
    )
    assert "Each friend books their own spot" not in mail.text
    assert f'href="{BASE}/book"' in _html(mail)


@pytest.mark.parametrize("name", [None, "", "   ", "\u200b\u200d", "\u202e", "\t\n"])
def test_a_student_without_a_usable_name_is_greeted_as_there(name: str | None) -> None:
    assert _approved(full_name=name).text.startswith("Hi there,\n")
    assert _revoked(full_name=name).text.startswith("Hi there,\n")


@pytest.mark.parametrize("code", list(RejectionCode))
def test_rejected_quotes_the_reason_for_every_code(code: RejectionCode) -> None:
    mail = _revoked(reason_code=code.value, reason="Sentence from the office.")
    assert mail.subject == "Please send your ID card photos again"
    assert (
        "The sports office couldn't accept your ID card photos, so you can't book courts yet."
        in mail.text
    )
    assert 'Message from the sports office:\n"Sentence from the office."' in mail.text
    assert (
        "Sending new photos takes about a minute:\n"
        "- Fit all 4 corners of the card in the frame\n"
        "- Hold steady until the text is sharp\n"
        "- Avoid glare from lights or windows" in mail.text
    )
    assert f"Send new photos: {BASE}/onboarding/photos\n" in mail.text
    assert "Sentence from the office." in _html(mail)
    assert code.value not in mail.text and code.value not in mail.subject  # never mapped


def test_rejected_without_a_new_upload_sends_the_student_to_the_office() -> None:
    mail = _revoked(allow_reupload=False)
    assert mail.subject == "The sports office couldn't accept your ID card photos"
    assert 'Message from the sports office:\n"The photo is too dark to read."' in mail.text
    assert "Please visit the sports office to sort this out." in mail.text
    assert "Fit all 4 corners" not in mail.text
    assert "/onboarding/photos" not in mail.text and "/onboarding/photos" not in _html(mail)
    assert f"Open Sports Booking: {BASE}/rejected\n" in mail.text


def test_access_stopped_defaults_to_no_new_upload() -> None:
    """H16: stopping access defaults to allow_reupload = false (the office decides)."""
    mail = _revoked(kind="access_revoked")
    assert mail.subject == "Your sports booking access at Ahmedabad University has been stopped"
    assert (
        "The sports office has stopped your access to Ahmedabad University Sports Booking, so "
        "you can't book courts for now." in mail.text
    )
    assert 'Reason from the sports office:\n"The photo is too dark to read."' in mail.text
    assert "To get your access back, please visit the sports office." in mail.text
    assert "send new ID photos" not in mail.text
    assert "couldn't accept" not in mail.text and "Fit all 4 corners" not in mail.text
    assert f"Open Sports Booking: {BASE}/rejected\n" in mail.text


def test_access_stopped_with_a_fixable_reason_offers_new_photos() -> None:
    mail = _revoked(kind="access_revoked", allow_reupload=True)
    assert (
        "If your details or ID card need updating, open the app and send new ID photos. If you "
        "think this is a mistake, visit the sports office." in mail.text
    )
    assert "To get your access back" not in mail.text
    assert f"Open Sports Booking: {BASE}/onboarding/photos\n" in mail.text


def test_rejection_defaults_to_a_new_upload() -> None:
    """H16: rejecting defaults to allow_reupload = true, the behaviour before the flag."""
    assert _revoked().text == _revoked(allow_reupload=True).text


# --- Footer (F6) and layout ------------------------------------------------------------------


def test_without_a_reply_to_every_email_says_dont_reply() -> None:
    for mail in _all_variants():
        assert mail.text.rstrip().endswith(NO_REPLY)
        assert SENT_BY in mail.text
        assert REPLY not in mail.text
        assert NO_REPLY.replace("'", "&#x27;") in _html(mail) and SENT_BY in _html(mail)


def test_with_a_reply_to_the_footer_invites_replies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = make_test_config(APP_BASE_URL=BASE, SMTP_REPLY_TO="sports.office@ahduni.edu.in")
    monkeypatch.setattr(layout, "get_config", lambda: cfg)
    for mail in _all_variants():
        assert mail.text.rstrip().endswith(REPLY)
        assert NO_REPLY not in mail.text
        assert "sports.office@" not in mail.text  # the footer names no address


def test_the_html_is_the_branded_single_column_layout() -> None:
    for mail in _all_variants():
        html = _html(mail)
        assert html.startswith("<!DOCTYPE html>")
        assert '<html lang="en" dir="ltr">' in html
        assert 'role="presentation"' in html
        assert "max-width:600px" in html
        assert "font-family:Arial,Helvetica,sans-serif" in html
        assert "#801214" in html  # AU red header band and button
        assert "#F2EFEC" in html  # "Sports Booking" in off-white
        assert "Sports Booking" in html
        assert "<img" not in html  # no logo, no external images or tracking pixels (#107)
        # The owner decided on 22 Dec 2026: always "Ahmedabad University", never "AU" (this
        # replaces the #107 rule that kept the University's name out of the email).
        assert layout.WORDMARK == "Ahmedabad University Sports Booking"
        assert layout.WORDMARK in html
        # One primary button: the only link in the body.
        assert len(re.findall(r"<a\b", html)) == 1


def test_no_email_calls_the_university_au() -> None:
    """Owner, 22 Dec 2026: subject, text and what the HTML shows never say "AU" on its own."""
    for mail in _all_variants():
        for shown in (mail.subject, mail.text, _visible_html_text(mail)):
            assert re.search(r"\bAU\b", shown) is None, shown


def test_no_email_carries_a_logo_or_any_attachment() -> None:
    for mail in _all_variants():
        assert mail.inline_images == ()
        assert not (Path(layout.__file__).parent / "assets").exists()


def test_every_link_starts_with_app_base_url() -> None:
    for mail in _all_variants():
        for url in re.findall(r"https?://\S+", mail.text):
            assert url.startswith(BASE + "/")
            assert "//" not in url.removeprefix("https://")
        for href in re.findall(r'href="([^"]*)"', _html(mail)):
            assert unescape(href).startswith(BASE + "/")


def test_text_and_html_say_the_same_thing() -> None:
    for mail in _all_variants():
        html_text = _visible_html_text(mail)
        for paragraph in mail.text.split("\n\n"):
            for line in paragraph.splitlines():
                line = line.strip()
                if not line or line == "--":
                    continue
                if ": http" in line:  # the written-out button link
                    label, url = line.split(": ", 1)
                    assert label in html_text and f'href="{url}"' in _html(mail)
                    continue
                assert re.sub(r"\s+", " ", line) in html_text, line


# --- Subjects and privacy ------------------------------------------------------------------


def test_subjects_are_short_one_line_and_private() -> None:
    for mail in [*_all_variants(), _revoked(reason="Secret reason\r\nBcc: x@evil.test")]:
        assert len(mail.subject) <= 70
        assert "\n" not in mail.subject and "\r" not in mail.subject
        assert "Asha" not in mail.subject and "Secret" not in mail.subject
        assert mail.text and mail.html


def test_nothing_but_the_first_name_date_and_reason_is_shown() -> None:
    for mail in _all_variants():
        for part in (mail.text, _html(mail)):
            assert "Rao" not in part
            assert "@" not in part
            assert "PHOTO_UNCLEAR" not in part


# --- The reason (R1) -----------------------------------------------------------------------


def test_the_reason_is_escaped_in_html_and_unchanged_in_text() -> None:
    mail = _revoked(reason="<script>alert(1)</script>")
    assert '"<script>alert(1)</script>"' in mail.text
    assert "<script>" not in _html(mail)
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in _html(mail)


def test_html_in_the_reason_never_becomes_markup() -> None:
    hostile = '"><img src=x onerror=alert(1)><a href="https://evil.test">click</a>'
    mail = _revoked(reason=hostile)
    html = _html(mail)
    assert "<img src=x" not in html and 'href="https://evil.test"' not in html
    assert len(re.findall(r"<a\b", html)) == 1
    assert "<img" not in html


@pytest.mark.parametrize(
    "reason",
    ["", " ", "    \t ", "\u200b" * 6, "\u3164" * 5, "abcd", "\u202eab\u202ecd"],
)
def test_a_reason_with_fewer_than_5_visible_characters_is_refused(reason: str) -> None:
    with pytest.raises(EmailRenderError):
        _revoked(reason=reason)


def test_a_reason_longer_than_500_characters_is_refused() -> None:
    assert '"' + "x" * 500 + '"' in _revoked(reason="x" * 500).text
    with pytest.raises(EmailRenderError):
        _revoked(reason="x" * 501)


def test_direction_controls_and_line_breaks_are_cleaned_from_the_reason() -> None:
    mail = _revoked(reason="Photo\u202e gnorw\r\nBcc: someone\u2066 else\u2069")
    for part in (mail.text, _html(mail)):
        for ch in "\u202e\u2066\u2069\r":
            assert ch not in part
    assert '"Photo gnorw Bcc: someone else"' in mail.text


def test_unicode_line_separators_in_the_reason_become_spaces() -> None:
    """U+2028/U+2029/U+0085 would break the quoted line in the text part (not a header)."""
    mail = _revoked(reason="Retake\u2028the\u2029photo\x85now\u00a0\u00a0please")
    assert '"Retake the photo now please"' in mail.text
    for part in (mail.text, _html(mail)):
        assert not any(ch in part for ch in "\u2028\u2029\x85")


def test_a_reply_to_with_a_line_break_never_starts() -> None:
    from pydantic import ValidationError

    for hostile in ("office@ahduni.edu.in\r\nBcc: x@evil.test", "office@ahduni.edu.in\nX: y"):
        with pytest.raises(ValidationError):
            make_test_config(SMTP_REPLY_TO=hostile)


def test_the_reply_to_header_is_the_configured_inbox_only() -> None:
    from app.services.email.smtp import SmtpSettings, build_message

    settings = SmtpSettings(
        host="mailpit",
        port=1025,
        security="none",
        from_address="AU Sports Booking <team@example.test>",
        reply_to="sports.office@ahduni.edu.in",
    )
    mime = build_message(settings, "asha.r@ahduni.edu.in", _revoked())
    assert mime.get_all("Reply-To") == ["sports.office@ahduni.edu.in"]
    assert mime.get_all("Bcc") is None and mime.get_all("Cc") is None
    assert mime["Subject"] == "Please send your ID card photos again"


def test_joiners_inside_the_reason_are_kept() -> None:
    reason = "ફોટો સ્પષ્ટ નથી. क्\u200dया आप फिर से भेजेंगे? 👨\u200d👩\u200d👧"
    mail = _revoked(reason=reason)
    assert f'"{reason}"' in mail.text
    assert reason in _html(mail)


# --- Names ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("full_name", "greeting"),
    [
        ("નમ્\u200dરતા શાહ", "Hi નમ્\u200dરતા,"),
        ("लक्\u200cष्मी देवी", "Hi लक्\u200cष्मी,"),  # a joiner inside the word stays
        ("अर्जुन\u200c कुमार", "Hi अर्जुन,"),  # a trailing one draws nothing
        ("\u202eAsha Rao", "Hi Asha,"),
        ("Asha\u200b Rao", "Hi Asha,"),
        ("  Asha  ", "Hi Asha,"),
        ("<b>Asha</b> Rao", "Hi <b>Asha</b>,"),
    ],
)
def test_the_greeting_uses_a_clean_first_name(full_name: str, greeting: str) -> None:
    mail = _approved(full_name=full_name)
    assert mail.text.startswith(greeting + "\n")
    assert "<b>" not in _html(mail)


def test_a_very_long_name_stays_out_of_the_subject_and_wraps_in_html() -> None:
    mail = _approved(full_name="A" * 200 + " Rao")
    assert mail.text.startswith("Hi " + "A" * 200 + ",")
    assert mail.subject == "You can now book sports courts at Ahmedabad University"
    assert "overflow-wrap:anywhere" in _html(mail)


# --- Bad payloads --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        {**_REVOKED, "kind": "other"},
        {**_REVOKED, "extra": 1},
        {**_REVOKED, "reason_code": "NOPE"},
        {**_REVOKED, "allow_reupload": "yes"},
        {**_REVOKED, "allow_reupload": 1},
        {**_REVOKED, "reupload_path": "//evil.example/x"},
        {**_REVOKED, "reupload_path": "https://evil.example"},
        {**_REVOKED, "reupload_path": "@evil.example"},
        {**_REVOKED, "reupload_path": "/onboarding/photos\r\nBcc: x"},
        {**_REVOKED, "reupload_path": "/a b"},
        {**_REVOKED, "reupload_path": "/" + "a" * 200},
        {k: v for k, v in _REVOKED.items() if k != "reason_code"},
        {k: v for k, v in _REVOKED.items() if k != "reason"},
        {k: v for k, v in _REVOKED.items() if k != "full_name"},
    ],
)
def test_a_bad_revoked_payload_is_refused_without_echoing_values(
    payload: dict[str, object],
) -> None:
    if "full_name" in payload:
        payload = {**payload, "full_name": "Secret Name"}
    with pytest.raises(EmailRenderError) as caught:
        render(EmailTemplate.VERIFICATION_REVOKED, payload)
    assert "Secret" not in str(caught.value) and "evil" not in str(caught.value)


@pytest.mark.parametrize(
    "payload",
    [
        {"full_name": "Secret Name"},
        {"verified_until": "2027-06-30"},
        {**_APPROVED, "verified_until": "30/06/2027"},
        {**_APPROVED, "first_name": "Secret"},
    ],
)
def test_a_bad_approved_payload_is_refused_without_echoing_values(
    payload: dict[str, object],
) -> None:
    with pytest.raises(EmailRenderError) as caught:
        render(EmailTemplate.VERIFICATION_APPROVED, payload)
    assert "Secret" not in str(caught.value)
