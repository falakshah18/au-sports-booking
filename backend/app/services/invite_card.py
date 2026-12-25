"""The 1200 x 630 link-preview picture of an Invite friends link (``og:image``, ADR-018).

AU Native (handoff SPEC §4.13, ``docs/02-design/au-native/screens/share-*.png``): on the left
"Sports Booking" over an ink rule ("AHMEDABAD UNIVERSITY" on the right of it), the SportMark
beside "YOU'RE INVITED TO PLAY", the sport in Playfair as large as fits (two lines when one would
be too small), Day / Time / Court columns under an ink rule, and where it is next to the app's
address; on the right the University's own photo of the place with a white caption tab. A sport
without a photo gets a stone panel with its mark. ``render_generic`` is the same frame for a link
that names no real slot.

Pure: no database, no clock, no request. Everything printed comes in through ``InviteCard``; the
caller decides what may be shown (never who booked, never whether the slot is taken).

The fonts are the OFL-licensed Playfair Display and Source Sans 3 variable fonts (the same
families the SPA self-hosts, ADR-010), with their licences beside them in
``app/assets/invite/fonts``; the photos are JPEG copies in ``app/assets/invite/photos`` (link
previews need JPEG or PNG; the SPA serves its own as WebP).

FreeType faces are not thread-safe, so one picture is drawn at a time (``_DRAW_LOCK``); the bytes
of recent ones are kept (``KeptPictures``), and the route answers those without waiting its turn.
"""

import io
import re
import threading
from collections import OrderedDict
from collections.abc import Callable, Hashable
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Final, Literal

from PIL import Image, ImageDraw, ImageFont

ASSETS: Final = Path(__file__).resolve().parent.parent / "assets" / "invite"
FONTS: Final = ASSETS / "fonts"
PHOTOS: Final = ASSETS / "photos"

WIDTH: Final = 1200
HEIGHT: Final = 630
MAX_BYTES: Final = 300 * 1024
"""WhatsApp and others drop a preview picture over about 300 KB (SPEC §4.13)."""

RED: Final = (0x80, 0x12, 0x14)
INK: Final = (0x1E, 0x22, 0x22)
SLATE: Final = (0x5F, 0x65, 0x66)
STONE: Final = (0xF2, 0xEF, 0xEC)
GOLD: Final = (0xAE, 0x95, 0x62)
WHITE: Final = (0xFF, 0xFF, 0xFF)

# Layout (px at 1200 x 630), from the prototype's `share` function.
PHOTO_X: Final = 730  # the right column is 470 px wide
PAD_X: Final = 60
LEFT_W: Final = PHOTO_X - 2 * PAD_X  # 610
HEADER_BASELINE: Final = 90
RULE_Y: Final = 120
COLUMNS_RULE_Y: Final = 431
NAME_BOTTOM: Final = COLUMNS_RULE_Y - 30  # the sport's line box ends 30 px above the rule
LABEL_BASELINE: Final = 465
VALUE_BASELINE: Final = 515
FOOT_BASELINE: Final = 573
MARK_SIZE: Final = 84
MARK_GAP: Final = 18  # between the mark row and the sport's line box
CAPTION_SIZE: Final = 20
CAPTION_TAB_H: Final = 40

DISPLAY: Final = "PlayfairDisplay-wght.ttf"
SANS: Final = "SourceSans3-wght.ttf"

Unit = Literal["Court", "Table", "Net", "Ground"]


@dataclass(frozen=True, slots=True)
class SportMeta:
    """The SPA's ``sportMeta`` (frontend/src/components/brand/sportMeta.ts), mirrored."""

    initials: str
    where: str
    photo: str | None


