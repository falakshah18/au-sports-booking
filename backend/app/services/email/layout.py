"""The shared email layout (#76): every email is built here, so all of them look and close alike.

Plain text is the source of truth. ``compose`` writes the same paragraphs into both parts, so the
wording of the text and HTML parts cannot drift apart. The HTML part is a 600 px single column
built from presentation tables with inline styles (what email clients render reliably): an AU red
band with the white AU logo as an inline (``cid:``) PNG and "Sports Booking", the paragraphs in
16 px ``#1E2222`` on white with the system font stack, one primary button (white on AU red,
10.4:1) and the footer. There are no external images, tracking pixels or link tracking; every
link is ``APP_BASE_URL`` plus a path. Every value is HTML-escaped.

Accessibility (#92): no text is smaller than 16 px (the header label and the footer too), the
button label says where it goes, and ``lang="en" dir="ltr"`` is on ``<html>`` and again on the
outer table, because Gmail and other webmail drop ``<html>`` and ``<head>``.

Footer (decision F6, 13 Dec 2026): until the sports office gives an inbox it reads,
``SMTP_REPLY_TO`` stays unset and emails say "Please don't reply"; once it is set, they invite
replies. The team's temporary Gmail is never the reply-to address.
"""

from functools import cache
from html import escape
from pathlib import Path

from app.core.config import get_config
from app.services.email.render import InlineImage, RenderedEmail

__all__ = ["LOGO_CONTENT_ID", "compose", "footer_lines", "link", "logo_image"]

LOGO_CONTENT_ID = "au-sports-booking-logo"
# A 2x export (250 px wide) of docs/02-design/assets/brand/au-logo-horizontal-white.svg on AU
# red, shown 125 px wide (the brand minimum). Gmail does not display SVG.
_LOGO_PATH = Path(__file__).parent / "assets" / "au-logo-horizontal-white@2x.png"
_LOGO_WIDTH = 125

AU_RED = "#801214"
OFF_WHITE = "#F2EFEC"
INK = "#1E2222"
MUTED = "#434747"
_FONT = "font-family:Arial,Helvetica,sans-serif"

SENT_BY = (
    "Sent by the AU Sports Office through AU Sports Booking. "
    "You get this email because you use the app."
)
NO_REPLY = "Please don't reply to this email. Visit the sports office if you need help."
REPLY = "Reply to this email or visit the sports office if you need help."


@cache
def logo_image() -> InlineImage:
    """The header logo, attached to every email and referenced as ``cid:`` from the HTML."""
    return InlineImage(
        content_id=LOGO_CONTENT_ID, content_type="image/png", data=_LOGO_PATH.read_bytes()
    )


def link(path: str) -> str:
    """``APP_BASE_URL`` + ``path`` (``path`` starts with ``/``)."""
    return get_config().APP_BASE_URL.rstrip("/") + path


def footer_lines() -> list[str]:
    """Who sent the email and whether a reply reaches anyone (F6)."""
    return [SENT_BY, REPLY if get_config().SMTP_REPLY_TO else NO_REPLY]


def _paragraph(text: str, style: str) -> str:
    return f'<p style="{style}">{escape(text).replace(chr(10), "<br>")}</p>'


def _html(subject: str, paragraphs: list[str], label: str, url: str, footer: list[str]) -> str:
    body = "".join(_paragraph(p, "margin:0 0 16px") for p in paragraphs)
    foot = "".join(_paragraph(line, "margin:0 0 4px") for line in footer)
    href = escape(url, quote=True)
    return (
        '<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        '<meta name="color-scheme" content="light">\n'
        f"<title>{escape(subject)}</title>\n</head>\n"
        f'<body style="margin:0;padding:0;background:{OFF_WHITE}">\n'
        '<table role="presentation" lang="en" dir="ltr" width="100%" cellpadding="0" '
        f'cellspacing="0" border="0" style="background:{OFF_WHITE}"><tr>'
        '<td align="center" style="padding:24px 12px">\n'
        '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" '
        'style="width:100%;max-width:600px;background:#FFFFFF;border-collapse:collapse">\n'
        f'<tr><td style="background:{AU_RED};padding:20px 24px">'
        f'<img src="cid:{LOGO_CONTENT_ID}" width="{_LOGO_WIDTH}" alt="Ahmedabad University" '
        f'style="display:block;width:{_LOGO_WIDTH}px;height:auto;border:0">'
        f'<div style="{_FONT};font-size:16px;line-height:24px;color:{OFF_WHITE};'
        'padding-top:8px">Sports Booking</div></td></tr>\n'
        f'<tr><td style="padding:24px;{_FONT};font-size:16px;line-height:24px;color:{INK};'
        f'overflow-wrap:anywhere;word-break:break-word">{body}'
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" '
        'style="margin:8px 0 0"><tr>'
        f'<td style="background:{AU_RED};border-radius:6px">'
        f'<a href="{href}" style="display:inline-block;padding:12px 20px;{_FONT};'
        'font-size:16px;font-weight:bold;line-height:20px;color:#FFFFFF;text-decoration:none">'
        f"{escape(label)}</a></td></tr></table></td></tr>\n"
        f'<tr><td style="padding:16px 24px 24px;border-top:1px solid #E3DED8;{_FONT};'
        f'font-size:16px;line-height:24px;color:{MUTED}">{foot}</td></tr>\n'
        "</table>\n</td></tr></table>\n</body>\n</html>\n"
    )


def compose(subject: str, paragraphs: list[str], button: tuple[str, str]) -> RenderedEmail:
    """Build both parts of an email from ``paragraphs`` and one ``(label, url)`` button.

    The text part writes the button out as ``label: url`` and ends with the footer after a
    ``-- `` signature line.
    """
    label, url = button
    footer = footer_lines()
    text = "\n\n".join(paragraphs) + f"\n\n{label}: {url}\n\n-- \n" + "\n".join(footer) + "\n"
    return RenderedEmail(
        subject=subject,
        text=text,
        html=_html(subject, paragraphs, label, url, footer),
        inline_images=(logo_image(),),
    )
