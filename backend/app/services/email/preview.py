"""Render a sample email for review: ``python -m app.services.email.preview`` (#76, decision F7).

The sports office reviews the wording in UAT with this command (``docker compose exec api ...``)::

    python -m app.services.email.preview --template VERIFICATION_REVOKED --kind id_rejected \\
        --out preview.html

``--format text`` writes the subject and the plain-text part instead of the HTML page. The HTML
page inlines any ``cid:`` image as a ``data:`` URI (a browser cannot resolve ``cid:``); the emails
carry no logo, only the text wordmark. The samples are fixed, made-up values: no database, no
personal data, and nothing is sent. Links use ``APP_BASE_URL`` and the footer follows
``SMTP_REPLY_TO``, as in a real email. The golden files in ``tests/email/snapshots`` are these
samples.
"""

import argparse
import base64
import sys
from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from app.models.enums import EmailTemplate
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.render import RenderedEmail, render
from app.services.notifications import REUPLOAD_PATH, CancellationCause

__all__ = ["BASE", "main", "sample_payload"]

BASE = "https://sports.ahduni.edu.in"
"""The ``APP_BASE_URL`` the golden files use."""


def sample_payload(
    template: EmailTemplate,
    *,
    kind: str = "id_rejected",
    allow_reupload: bool | None = None,
    cause: CancellationCause = CancellationCause.BLOCK,
    days_left: int = 7,
    bookings: int = 1,
) -> dict[str, Any]:
    """A fixed, made-up payload of ``template`` in the shape its producer stores.

    ``days_left`` is for ``VERIFICATION_EXPIRING``; ``cause`` and ``bookings`` (how many are
    listed) are for ``BOOKING_CANCELLED_BY_ADMIN`` (#77).
    """
    if template is EmailTemplate.VERIFICATION_APPROVED:
        return {"full_name": "Aarav Patel", "verified_until": date(2027, 6, 30)}
    if template is EmailTemplate.VERIFICATION_REVOKED:
        payload: dict[str, Any] = {
            "full_name": "Aarav Patel",
            "reason": (
                "Your photo is blurry or too dark. Please retake it in good light."
                if kind == "id_rejected"
                else "Your card shows you left the university in May."
            ),
            "reason_code": "PHOTO_UNCLEAR" if kind == "id_rejected" else "OTHER",
            "reupload_path": REUPLOAD_PATH,
            "kind": kind,
        }
        if allow_reupload is not None:
            payload["allow_reupload"] = allow_reupload
        return payload
    if template is EmailTemplate.VERIFICATION_EXPIRING:
        return {
            "full_name": "Aarav Patel",
            "verified_until": date(2027, 6, 30),
            "days_left": days_left,
            "renewal_months": 6,
        }
    items = [
        {
            "booking_id": f"00000000-0000-4000-8000-{n + 1:012d}",
            "sport_name": "Badminton",
            "venue_name": "Court 4",
            # 9:00 AM IST, one day apart
            "start_time": datetime(2026, 12, 12, 3, 30, tzinfo=UTC) + timedelta(days=n),
            "end_time": datetime(2026, 12, 12, 4, 30, tzinfo=UTC) + timedelta(days=n),
        }
        for n in range(bookings)
    ]
    reasons = {
        CancellationCause.STAFF_CANCEL: "The court floor is being repaired.",
        CancellationCause.BLOCK: "Inter-university tournament practice",
        CancellationCause.VERIFICATION_SHORTENED: "VERIFICATION_EXPIRED",
        CancellationCause.COURT_CLOSED: "The sports office has closed Court 4 for bookings.",
        CancellationCause.SPORT_CLOSED: "The sports office has closed Badminton for bookings.",
        CancellationCause.ID_PHOTOS_DELETED: "Your ID photos were deleted at your request.",
        CancellationCause.ACCESS_REVOKED: "Your access was stopped by the sports office.",
        CancellationCause.STAFF_REMOVED: "Your staff access was removed by the sports office.",
    }
    payload = {
        "student_name": "Aarav Patel",
        "cause": cause,
        "reason": reasons[cause],
        "bookings": items,
    }
    if cause is CancellationCause.VERIFICATION_SHORTENED:
        payload["verified_until"] = date(2026, 12, 20)
    return payload


def _as_page(mail: RenderedEmail) -> str:
    html = mail.html or ""
    for image in mail.inline_images:
        data = base64.b64encode(image.data).decode("ascii")
        html = html.replace(f"cid:{image.content_id}", f"data:{image.content_type};base64,{data}")
    return html


MAX_SAMPLE_BOOKINGS = 100


def _int_in(low: int, high: int | None = None) -> Callable[[str], int]:
    """An argparse ``type``: an int in ``[low, high]``, else a usage error (exit 2)."""

    def parse(value: str) -> int:
        try:
            number = int(value)
        except ValueError:
            raise argparse.ArgumentTypeError(f"{value!r} is not a whole number") from None
        if number < low or (high is not None and number > high):
            bounds = f"at least {low}" if high is None else f"from {low} to {high}"
            raise argparse.ArgumentTypeError(f"must be {bounds}")
        return number

    return parse


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.services.email.preview",
        description="Render a sample email so the wording can be reviewed. Nothing is sent.",
    )
    parser.add_argument("--template", required=True, choices=[t.value for t in EmailTemplate])
    parser.add_argument(
        "--kind",
        choices=["id_rejected", "access_revoked"],
        default="id_rejected",
        help="VERIFICATION_REVOKED only: ID photos rejected, or access stopped.",
    )
    parser.add_argument(
        "--allow-reupload",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="VERIFICATION_REVOKED only: may the student send new photos? (default: yes for "
        "id_rejected, no for access_revoked)",
    )
    parser.add_argument(
        "--cause",
        choices=[c.value for c in CancellationCause],
        default=CancellationCause.BLOCK.value,
        help="BOOKING_CANCELLED_BY_ADMIN only: why the office cancelled (default: BLOCK).",
    )
    parser.add_argument(
        "--bookings",
        type=_int_in(1, MAX_SAMPLE_BOOKINGS),
        default=1,
        help="BOOKING_CANCELLED_BY_ADMIN only: how many bookings are listed (1 to 100, default: "
        "1; try 25 to see the '...and 5 more' line).",
    )
    parser.add_argument(
        "--days-left",
        type=_int_in(0),
        default=7,
        help="VERIFICATION_EXPIRING only: days until access ends (default: 7).",
    )
    parser.add_argument("--format", choices=["html", "text"], default="html")
    parser.add_argument("--out", type=Path, help="File to write (default: standard output).")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Write the sample; argparse exits with 2 on bad arguments."""
    args = _parser().parse_args(argv)
    template = EmailTemplate(args.template)
    sample = sample_payload(
        template,
        kind=args.kind,
        allow_reupload=args.allow_reupload,
        cause=CancellationCause(args.cause),
        days_left=args.days_left,
        bookings=args.bookings,
    )
    mail = render(template, sample)
    text = f"Subject: {mail.subject}\n\n{mail.text}"
    output = text if args.format == "text" else _as_page(mail)
    if args.out is None:
        sys.stdout.write(output)
    else:
        args.out.write_text(output, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
