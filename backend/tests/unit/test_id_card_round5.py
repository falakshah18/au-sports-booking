"""Round 5 of the ID photo review (26 Dec 2026): a colour profile never refuses a photo or costs
memory.

1. Pillow inflates a PNG's colour profile (``iCCP``) up to 1 MiB (``MAX_TEXT_CHUNK``) and refuses
   the whole PNG past that, or for a compression method other than 0, inside ``Image.open``:
   a scanner's 1.1 MB lookup-table profile refused the photo, which the docs say never happens.
   Such a chunk is now taken out before Pillow reads the PNG, so the profile is ignored.
2. littlecms allocates and zero-fills the lookup table a tag's header declares before it reads
   the data: a 376-byte profile declaring a 97 x 97 x 97 x 97 table raised the decode's peak
   memory by 513 MiB (the budget is 400), and the photo was accepted. A profile whose tables
   declare more than they hold is now ignored.
"""

import io
import struct
import zlib
from pathlib import Path

import pytest
from PIL import Image

from app.services import id_card_images
from app.services.id_card_images import process_id_card
from tests import imaging
from tests.unit.test_id_card_image_memory import _peak_above_idle, needs_proc

COLOUR = (200, 100, 50)


def _png(chunk: bytes | None = None) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (800, 600), COLOUR).save(out, "PNG")
    data = out.getvalue()
    return imaging.png_with_chunks_after_header(data, chunk) if chunk else data


def _jpeg(profile: bytes | None, mode: str = "RGB", size: tuple[int, int] = (800, 600)) -> bytes:
    out = io.BytesIO()
    image = Image.new("RGB", size, COLOUR).convert(mode)
    image.save(out, "JPEG", quality=90, icc_profile=profile)
    return out.getvalue()


def _grey(webp: bytes) -> bool:
    """The lookup-table profiles here map every colour to grey: whether one was applied."""
    pixel = Image.open(io.BytesIO(webp)).convert("RGB").getpixel((400, 300))
    assert isinstance(pixel, tuple)
    return max(pixel[:3]) - min(pixel[:3]) <= 3


# --- 1. A PNG profile Pillow would refuse the PNG for --------------------------------------------

BIG = imaging.lookup_table_profile(57)  # 1.1 MB: over Pillow's 1 MiB, under MAX_ICC_PROFILE_BYTES


@pytest.mark.parametrize(
    "chunk",
    [
        imaging.icc_chunk(BIG),
        imaging.png_chunk(b"iCCP", b"icc\0\x01" + zlib.compress(BIG[:2000])),  # method 1
        imaging.png_chunk(b"iCCP", b""),  # no name, no method: Pillow's index fails
        imaging.png_chunk(b"iCCP", b"icc\0"),  # no method byte
    ],
    ids=["inflates-past-1-mib", "unknown-compression", "empty", "no-method"],
)
def test_a_png_profile_pillow_would_refuse_the_photo_for_is_ignored(chunk: bytes) -> None:
    assert len(BIG) <= id_card_images.MAX_ICC_PROFILE_BYTES
    result = process_id_card(_png(chunk), "front")  # was 400 "could not be read"
    assert result.webp == process_id_card(_png(), "front").webp


def test_a_png_profile_past_1_mib_after_the_pixels_is_ignored_too() -> None:
    data = _png()
    end = data.index(b"IEND") - 4
    late = data[:end] + imaging.icc_chunk(BIG) + data[end:]
    assert process_id_card(late, "front").webp == process_id_card(_png(), "front").webp


def test_a_png_profile_pillow_reads_is_still_used() -> None:
    profile = imaging.lookup_table_profile(50)  # 750 KB
    assert _grey(process_id_card(_png(imaging.icc_chunk(profile)), "front").webp)


def test_an_unreadable_png_profile_chunk_is_taken_out_and_the_rest_kept() -> None:
    data = _png(imaging.icc_chunk(BIG))
    cleaned = id_card_images._png_without_unusable_profile(data)
    assert b"iCCP" not in cleaned
    assert [kind for kind, _ in imaging.png_chunks(cleaned)] == [
        kind for kind, _ in imaging.png_chunks(_png())
    ]
    usable = _png(imaging.icc_chunk(imaging.lookup_table_profile(9)))
    assert id_card_images._png_without_unusable_profile(usable) is usable


# --- 2. A lookup table that declares more than it holds -------------------------------------------


def _mft(kind: bytes, inputs: int, outputs: int, grid: int, entries: int, held: int) -> bytes:
    """A ``mft1`` or ``mft2`` table header for ``grid`` points a side, then ``held`` bytes."""
    table = kind + b"\0\0\0\0" + bytes([inputs, outputs, grid, 0])
    table += b"".join(imaging._s15(v) for v in (1, 0, 0, 0, 1, 0, 0, 0, 1))
    if kind == b"mft2":
        table += struct.pack(">HH", entries, entries)
    return table + b"\x80" * held


