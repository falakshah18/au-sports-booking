"""Render a sample email for review: ``python -m app.services.email.preview`` (#76, decision F7).

The sports office reviews the wording in UAT with this command (``docker compose exec api ...``)::

    python -m app.services.email.preview --template VERIFICATION_REVOKED --kind id_rejected \\
        --out preview.html

``--format text`` writes the subject and the plain-text part instead of the HTML page. The HTML
page shows the logo inline (a ``data:`` URI replaces the ``cid:`` reference, which only a mail
client can resolve). The samples are fixed, made-up values: no database, no personal data, and
nothing is sent. Links use ``APP_BASE_URL`` and the footer follows ``SMTP_REPLY_TO``, as in a
real email. The golden files in ``tests/email/snapshots`` are these samples.
"""

import argparse
import base64
import sys
from collections.abc import Sequence
from datetime import UTC, date, datetime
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
) -> dict[str, Any]:
    """A fixed, made-up payload of ``template`` in the shape its producer stores."""
    if template is EmailTemplate.VERIFICATION_APPROVED:
        return {"full_name": "Aarav Patel", "verified_until": date(2027, 6, 30)}
    if template is EmailTemplate.VERIFICATION_REVOKED:
        payload: dict[str, Any] = {
            "full_name": "Aarav Patel",
            "reason": (
                "Your photo is blurry or too dark. Please retake it in good light."
                if kind == "id_rejected"
                else "Your card shows you finished your programme in May."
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
            "days_left": 7,
            "renewal_months": 6,
        }
    return {
        "student_name": "Aarav Patel",
        "cause": CancellationCause.BLOCK,
        "reason": "Inter-university tournament practice",
        "bookings": [
            {
                "booking_id": "00000000-0000-4000-8000-000000000001",
                "sport_name": "Badminton",
                "venue_name": "Court 4",
                "start_time": datetime(2026, 12, 12, 3, 30, tzinfo=UTC),  # 9:00 AM IST
                "end_time": datetime(2026, 12, 12, 4, 30, tzinfo=UTC),
            }
        ],
    }


def _as_page(mail: RenderedEmail) -> str:
    html = mail.html or ""
    for image in mail.inline_images:
        data = base64.b64encode(image.data).decode("ascii")
        html = html.replace(f"cid:{image.content_id}", f"data:{image.content_type};base64,{data}")
    return html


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
    parser.add_argument("--format", choices=["html", "text"], default="html")
    parser.add_argument("--out", type=Path, help="File to write (default: standard output).")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Write the sample; argparse exits with 2 on bad arguments."""
    args = _parser().parse_args(argv)
    template = EmailTemplate(args.template)
    mail = render(
        template, sample_payload(template, kind=args.kind, allow_reupload=args.allow_reupload)
    )
    text = f"Subject: {mail.subject}\n\n{mail.text}"
    output = text if args.format == "text" else _as_page(mail)
    if args.out is None:
        sys.stdout.write(output)
    else:
        args.out.write_text(output, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
