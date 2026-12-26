"""Only a photo whose structure was walked whole and found sound reaches Pillow (25 Dec 2026).

The second review of the ID photo limits found three ways round them. The walk run before Pillow
refused a JPEG only for too many markers: one that stopped at a structural problem (a segment
length under 2, a second frame header) still went to Pillow, which read 1.3 million empty
segments in Python, 6 s with the one decode slot held, before refusing it (b-1). Duplicate
component ids in a frame header made a 4-component frame with a 1-component scan look like a
camera's one-scan photo, so it got the 50 MP cap and cost 430 MiB (b-2). A PNG of 436,665 empty
chunks was walked twice in Python, 9 s, and accepted, and a HEIC's top-level boxes were walked
with no limit at all (b-5). Almost every refusal test failed before the fix (Pillow opened the
file, or the photo was accepted); the others pin what must keep working: a sound JPEG, restart
markers inside a scan, distinct component ids, real photos in thousands of small chunks.
"""

import io
import time
from collections.abc import Callable

import pytest
from PIL import Image

from app.core.errors import ApiError, ErrorCode
from app.services import id_card_images
from app.services.id_card_images import MAX_FILE_BYTES, process_id_card
from tests import imaging

UNREADABLE = "could not be read. Please send another photo."
TOO_MANY = "has too many pixels. Please use a smaller photo."


def refused(data: bytes, side: str = "front") -> ApiError:
    with pytest.raises(ApiError) as excinfo:
        process_id_card(data, side)  # type: ignore[arg-type]
    assert excinfo.value.status_code == 400
    assert excinfo.value.error_code == ErrorCode.INVALID_ID_CARD_FILE
    assert excinfo.value.details == {"side": side}
    return excinfo.value


