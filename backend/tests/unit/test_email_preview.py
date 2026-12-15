"""``python -m app.services.email.preview``: sample emails for the office's UAT review (#76, F7)."""

import base64
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.models.enums import EmailTemplate
from app.services.email import layout, preview
from tests.conftest import make_test_config


@pytest.fixture(autouse=True)
def _fixed_config(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """No environment: no DATABASE_URL, JWT_SECRET, .env file or production checks needed."""
    monkeypatch.setattr(layout, "get_config", lambda: make_test_config(APP_BASE_URL=preview.BASE))
    yield


def test_the_rejection_preview_is_written_with_the_logo_inlined(tmp_path: Path) -> None:
    out = tmp_path / "preview.html"

    code = preview.main(
        ["--template", "VERIFICATION_REVOKED", "--kind", "id_rejected", "--out", str(out)]
    )

    assert code == 0
    html = out.read_text(encoding="utf-8")
    assert html.startswith("<!DOCTYPE html>")
    assert "Please send your AU ID photos again" in html  # the subject is the page title
    assert "Fit all 4 corners" in html
    assert "cid:" not in html  # a browser cannot show cid: images
    logo = base64.b64encode(layout.logo_image().data).decode()
    assert f'src="data:image/png;base64,{logo}"' in html


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        (["--kind", "access_revoked"], "To get your access back, please visit the sports office."),
        (["--kind", "access_revoked", "--allow-reupload"], "open the app and send new ID photos"),
        (["--kind", "id_rejected", "--no-allow-reupload"], "Please visit the sports office"),
    ],
)
def test_the_revoked_variants(tmp_path: Path, args: list[str], expected: str) -> None:
    out = tmp_path / "p.txt"
    argv = ["--template", "VERIFICATION_REVOKED", *args, "--format", "text", "--out", str(out)]
    assert preview.main(argv) == 0
    text = out.read_text(encoding="utf-8")
    assert text.startswith("Subject: ")
    assert expected in text


@pytest.mark.parametrize("template", list(EmailTemplate))
def test_every_template_has_a_sample(template: EmailTemplate, tmp_path: Path) -> None:
    for fmt in ("html", "text"):
        out = tmp_path / f"{template.value}.{fmt}"
        assert preview.main(["--template", template.value, "--format", fmt, "--out", str(out)]) == 0
        assert out.read_text(encoding="utf-8").strip()


def test_without_out_the_preview_goes_to_stdout(capsys: pytest.CaptureFixture[str]) -> None:
    assert preview.main(["--template", "VERIFICATION_APPROVED", "--format", "text"]) == 0
    assert "You can now book AU sports courts" in capsys.readouterr().out


@pytest.mark.parametrize(
    "argv",
    [
        ["--template", "WELCOME"],
        ["--template", "VERIFICATION_REVOKED", "--kind", "other"],
        ["--template", "VERIFICATION_REVOKED", "--format", "pdf"],
        [],
        # #77 options: a usage error, not a traceback from the payload model (or a huge render)
        ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--bookings", "0"],
        ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--bookings", "-3"],
        ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--bookings", "100000000"],
        ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--bookings", "two"],
        ["--template", "VERIFICATION_EXPIRING", "--days-left", "-1"],
    ],
)
def test_bad_arguments_exit_with_2(argv: list[str]) -> None:
    with pytest.raises(SystemExit) as caught:
        preview.main(argv)
    assert caught.value.code == 2


def test_the_sample_payloads_are_valid_for_enqueue() -> None:
    """The samples follow the same typed payloads the producers must send."""
    from app.repositories.email_outbox import validate_typed_payload

    for template in EmailTemplate:
        validate_typed_payload(template, preview.sample_payload(template))


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        (["--template", "VERIFICATION_EXPIRING", "--days-left", "0"], "that's today"),
        (["--template", "VERIFICATION_EXPIRING", "--days-left", "1"], "that's tomorrow"),
        (
            ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--cause", "COURT_CLOSED"],
            "has closed Court 4 for bookings",
        ),
        (
            ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--bookings", "25"],
            "…and 5 more — see My bookings",
        ),
        (
            ["--template", "BOOKING_CANCELLED_BY_ADMIN", "--bookings", "100"],
            "…and 80 more — see My bookings",
        ),
        (["--template", "VERIFICATION_EXPIRING", "--days-left", "30"], "(in 30 days)"),
    ],
)
def test_the_77_variants(tmp_path: Path, args: list[str], expected: str) -> None:
    out = tmp_path / "p.txt"
    assert preview.main([*args, "--format", "text", "--out", str(out)]) == 0
    assert expected in out.read_text(encoding="utf-8")


def test_an_unknown_cause_exits_with_2() -> None:
    with pytest.raises(SystemExit) as caught:
        preview.main(["--template", "BOOKING_CANCELLED_BY_ADMIN", "--cause", "NOPE"])
    assert caught.value.code == 2