def _with(tag: bytes, data: bytes, space: bytes = b"RGB ", device: bytes = b"scnr") -> bytes:
    return imaging.icc_profile(
        [(tag, data), (b"wtpt", imaging._xyz(0.9642, 1.0, 0.8249))],
        device_class=device,
        space=space,
        pcs=b"Lab ",
        version=0x02100000,
    )


def _lut_ab(kind: bytes, inputs: int, outputs: int, points: int, held: int) -> bytes:
    """A ``mAB `` or ``mBA `` table holding only a lookup table of ``points`` a side, cut short
    to ``held`` bytes of data."""
    table = kind + b"\0\0\0\0" + bytes([inputs, outputs, 0, 0])
    table += struct.pack(">IIIII", 0, 0, 0, 32, 0)  # only a lookup table, at 32
    table += bytes([points] * inputs + [0] * (16 - inputs)) + bytes([2, 0, 0, 0])
    return table + b"\x80" * held


def _curve(count: int, held: int) -> bytes:
    return b"curv\0\0\0\0" + struct.pack(">I", count) + b"\x00\x01" * held


def _named(count: int, held: int) -> bytes:
    header = b"ncl2\0\0\0\0" + struct.pack(">III", 0, count, 3) + b"\0" * 64
    return header + (b"c".ljust(32, b"\0") + b"\0" * 12) * held


DECLARING_MORE = {
    "mAB CMYK 97 points": imaging.lut_a_to_b_profile(2, declared=97),
    "mAB RGB 255 points": imaging.lut_a_to_b_profile(2, b"RGB ", declared=255),
    "mBA as B2A0": _with(b"B2A0", _lut_ab(b"mBA ", 3, 4, 255, 64), b"CMYK", b"prtr"),
    "mAB 15 inputs": _with(b"A2B0", _lut_ab(b"mAB ", 15, 3, 3, 64)),
    "mft2 3 to 15, 255": _with(b"A2B0", _mft(b"mft2", 3, 15, 255, 2, 64)),
    "mft2 65535 entries": _with(b"A2B0", _mft(b"mft2", 3, 3, 2, 65535, 64)),
    "mft1 4 to 15, 64": _with(b"A2B0", _mft(b"mft1", 4, 15, 64, 0, 64), b"CMYK", b"prtr"),
    "curv 65530 of 2": _with(b"rTRC", _curve(65530, 2)),
    "ncl2 10 million": _with(b"ncl2", _named(10_000_000, 2), device=b"nmcl"),
}


@pytest.mark.parametrize("profile", DECLARING_MORE.values(), ids=DECLARING_MORE.keys())
def test_a_table_that_declares_more_than_the_profile_holds_is_not_used(profile: bytes) -> None:
    assert len(profile) < 2000
    assert not id_card_images._icc_profile_is_cheap(profile)


HONEST = {
    "mft2 RGB 33": imaging.lookup_table_profile(33),
    "mft2 CMYK 17": imaging.lookup_table_profile(17, b"CMYK"),
    "mft2 CMYK 23 (1.7 MB)": imaging.lookup_table_profile(23, b"CMYK"),
    "mAB CMYK 17": imaging.lut_a_to_b_profile(17),
    "mAB CMYK 25 8-bit": imaging.lut_a_to_b_profile(25, precision=1),
    "mAB RGB 33": imaging.lut_a_to_b_profile(33, b"RGB "),
    "Display P3": imaging.display_p3_profile(),
}


@pytest.mark.parametrize("profile", HONEST.values(), ids=HONEST.keys())
def test_real_lookup_table_and_matrix_profiles_are_still_used(profile: bytes) -> None:
    assert id_card_images._icc_profile_is_cheap(profile)
    mode = "CMYK" if profile[16:20] == b"CMYK" else "RGB"
    webp = process_id_card(_jpeg(profile, mode), "front").webp
    assert webp != process_id_card(_jpeg(None, mode), "front").webp  # the colours were converted
    if profile[20:24] == b"Lab ":
        assert _grey(webp)


@pytest.mark.parametrize("name", ["mAB CMYK 97 points", "mft2 3 to 15, 255"])
def test_a_photo_with_such_a_profile_is_read_as_srgb(name: str) -> None:
    profile = DECLARING_MORE[name]
    mode = "CMYK" if profile[16:20] == b"CMYK" else "RGB"
    expected = process_id_card(_jpeg(None, mode), "front").webp
    assert process_id_card(_jpeg(profile, mode), "front").webp == expected


@pytest.mark.slow
@needs_proc
def test_the_reported_cmyk_photo_costs_no_more_than_without_its_profile(tmp_path: Path) -> None:
    attack = _jpeg(DECLARING_MORE["mAB CMYK 97 points"], "CMYK", (1200, 900))
    delta, outcomes = _peak_above_idle(tmp_path, 1, attack)
    assert outcomes == ["ok"]
    assert delta < 100  # was 513 MiB above idle; the photo alone about 35
