"""Rendering of the ID approved / ID rejected / access revoked emails (#76)."""

import pytest

from app.core.config import get_config
from app.models.enums import EmailTemplate, RejectionCode
from app.services.email.render import EmailRenderError, RenderedEmail, render

_REVOKED = {
    "full_name": "Asha Rao",
    "reason": "The photo is too dark to read.",
    "reason_code": "PHOTO_UNCLEAR",
    "reupload_path": "/onboarding/photos",
}


def _revoked(**extra: object) -> RenderedEmail:
    return render(EmailTemplate.VERIFICATION_REVOKED, {**_REVOKED, **extra})


def _approved() -> RenderedEmail:
    return render(
        EmailTemplate.VERIFICATION_APPROVED,
        {"full_name": "Asha Rao", "verified_until": "2027-06-30"},
    )


def test_approved() -> None:
    mail = _approved()
    base = get_config().APP_BASE_URL.rstrip("/")
    assert mail.subject == "You can now book AU sports courts"
    assert mail.text.startswith("Hi Asha,")
    assert "Your access lasts until 30 June 2027." in mail.text
    assert f"Book a court: {base}/book" in mail.text
    assert mail.html is not None and f'href="{base}/book"' in mail.html


def test_approved_greets_there_without_name() -> None:
    mail = render(
        EmailTemplate.VERIFICATION_APPROVED, {"full_name": "", "verified_until": "2027-06-30"}
    )
    assert mail.text.startswith("Hi there,")


@pytest.mark.parametrize("code", list(RejectionCode))
def test_rejected_every_reason_code(code: RejectionCode) -> None:
    mail = _revoked(reason_code=code.value, reason=f"Sentence for {code.value}.")
    base = get_config().APP_BASE_URL.rstrip("/")
    assert mail.subject == "Please send your AU ID photos again"
    assert f'"Sentence for {code.value}."' in mail.text
    assert "Fit all 4 corners" in mail.text
    assert f"Send new photos: {base}/onboarding/photos" in mail.text
    assert mail.html is not None and f"Sentence for {code.value}." in mail.html
    assert code.value not in mail.subject  # the code is never mapped to other text


def test_revoked_wording_differs_from_rejected() -> None:
    mail = _revoked(kind="access_revoked", reupload_path="/profile")
    assert mail.subject == "Your AU sports booking access has been stopped"
    assert "stopped your access" in mail.text
    assert "Reason from the sports office" in mail.text
    assert "Fit all 4 corners" not in mail.text
    assert "Open AU Sports Booking: " in mail.text and mail.text.rstrip().endswith("/profile")
    assert "couldn't accept" not in mail.text


def test_reason_escaped_in_html_and_unchanged_in_text() -> None:
    mail = _revoked(reason="<script>alert(1)</script>")
    assert '"<script>alert(1)</script>"' in mail.text
    assert mail.html is not None
    assert "<script>" not in mail.html
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in mail.html


@pytest.mark.parametrize("kind", ["id_rejected", "access_revoked"])
def test_subjects_are_short_and_private(kind: str) -> None:
    for mail in (_revoked(kind=kind, reason="Secret reason"), _approved()):
        assert len(mail.subject) <= 70
        assert "Asha" not in mail.subject and "Secret" not in mail.subject
        assert mail.html is not None


def test_no_pii_beyond_first_name() -> None:
    for mail in (_revoked(), _approved()):
        assert "Rao" not in mail.text
        assert mail.html is not None and "Rao" not in mail.html
        assert "@" not in mail.text


@pytest.mark.parametrize(
    "payload",
    [
        {**_REVOKED, "reason": ""},
        {**_REVOKED, "reason": "x" * 501},
        {**_REVOKED, "kind": "other"},
        {**_REVOKED, "extra": 1},
        {k: v for k, v in _REVOKED.items() if k != "reason_code"},
    ],
)
def test_revoked_bad_payload_does_not_echo_values(payload: dict[str, object]) -> None:
    payload = {**payload, "full_name": "Secret Name"}
    with pytest.raises(EmailRenderError) as caught:
        render(EmailTemplate.VERIFICATION_REVOKED, payload)
    assert "Secret" not in str(caught.value)


def test_approved_bad_payload_does_not_echo_values() -> None:
    with pytest.raises(EmailRenderError) as caught:
        render(EmailTemplate.VERIFICATION_APPROVED, {"full_name": "Secret Name"})
    assert "Secret" not in str(caught.value)
