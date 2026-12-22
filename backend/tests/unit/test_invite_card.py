"""The Invite friends link-preview picture (``app.services.invite_card``, ADR-018).

Pure Pillow, no database: size and weight for every real sport, the photo and stone-panel
variants, long and hostile names, the SportMark and sportMeta mirrors of the SPA, the fonts
and their licences.
"""

import io
import re
from pathlib import Path
from typing import Final

import pytest
from PIL import Image, ImageFont

from app.seed.courts import AU_SPORTS
from app.services import invite_card
from app.services.invite_card import (
    FONTS,
    HEIGHT,
    LEFT_W,
    MAX_BYTES,
    PHOTO_X,
    PHOTOS,
    STONE,
    WIDTH,
    InviteCard,
    _name_lines,
    invite_unit,
    render_generic_jpeg,
    render_invite_jpeg,
    sport_meta,
)

REPO: Final = Path(__file__).resolve().parents[3]
SPORT_META_TS: Final = REPO / "frontend" / "src" / "components" / "brand" / "sportMeta.ts"
HOST: Final = "sportsbooking-ahduni.web.app"
# The widest times a slot can have (both halves of the day, minutes on both ends).
LONG_TIME: Final = "11:45 AM \u2013 12:45 PM"


def _open(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    img.load()
    return img


def _card(sport: str, court: str = "Court 1", time: str = "7 \u2013 8 PM") -> InviteCard:
    return InviteCard(sport=sport, court=court, day="Wed 30 Dec", time=time, address=HOST)


def _near(pixel: tuple[int, ...], colour: tuple[int, int, int], tolerance: int = 6) -> bool:
    return all(abs(a - b) <= tolerance for a, b in zip(pixel[:3], colour, strict=True))


@pytest.mark.parametrize("sport", AU_SPORTS, ids=lambda s: s.name)
def test_every_real_sport_is_1200_by_630_and_under_300_kb(sport: object) -> None:
    from app.seed.courts import AuSport

    assert isinstance(sport, AuSport)
    longest = max(sport.court_names, key=len)
    data = render_invite_jpeg(_card(sport.name, longest, LONG_TIME))
    img = _open(data)
    assert img.format == "JPEG"
    assert img.size == (WIDTH, HEIGHT) == (1200, 630)
    assert len(data) < MAX_BYTES
    # Each real sport has AU's photo on the right, not the stone panel.
    assert not _near(img.getpixel((PHOTO_X + 200, 200)), STONE, 2)  # type: ignore[arg-type]


def test_a_sport_without_a_photo_gets_the_stone_panel_and_its_mark() -> None:
    img = _open(render_invite_jpeg(_card("Kabaddi")))
    assert img.size == (1200, 630)
    assert _near(img.getpixel((PHOTO_X + 10, 10)), STONE)  # type: ignore[arg-type]
    assert _near(img.getpixel((WIDTH - 10, HEIGHT - 10)), STONE)  # type: ignore[arg-type]
    # The big line-mode mark sits in the middle of the panel (AU Red ink somewhere there).
    centre = img.crop((PHOTO_X + 135, 215, PHOTO_X + 335, 415)).convert("RGB")
    raw = centre.tobytes()
    pixels = [tuple(raw[i : i + 3]) for i in range(0, len(raw), 3)]
    assert any(r > 100 and g < 60 and b < 60 for r, g, b in pixels)


def test_the_left_column_is_white_with_ink_rules() -> None:
    img = _open(render_invite_jpeg(_card("Badminton", "Court 5")))
    assert _near(img.getpixel((5, 5)), (255, 255, 255))  # type: ignore[arg-type]
    assert _near(img.getpixel((300, 120)), (0x1E, 0x22, 0x22), 20)  # type: ignore[arg-type]
    assert _near(img.getpixel((300, 431)), (0x1E, 0x22, 0x22), 20)  # type: ignore[arg-type]


def test_the_generic_picture_is_the_same_frame() -> None:
    data = render_generic_jpeg(HOST)
    img = _open(data)
    assert img.size == (1200, 630)
    assert len(data) < MAX_BYTES


@pytest.mark.parametrize(
    "sport",
    [
        "Tennis / Pickleball",
        "Underwater Hockey Championship League",
        "A" * 50,
        "Supercalifragilisticexpialidocious",
        "W W W W W W W W W W W W W W W W W W W W W W W W",
    ],
)
def test_long_names_shrink_or_wrap_and_always_fit(sport: str) -> None:
    font, lines = _name_lines(sport)
    assert 1 <= len(lines) <= 2
    assert font.size >= 50
    for line in lines:
        width = font.getlength(line) - 0.015 * font.size * (len(line) - 1)
        assert width <= LEFT_W + 1
    data = render_invite_jpeg(_card(sport, "Court with a very long name indeed 12", LONG_TIME))
    assert _open(data).size == (1200, 630)
    assert len(data) < MAX_BYTES


def test_a_short_name_is_one_big_line() -> None:
    font, lines = _name_lines("Squash")
    assert lines == ["Squash"]
    assert font.size == 118


@pytest.mark.parametrize(
    ("sport", "court"),
    [
        ("<script>alert(1)</script>", "Court \"1\" & 'two'"),
        ("\u202eReversed\u202c Sport", "Court\x00 1\x07"),
        ("बैडमिंटन", "कोर्ट 1"),
        ("🏸 Badminton 🏸", "Court 🎾"),
        ("", ""),
        ("   ", "\n\t"),
        ("x" * 10_000, "y" * 10_000),
        ("../../etc/passwd", "%s %n {0} ${x}"),
    ],
)
def test_hostile_or_odd_names_never_crash(sport: str, court: str) -> None:
    data = render_invite_jpeg(_card(sport, court, "\u202e" + LONG_TIME * 5))
    img = _open(data)
    assert img.size == (1200, 630)
    assert len(data) < MAX_BYTES


def test_pictures_are_kept_in_memory() -> None:
    card = _card("Squash", "Court 2")
    assert render_invite_jpeg(card) is render_invite_jpeg(card)
    assert render_invite_jpeg.cache_info().maxsize == 64


@pytest.mark.parametrize(
    ("court", "sport", "unit"),
    [
        ("Court 2", "Badminton", "Court"),
        ("Table 1", "Table tennis", "Table"),
        ("Net 2", "Cricket nets", "Net"),
        ("Ground 1", "Football", "Ground"),
        ("Football Ground", "Football", "Ground"),
        ("Tennis Court 2", "Lawn tennis / Pickleball", "Court"),
        ("Nets", "Cricket", "Net"),
        ("Main", "Cricket nets", "Net"),
        ("Main", "Table tennis", "Table"),
        ("Main", "Football", "Ground"),
        ("Main", "Squash", "Court"),
        ("Network 1", "Volleyball", "Court"),
    ],
)
def test_invite_unit_matches_the_spa(court: str, sport: str, unit: str) -> None:
    # The same cases as inviteUnit in frontend/src/features/booking/inviteCard.test.ts.
    assert invite_unit(court, sport) == unit


def _spa_sport_meta() -> dict[str, tuple[str, str, str]]:
    """``META`` of sportMeta.ts: key → (initials, where, photo import name)."""
    source = SPORT_META_TS.read_text(encoding="utf-8")
    # The SPA's photos are WebP files in src/assets/invite/; the card's are JPEG copies here.
    imports = dict(re.findall(r"import (\w+) from '@/assets/invite/([\w-]+)\.webp';", source))
    entries = re.findall(
        r"\n  '?([a-z /]+?)'?: \{\s*initials: '(\w+)',\s*where: '([^']*)',\s*photo: (\w+),",
        source,
    )
    assert entries, "sportMeta.ts changed shape: update this mirror test"
    return {key: (ini, where, imports[photo] + ".jpg") for key, ini, where, photo in entries}


def test_sport_meta_mirrors_the_spa() -> None:
    spa = _spa_sport_meta()
    mine = {
        key: (meta.initials, meta.where, meta.photo) for key, meta in invite_card._SPORTS.items()
    }
    assert mine == spa


@pytest.mark.parametrize(
    ("name", "initials", "where"),
    [
        ("Table Tennis", "Tt", "University Centre"),
        ("  table   tennis ", "Tt", "University Centre"),
        ("Tennis / Pickleball", "Tp", "Sports Complex"),
        ("Cricket", "Cr", "Sports Complex"),
        ("Kabaddi", "Ka", ""),
        ("Ultimate Frisbee", "Uf", ""),
        ("Lawn tennis / something new", "Lt", "Sports Complex"),
        ("", "", ""),
    ],
)
def test_sport_meta_lookup(name: str, initials: str, where: str) -> None:
    meta = sport_meta(name)
    assert (meta.initials, meta.where) == (initials, where)
    if not where:
        assert meta.photo is None


def test_every_production_sport_has_a_photo_on_disk() -> None:
    for sport in AU_SPORTS:
        photo = sport_meta(sport.name).photo
        assert photo is not None, sport.name
        assert (PHOTOS / photo).is_file(), photo
    assert (PHOTOS / invite_card.CAMPUS_PHOTO).is_file()


@pytest.mark.parametrize("name", [invite_card.DISPLAY, invite_card.SANS])
def test_the_fonts_are_variable_and_their_ofl_licences_ship_with_them(name: str) -> None:
    font = ImageFont.truetype(str(FONTS / name), 20)
    axes = font.get_variation_axes()
    assert [axis["name"] for axis in axes] == [b"Weight"]
    low, high = axes[0]["minimum"], axes[0]["maximum"]
    assert low is not None and high is not None
    assert low <= 400 and high >= 700
    licences = {p.name for p in FONTS.glob("OFL-*.txt")}
    assert licences == {"OFL-PlayfairDisplay.txt", "OFL-SourceSans3.txt"}
    for licence in licences:
        assert "SIL Open Font License" in (FONTS / licence).read_text(encoding="utf-8")