# Keyed like the SPA: lower case, spaces collapsed. Keep in step with sportMeta.ts.
_SPORTS: Final[dict[str, SportMeta]] = {
    "badminton": SportMeta("Bd", "University Centre, Level 1", "badminton.jpg"),
    "squash": SportMeta("Sq", "University Centre", "squash.jpg"),
    "table tennis": SportMeta("Tt", "University Centre", "table-tennis.jpg"),
    "futsal": SportMeta("Fs", "University Centre rooftop", "futsal.jpg"),
    "football": SportMeta("Fb", "Sports Complex", "football.jpg"),
    "basketball": SportMeta("Bb", "Sports Complex", "basketball.jpg"),
    "lawn tennis": SportMeta("Lt", "Sports Complex", "lawn-tennis.jpg"),
    "tennis / pickleball": SportMeta("Tp", "Sports Complex", "lawn-tennis.jpg"),
    "tennis": SportMeta("Tn", "Sports Complex", "lawn-tennis.jpg"),
    "pickleball": SportMeta("Pb", "Sports Complex", "pickleball.jpg"),
    "cricket nets": SportMeta("Cr", "Sports Complex", "cricket.jpg"),
    "cricket": SportMeta("Cr", "Sports Complex", "cricket.jpg"),
    "volleyball": SportMeta("Vb", "Sports Complex", "volleyball.jpg"),
}
CAMPUS_PHOTO: Final = "university-centre-aerial.jpg"
CAMPUS_CAPTION: Final = "The University Centre, Ahmedabad University"


def _initials_for(sport: str) -> str:
    """``initialsFor`` of sportMeta.ts: first letters of two words, or the first two letters."""
    words = [w for w in re.split(r"[\s/&,-]+", sport.strip()) if w]
    if not words:
        return ""
    pair = words[0][0] + words[1][0] if len(words) > 1 else words[0][:2]
    return pair[:1].upper() + pair[1:].lower()


def sport_meta(sport: str) -> SportMeta:
    """What the card knows about a sport; a sport the office adds later gets a mark, no photo."""
    key = re.sub(r"\s+", " ", sport.strip().lower())
    known = _SPORTS.get(key) or _SPORTS.get(key.split("/")[0].strip())
    return known or SportMeta(_initials_for(sport), "", None)


def invite_unit(court: str, sport: str) -> Unit:
    """The COURT column's label, like ``inviteUnit`` in inviteCard.ts."""
    found = re.search(r"\b(court|table|net|ground)s?\b", court, re.IGNORECASE)
    if found:
        word = found.group(1).lower()
        return {"court": "Court", "table": "Table", "net": "Net", "ground": "Ground"}[word]  # type: ignore[return-value]
    s = sport.lower()
    if "cricket" in s:
        return "Net"
    if "table tennis" in s:
        return "Table"
    if "football" in s or "hockey" in s:
        return "Ground"
    return "Court"


@dataclass(frozen=True, slots=True)
class InviteCard:
    """What one invite picture says. Every field is plain text, printed as is."""

    sport: str
    court: str
    day: str  # "Sat 19 Dec"
    time: str  # "7 - 8 PM"
    address: str  # the app's host, "sportsbooking-ahduni.web.app"


# --- Fonts and text ------------------------------------------------------------------------------


@cache
def _font(name: str, size: int, weight: int) -> ImageFont.FreeTypeFont:
    font = ImageFont.truetype(str(FONTS / name), size)
    font.set_variation_by_axes([weight])
    return font


_CONTROL: Final = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")


def clean(text: str, limit: int = 120) -> str:
    """One line of printable text: control and direction characters dropped, spaces collapsed."""
    return re.sub(r"\s+", " ", _CONTROL.sub("", text)).strip()[:limit]


def _tracked_width(font: ImageFont.FreeTypeFont, text: str, tracking: float) -> float:
    return font.getlength(text) + tracking * max(len(text) - 1, 0)


def _draw_tracked(
    draw: ImageDraw.ImageDraw,
    xy: tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int],
    tracking: float,
    *,
    right: bool = False,
) -> None:
    """Letter-spaced text on a baseline (Pillow has no letter-spacing of its own)."""
    x, y = xy
    if right:
        x -= _tracked_width(font, text, tracking)
    for i, char in enumerate(text):
        # Each letter at the width of the text before it (keeps the font's own kerning).
        at = x + font.getlength(text[:i]) + tracking * i
        draw.text((at, y), char, font=font, fill=fill, anchor="ls")


def _ellipsize(font: ImageFont.FreeTypeFont, text: str, max_width: float, tracking: float) -> str:
    if _tracked_width(font, text, tracking) <= max_width:
        return text
    cut = text
    while len(cut) > 1 and _tracked_width(font, cut.rstrip() + "…", tracking) > max_width:
        cut = cut[:-1]
    return cut.rstrip() + "…"