@pytest.fixture
def opened(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The format of every file Pillow was asked to open (the WebP output check included)."""
    calls: list[str] = []
    original = Image.open

    def spy(fp: io.BytesIO, mode: str = "r", formats: list[str] | None = None) -> Image.Image:
        calls.append(formats[0] if formats else "?")
        return original(fp, mode, formats)  # type: ignore[arg-type]

    monkeypatch.setattr(Image, "open", spy)
    return calls


def photo(size: tuple[int, int] = (800, 600), mode: str = "RGB", **params: object) -> bytes:
    return imaging.encode(size, "JPEG", mode, **params)


def _after_soi(insert: bytes, source: bytes | None = None) -> bytes:
    source = source or photo()
    return source[:2] + insert + source[2:]


def _before_scan(insert: bytes, source: bytes | None = None) -> bytes:
    source = source or photo()
    sos = source.index(b"\xff\xda")
    return source[:sos] + insert + source[sos:]


# --- b-1: a JPEG the walk could not follow to its end -------------------------------------------


def test_the_reported_flood_of_zero_length_segments_is_refused_before_pillow_opens_it(
    opened: list[str],
) -> None:
    data = _after_soi(b"\xff\xef\x00\x00" * 1_300_000)  # APP15 with length 0, 5.2 MB
    assert 5_000_000 < len(data) <= MAX_FILE_BYTES
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []
    assert time.monotonic() - started < 1  # was 6.4 s, with the decode slot held


def _second_frame_header(flood: int) -> bytes:
    source = photo()
    return _before_scan(imaging.jpeg_segment(source, 0xC0) + b"\xff\xef\x00\x02" * flood, source)


def _scan_before_the_frame_header() -> bytes:
    source = photo()
    sof = imaging.jpeg_segment(source, 0xC0)
    without = source.replace(sof, b"")
    end = without.rindex(b"\xff\xd9")
    return without[:end] + sof + without[end:]


def _scan_of_a_component_the_frame_lacks() -> bytes:
    source = bytearray(photo())
    sos = bytes(source).index(b"\xff\xda")
    source[sos + 5] = 9  # the first component id in the scan header
    return bytes(source)


def _short_frame_header() -> bytes:
    source = photo()
    sof = imaging.jpeg_segment(source, 0xC0)
    # Claims three components but holds only one: the length says 8 + 3 bytes.
    return source.replace(sof, b"\xff\xc0\x00\x0b" + sof[4:13])


BROKEN_JPEGS: dict[str, Callable[[], bytes]] = {
    "segment-length-0": lambda: _after_soi(b"\xff\xef\x00\x00"),
    "segment-length-1": lambda: _after_soi(b"\xff\xef\x00\x01"),
    "segment-past-the-end": lambda: _after_soi(b"\xff\xe1\xff\xff"),
    "length-cut-off": lambda: photo()[:2] + b"\xff\xe1\x00",
    "second-frame-header": lambda: _second_frame_header(0),
    "second-frame-header-then-100k-empty-segments": lambda: _second_frame_header(100_000),
    "no-frame-header": lambda: photo().replace(imaging.jpeg_segment(photo(), 0xC0), b""),
    "frame-header-too-short": _short_frame_header,
    "scan-before-the-frame-header": _scan_before_the_frame_header,
    "scan-of-a-component-the-frame-lacks": _scan_of_a_component_the_frame_lacks,
    "no-scan": lambda: photo()[: photo().index(b"\xff\xda")] + b"\xff\xd9",
    "cut-in-half": lambda: photo()[: len(photo()) // 2],
    "no-end-marker": lambda: photo()[:-2],
    "end-marker-cut": lambda: photo()[:-1],
}


@pytest.mark.parametrize("name", list(BROKEN_JPEGS))
def test_a_jpeg_whose_structure_is_broken_is_refused_before_pillow_opens_it(
    name: str, opened: list[str]
) -> None:
    data = BROKEN_JPEGS[name]()
    assert refused(data).message == f"The front photo {UNREADABLE}", name
    assert opened == [], name


def test_a_second_frame_header_before_a_marker_flood_is_refused_at_once() -> None:
    data = _second_frame_header(1_200_000)  # 4.8 MB of empty APP15 after the second SOF
    assert len(data) <= MAX_FILE_BYTES
    started = time.monotonic()
    refused(data)
    assert time.monotonic() - started < 1  # Pillow used to read every one of them first


def _after_the_scan(unit: bytes) -> bytes:
    source = photo()
    return source[:-2] + unit * ((MAX_FILE_BYTES - len(source)) // len(unit)) + b"\xff\xd9"


@pytest.mark.parametrize(
    "unit",
    [b"\xff\xef\x00\x02", b"\xff\xfe\x00\x00", b"\xff\xc4\x00\x02"],
    ids=["empty-segments", "zero-length-comments", "empty-huffman-tables"],
)
def test_five_megabytes_of_markers_after_the_scan_are_refused_without_pillow(
    unit: bytes, opened: list[str]
) -> None:
    data = _after_the_scan(unit)
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert time.monotonic() - started < 1
    assert opened == []


def test_restart_markers_inside_a_scan_belong_to_it_and_cost_little() -> None:
    """``RSTn`` inside the entropy-coded data is the scan's own: libjpeg reads it in C."""
    data = _after_the_scan(b"\xff\xd0")
    started = time.monotonic()
    assert process_id_card(data, "front").width == 800
    assert time.monotonic() - started < 2


def test_a_sound_jpeg_still_reaches_pillow_and_is_accepted(opened: list[str]) -> None:
    assert process_id_card(photo(), "front").width == 800
    assert opened == ["JPEG", "WEBP"]  # the photo, then the output check


# --- b-2: one component named more than once ----------------------------------------------------


@pytest.mark.parametrize(
    ("size", "ids"),
    [
        pytest.param((6399, 6399), (1, 1, 1, 1), id="reported-41-mp-four-times"),
        pytest.param((6000, 5000), (1, 1, 1), id="30-mp-three-times"),
        pytest.param((800, 600), (1, 1, 1), id="small-three-times"),
        pytest.param((800, 600), (1, 2, 1), id="one-repeated"),
    ],
)
def test_a_frame_header_naming_one_component_twice_is_refused_before_pillow(
    size: tuple[int, int], ids: tuple[int, ...], opened: list[str]
) -> None:
    """Its one scan names component 1 once: the other components are in no scan (round 3 keeps
    a repeated id itself, as in Adobe CMYK files, test_id_card_structure_round3.py)."""
    data = imaging.jpeg_with_component_ids(size, ids)
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []


def test_the_same_frame_with_distinct_ids_still_gets_the_16_mp_cap(opened: list[str]) -> None:
    """Four components, one scan each (so every component is in a scan): libjpeg's multi-scan
    mode, which keeps a full-size coefficient buffer."""
    data = imaging.jpeg_scanned_component_by_component((4001, 4001), (1, 2, 3, 4))
    assert refused(data).message == f"The front photo {TOO_MANY}"
    assert opened == ["JPEG"]


def test_a_scan_naming_one_component_twice_is_refused_before_pillow(opened: list[str]) -> None:
    source = bytearray(photo())
    sos = bytes(source).index(b"\xff\xda")
    assert source[sos + 4] == 3  # a colour scan of components 1, 2 and 3
    source[sos + 7] = source[sos + 9] = source[sos + 5]  # now 1, 1 and 1
    assert refused(bytes(source)).message == f"The front photo {UNREADABLE}"
    assert opened == []


def test_a_one_scan_camera_photo_keeps_the_50_mp_cap() -> None:
    layout = id_card_images._jpeg_layout(imaging.jpeg_declaring(10_000, 5_000))
    assert layout.well_formed and layout.camera


# --- b-5: PNG chunks ----------------------------------------------------------------------------


@pytest.mark.parametrize("kind", [b"prVt", b"tEXt"])
def test_the_reported_png_of_empty_chunks_is_refused_before_pillow_opens_it(
    kind: bytes, opened: list[str]
) -> None:
    data = imaging.png_with_empty_chunks(imaging.encode((800, 600), "PNG"), kind, 436_665)
    assert 5_000_000 < len(data) <= MAX_FILE_BYTES
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []
    assert time.monotonic() - started < 1  # was 9 s, and the photo was accepted


def test_empty_chunks_after_the_pixels_are_counted_too(opened: list[str]) -> None:
    source = imaging.encode((800, 600), "PNG")
    data = imaging.png_with_empty_chunks(source, b"prVt", 436_665, before_pixels=False)
    started = time.monotonic()
    refused(data)
    assert opened == []
    assert time.monotonic() - started < 1  # Pillow reads these after the pixels, in Python


def test_exactly_the_png_chunk_limit_is_accepted_and_one_more_refused(opened: list[str]) -> None:
    source = imaging.encode((800, 600), "PNG")
    own = len(imaging.png_chunks(source))  # IHDR, IDAT and IEND
    at_limit = imaging.png_with_empty_chunks(source, b"prVt", id_card_images.MAX_PNG_CHUNKS - own)
    assert len(imaging.png_chunks(at_limit)) == id_card_images.MAX_PNG_CHUNKS
    assert process_id_card(at_limit, "front").width == 800

    opened.clear()
    over = imaging.png_with_empty_chunks(source, b"prVt", id_card_images.MAX_PNG_CHUNKS - own + 1)
    assert refused(over, "back").message == f"The back photo {UNREADABLE}"
    assert opened == []


@pytest.mark.parametrize("chunk_size", [1024, 2048, 8192])
def test_a_real_photo_in_thousands_of_small_pixel_chunks_is_accepted(chunk_size: int) -> None:
    """libpng writes 8 KiB IDAT chunks; even 1 KiB ones fill the 5 MB cap within the limit."""
    data = imaging.png_with_idat_chunks_of(imaging.noisy_png((1200, 1150)), chunk_size)
    chunks = len(imaging.png_chunks(data))
    assert len(data) <= MAX_FILE_BYTES
    assert chunks <= id_card_images.MAX_PNG_CHUNKS
    if chunk_size == 1024:
        assert chunks > 4000
    started = time.monotonic()
    result = process_id_card(data, "front")
    assert (result.width, result.height) == (1200, 1150)
    assert time.monotonic() - started < 5


PNG_BASE = imaging.encode((800, 600), "PNG")
BROKEN_PNGS: dict[str, Callable[[], bytes]] = {
    "cut-in-half": lambda: PNG_BASE[: len(PNG_BASE) // 2],
    "no-iend": lambda: PNG_BASE[:-12],
    "bad-crc": lambda: PNG_BASE[:-1] + bytes([PNG_BASE[-1] ^ 1]),
    "chunk-past-the-end": lambda: PNG_BASE[:33] + b"\x7f\xff\xff\xfftEXt" + PNG_BASE[41:],
    "chunk-claiming-4-gb": lambda: PNG_BASE[:33] + b"\xff\xff\xff\xfftEXt" + b"\x00" * 64,
}


@pytest.mark.parametrize("name", list(BROKEN_PNGS))
def test_a_png_whose_structure_is_broken_is_refused_before_pillow_opens_it(
    name: str, opened: list[str]
) -> None:
    assert refused(BROKEN_PNGS[name]()).message == f"The front photo {UNREADABLE}", name
    assert opened == [], name


# --- b-5: HEIC top-level boxes ------------------------------------------------------------------


def test_a_heic_padded_with_empty_boxes_is_refused_before_pillow_opens_it(
    opened: list[str],
) -> None:
    data = imaging.heic_with_boxes_before_meta(640_000)  # 5.1 MB of 8-byte free boxes
    assert len(data) <= MAX_FILE_BYTES
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []
    assert time.monotonic() - started < 1  # the walk alone took 1.7 s


def test_exactly_the_heic_box_limit_is_accepted_and_one_more_refused(opened: list[str]) -> None:
    own = 3  # ftyp, meta and mdat: the walk ends once it has seen meta and mdat
    at_limit = imaging.heic_with_boxes_before_meta(id_card_images.MAX_HEIF_BOXES - own)
    assert process_id_card(at_limit, "front").width == 800

    opened.clear()
    over = imaging.heic_with_boxes_before_meta(id_card_images.MAX_HEIF_BOXES - own + 1)
    assert refused(over).message == f"The front photo {UNREADABLE}"
    assert opened == []


def test_a_heic_cut_short_is_refused_before_pillow_opens_it(opened: list[str]) -> None:
    source = imaging.heic((800, 600))
    assert refused(source[: len(source) - 100]).message == f"The front photo {UNREADABLE}"
    assert opened == []


def test_boxes_after_the_picture_are_not_walked_and_cost_nothing() -> None:
    source = imaging.heic((800, 600))
    data = source + (b"\x00\x00\x00\x08free") * 600_000
    started = time.monotonic()
    assert process_id_card(data, "front").width == 800
    assert time.monotonic() - started < 2