def _fit(
    text: str, name: str, weight: int, sizes: range, max_width: float, tracking_em: float = 0.0
) -> tuple[ImageFont.FreeTypeFont, str]:
    """The largest size in ``sizes`` at which ``text`` fits, else the smallest, ellipsised."""
    font = _font(name, sizes[0], weight)
    for size in sizes:
        font = _font(name, size, weight)
        if _tracked_width(font, text, size * tracking_em) <= max_width:
            return font, text
    return font, _ellipsize(font, text, max_width, font.size * tracking_em)


# --- Pieces --------------------------------------------------------------------------------------

# The plaque's two paths in SportMark.tsx's 100 x 100 viewBox.
_OUTER: Final = [
    (17, 1.5), (83, 1.5), (98.5, 17), (98.5, 83), (83, 98.5), (17, 98.5), (1.5, 83), (1.5, 17)
]  # fmt: skip
_INNER: Final = [
    (19.5, 8), (80.5, 8), (92, 19.5), (92, 80.5), (80.5, 92), (19.5, 92), (8, 80.5), (8, 19.5)
]  # fmt: skip


def _sport_mark(initials: str, size: int, mode: Literal["on", "line"]) -> Image.Image:
    """The SportMark (components/brand/SportMark.tsx) drawn 4x and scaled down (smooth edges)."""
    scale = 4 * size / 100
    big = Image.new("RGBA", (size * 4, size * 4), (0, 0, 0, 0))
    draw = ImageDraw.Draw(big)
    on = mode == "on"

    def pts(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
        return [(px * scale, py * scale) for px, py in points]

    draw.polygon(
        pts(_OUTER),
        fill=(*(RED if on else WHITE), 255),
        outline=(*RED, 255),
        width=round(2.6 * scale),
    )
    inner = (*GOLD, 255) if on else (*RED, 140)
    draw.polygon(pts(_INNER), outline=inner, width=max(round(1.2 * scale), 1))
    if initials:
        font = _font(DISPLAY, round(42 * scale), 700)
        # SVG dominant-baseline="middle" at y=53: the x-height's middle sits on 53.
        x_height = font.getbbox("x", anchor="ls")[1] * -1
        baseline = 53 * scale + x_height / 2
        width = _tracked_width(font, initials, -1 * scale)
        _draw_tracked(
            draw,
            (50 * scale - width / 2, baseline),
            initials,
            font,
            WHITE if on else RED,
            -1 * scale,
        )
    return big.resize((size, size), Image.Resampling.LANCZOS)


@cache
def _photo(name: str) -> Image.Image:
    with Image.open(PHOTOS / name) as img:
        return img.convert("RGB")


def _cover(img: Image.Image, width: int, height: int) -> Image.Image:
    """CSS ``object-fit: cover``: fill the box, cropping the overflow from the middle."""
    scale = max(width / img.width, height / img.height)
    w, h = img.width * scale, img.height * scale
    box = ((w - width) / 2 / scale, (h - height) / 2 / scale)
    return img.resize(
        (width, height),
        Image.Resampling.LANCZOS,
        box=(box[0], box[1], box[0] + width / scale, box[1] + height / scale),
    )


def _right_column(card: Image.Image, photo: str | None, caption: str, initials: str) -> None:
    draw = ImageDraw.Draw(card)
    width = WIDTH - PHOTO_X
    if photo is None:
        draw.rectangle((PHOTO_X, 0, WIDTH, HEIGHT), fill=STONE)
        mark = _sport_mark(initials, 200, "line")
        card.paste(mark, (PHOTO_X + (width - 200) // 2, (HEIGHT - 200) // 2), mark)
        return
    card.paste(_cover(_photo(photo), width, HEIGHT), (PHOTO_X, 0))
    font, text = _fit(caption, SANS, 400, range(CAPTION_SIZE, 15, -1), width - 40)
    tab_w = round(font.getlength(text)) + 20
    draw.rectangle((PHOTO_X, HEIGHT - CAPTION_TAB_H, PHOTO_X + tab_w, HEIGHT), fill=WHITE)
    draw.text((PHOTO_X, HEIGHT - 12), text, font=font, fill=SLATE, anchor="ls")


def _header(draw: ImageDraw.ImageDraw) -> None:
    wordmark = _font(DISPLAY, 34, 700)
    draw.text((PAD_X, HEADER_BASELINE), "Sports Booking", font=wordmark, fill=RED, anchor="ls")
    sc = _font(SANS, 22, 600)
    tracking = 22 * 0.11
    _draw_tracked(
        draw, (PAD_X + LEFT_W, 83), "AHMEDABAD UNIVERSITY", sc, SLATE, tracking, right=True
    )
    draw.rectangle((PAD_X, RULE_Y, PAD_X + LEFT_W - 1, RULE_Y), fill=INK)


def _footer(draw: ImageDraw.ImageDraw, where: str, address: str) -> None:
    address_font, address = _fit(address, SANS, 600, range(22, 15, -1), LEFT_W * 0.6)
    address_w = address_font.getlength(address)
    draw.text((PAD_X + LEFT_W, FOOT_BASELINE), address, font=address_font, fill=RED, anchor="rs")
    if where:
        font, where = _fit(where, SANS, 400, range(22, 15, -1), LEFT_W - address_w - 24)
        draw.text((PAD_X, FOOT_BASELINE), where, font=font, fill=SLATE, anchor="ls")


def _name_lines(sport: str) -> tuple[ImageFont.FreeTypeFont, list[str]]:
    """The sport in Playfair 700: one line from 118 px (100 px past 10 letters) down to 72 px,
    then two balanced lines down to 50 px, then one ellipsised line."""
    tracking = -0.015
    start = 118 if len(sport) <= 10 else 100
    for size in range(start, 71, -2):
        font = _font(DISPLAY, size, 700)
        if _tracked_width(font, sport, size * tracking) <= LEFT_W:
            return font, [sport]
    words = sport.split(" ")
    if len(words) > 1:
        splits = [(" ".join(words[:i]), " ".join(words[i:])) for i in range(1, len(words))]
        for size in range(80, 49, -2):
            font = _font(DISPLAY, size, 700)

            def widest(pair: tuple[str, str], f: ImageFont.FreeTypeFont = font) -> float:
                return max(_tracked_width(f, part, f.size * tracking) for part in pair)

            best = min(splits, key=widest)
            if widest(best) <= LEFT_W:
                return font, list(best)
    font, text = _fit(sport, DISPLAY, 700, range(72, 49, -2), LEFT_W, tracking)
    return font, [text]


def _invited_block(
    card: Image.Image, draw: ImageDraw.ImageDraw, sport: str, initials: str, eyebrow: str
) -> None:
    """The mark and eyebrow row, then the sport, standing on the columns rule (bottom-up, like
    the prototype's ``margin-top: auto``)."""
    font, lines = _name_lines(sport)
    size = round(font.size)
    line_h = size  # line-height: 1
    top = NAME_BOTTOM - line_h * len(lines)
    for i, line in enumerate(lines):
        # A 1.0 line box puts Playfair's baseline 0.085 em above the box's bottom.
        baseline = top + line_h * (i + 1) - round(0.085 * size)
        _draw_tracked(draw, (PAD_X - round(size * 0.01), baseline), line, font, INK, size * -0.015)
    mark_top = top - MARK_GAP - MARK_SIZE
    if initials:
        mark = _sport_mark(initials, MARK_SIZE, "on")
        card.paste(mark, (PAD_X, mark_top), mark)
        eyebrow_x = PAD_X + MARK_SIZE + 22
    else:
        eyebrow_x = PAD_X
    eyebrow_font = _font(SANS, 22, 600)
    cap_h = -eyebrow_font.getbbox("H", anchor="ls")[1]
    _draw_tracked(
        draw,
        (eyebrow_x, mark_top + MARK_SIZE / 2 + cap_h / 2),
        eyebrow,
        eyebrow_font,
        RED,
        22 * 0.16,
    )


def _columns(draw: ImageDraw.ImageDraw, columns: list[tuple[str, str]]) -> None:
    draw.rectangle((PAD_X, COLUMNS_RULE_Y, PAD_X + LEFT_W - 1, COLUMNS_RULE_Y), fill=INK)
    col_w = LEFT_W / 3
    label_font = _font(SANS, 17, 600)
    for i, (label, value) in enumerate(columns):
        x = PAD_X + col_w * i
        _draw_tracked(draw, (x, LABEL_BASELINE), label, label_font, SLATE, 17 * 0.11)
        font, text = _fit(value, DISPLAY, 600, range(36, 19, -1), col_w - 14)
        draw.text((x, VALUE_BASELINE), text, font=font, fill=INK, anchor="ls")


def _encode(card: Image.Image) -> bytes:
    """JPEG at 4:4:4 (crisp red text), as good as fits under ``MAX_BYTES``.

    A PNG of the photo half alone is about 500 KB; this is about a fifth of that.
    """
    for quality in (90, 85, 80, 70, 60):
        out = io.BytesIO()
        card.save(out, "JPEG", quality=quality, subsampling=0, optimize=True, progressive=True)
        if out.tell() <= MAX_BYTES:
            return out.getvalue()
    return out.getvalue()


_DRAW_LOCK: Final = threading.Lock()


def _draw_invite(card_text: InviteCard) -> Image.Image:
    sport = clean(card_text.sport, 60) or "Sport"
    court = clean(card_text.court, 60)
    meta = sport_meta(sport)
    card = Image.new("RGB", (WIDTH, HEIGHT), WHITE)
    draw = ImageDraw.Draw(card)
    _right_column(
        card, meta.photo, f"{sport}, {meta.where}" if meta.where else sport, meta.initials
    )
    _header(draw)
    _invited_block(card, draw, sport, meta.initials, "YOU'RE INVITED TO PLAY")
    _columns(
        draw,
        [
            ("DAY", clean(card_text.day, 40)),
            ("TIME", clean(card_text.time, 40)),
            (invite_unit(court, sport).upper(), court),
        ],
    )
    _footer(draw, meta.where, clean(card_text.address, 80))
    return card


def _draw_generic(address: str) -> Image.Image:
    card = Image.new("RGB", (WIDTH, HEIGHT), WHITE)
    draw = ImageDraw.Draw(card)
    _right_column(card, CAMPUS_PHOTO, CAMPUS_CAPTION, "")
    _header(draw)
    _invited_block(card, draw, "Book a court", "", "COURTS, TABLES AND NETS")
    draw.rectangle((PAD_X, COLUMNS_RULE_Y, PAD_X + LEFT_W - 1, COLUMNS_RULE_Y), fill=INK)
    body = _font(SANS, 24, 400)
    lines = (
        "Badminton, squash, futsal, cricket and more on campus.",
        "Sign in with your Ahmedabad University account to book.",
    )
    for i, line in enumerate(lines):
        text = _ellipsize(body, line, LEFT_W, 0)
        draw.text((PAD_X, LABEL_BASELINE + 8 + i * 34), text, font=body, fill=SLATE, anchor="ls")
    _footer(draw, "", clean(address, 80))
    return card


class KeptPictures[K: Hashable]:
    """Draws a picture as JPEG bytes (at most ``MAX_BYTES``) and keeps the recent ones.

    ``functools.lru_cache`` cannot say whether it holds an answer. ``peek`` can, so a kept picture
    never waits behind one that is being drawn.
    """

    def __init__(self, draw: Callable[[K], Image.Image], maxsize: int) -> None:
        self.maxsize = maxsize
        self._draw = draw
        self._kept: OrderedDict[K, bytes] = OrderedDict()
        self._lock = threading.Lock()  # held only to read or change ``_kept``, never to draw

    def peek(self, key: K) -> bytes | None:
        """The kept picture, or None. Never draws and never blocks for long."""
        with self._lock:
            picture = self._kept.get(key)
            if picture is not None:
                self._kept.move_to_end(key)
            return picture

    def __call__(self, key: K) -> bytes:
        picture = self.peek(key)
        if picture is not None:
            return picture
        with _DRAW_LOCK:
            picture = self.peek(key)  # drawn while this thread waited
            if picture is None:
                picture = _encode(self._draw(key))
                with self._lock:
                    self._kept[key] = picture
                    if len(self._kept) > self.maxsize:
                        self._kept.popitem(last=False)
        return picture

    def cache_clear(self) -> None:
        with self._lock:
            self._kept.clear()


# The picture for one slot, and the one for a link that names no real slot (or the app itself).
render_invite_jpeg: Final = KeptPictures(_draw_invite, maxsize=64)
render_generic_jpeg: Final = KeptPictures(_draw_generic, maxsize=4)
