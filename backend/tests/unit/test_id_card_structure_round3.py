"""Round 3 of the ID photo review (26 Dec 2026): four more gaps in the structure walk.

1. JPG (``FF C8``) and JPGn (``FF F0`` to ``FF FD``) have no length for Pillow, but the walk
   skipped them by a length: a 5 MB JPEG hiding 1.3 million APP15 segments inside JPGn bodies
   was "followed whole", and Pillow then walked every hidden segment in Python (9 to 13 s with
   the decode slot held) before libjpeg refused the marker. The walk now refuses every marker
   that Pillow or libjpeg would not read the way it does.
2. Refusing any repeated component id (b-2) also refused CMYK and YCCK JPEGs whose K component
   reuses an id, which libjpeg-turbo decodes like the file with distinct ids. The walk now
   follows libjpeg: components by position, a scan's ids matched to them as libjpeg matches
   them (exactly so since round 4, ``test_id_card_round4.py``). What made
   b-2 dangerous, a frame that a first scan does not cover in full, gets the 16 MP cap, and a
   component no scan covers at all makes the file unreadable.
3. Arithmetic-coded JPEGs have no least amount of data per block, and libjpeg decodes every
   block in full: a 2,772-byte file at the scan-work limit held the slot for 14 to 25 s and was
   accepted. No camera or phone writes them (nor lossless or hierarchical JPEGs, which libjpeg
   refuses or decodes without a bound we know), so only baseline, extended sequential and
   progressive Huffman frames are read.
4. Pillow inflates every iCCP chunk of a PNG (up to 1 MB each, no total cap): 4,971 of them
   took about 40 s and were accepted. The PNG specification allows one; a second is refused.

Every refusal test here failed before the fix: Pillow opened the file, or it was accepted.
"""

import io
import time
import zlib

import pytest
from PIL import Image, ImageCms

from app.core.errors import ApiError, ErrorCode
from app.services import id_card_images
from app.services.id_card_images import MAX_FILE_BYTES, MAX_PNG_CHUNKS, process_id_card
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


def decoded(data: bytes) -> Image.Image:
    """``data`` decoded by Pillow and libjpeg directly, without any of our checks."""
    image = Image.open(io.BytesIO(data))
    image.load()
    return image


# --- 1. Markers that Pillow and libjpeg do not read the way the walk did ------------------------


@pytest.mark.parametrize("marker", [0xC8, 0xF0, 0xFD], ids=["JPG", "JPG0", "JPG13"])
def test_a_flood_hidden_inside_markers_pillow_reads_without_a_length_is_refused_before_pillow(
    marker: int, opened: list[str]
) -> None:
    hidden = b"\xff\xef\x00\x02" * 16_000  # empty APP15 segments only Pillow would see
    segment = bytes([0xFF, marker]) + (len(hidden) + 2).to_bytes(2, "big") + hidden
    source = photo()
    data = source[:2] + segment * ((MAX_FILE_BYTES - len(source)) // len(segment)) + source[2:]
    assert len(data) > 5_000_000
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []
    assert time.monotonic() - started < 1  # was 9 to 13 s, with the decode slot held


@pytest.mark.parametrize(
    "segment",
    [
        pytest.param(b"\xff\xc8\x00\x02", id="JPG"),
        pytest.param(b"\xff\xf0\x00\x02", id="JPG0"),
        pytest.param(b"\xff\xf7\x00\x02", id="JPG7"),
        pytest.param(b"\xff\xde\x00\x02", id="DHP"),
        pytest.param(b"\xff\xdf\x00\x02", id="EXP"),
        pytest.param(b"\xff\x02\x00\x02", id="RES-02"),
        pytest.param(b"\xff\xbf\x00\x02", id="RES-BF"),
        pytest.param(b"\xff\x01", id="TEM"),
    ],
)
def test_a_marker_pillow_or_libjpeg_cannot_read_is_refused_by_the_walk_and_nothing_is_lost(
    segment: bytes, opened: list[str]
) -> None:
    source = photo()
    scan = source.index(b"\xff\xda")
    data = source[:scan] + segment + source[scan:]
    with pytest.raises(OSError):  # Pillow and libjpeg already refused it, after Pillow's walk
        decoded(data)
    opened.clear()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []


# --- 2. A component id used twice ------------------------------------------------------------


def test_a_cmyk_jpeg_whose_k_component_reuses_an_id_is_accepted_like_the_spec_file() -> None:
    spec = photo((1200, 900), "CMYK", quality=90)
    adobe = imaging.jpeg_with_repeated_k_id(spec)
    assert adobe != spec
    assert decoded(adobe).tobytes() == decoded(spec).tobytes()  # libjpeg-turbo reads them alike
    result = process_id_card(adobe, "front")
    assert (result.width, result.height) == (1200, 900)


def test_a_progressive_one_is_accepted_as_before_round_2() -> None:
    """libjpeg matches a scan of the repeated id alone to the first component of that id, so its
    K refinement scans land on C (as libjpeg decodes it anywhere); it is a multi-scan JPEG, under
    the 16 MP cap and the scan-work limit like any progressive one."""
    adobe = imaging.jpeg_with_repeated_k_id(photo((1200, 900), "CMYK", progressive=True))
    layout = id_card_images._jpeg_layout(adobe)
    assert layout.sound and not layout.camera
    assert process_id_card(adobe, "front").width == 1200


def test_a_one_scan_cmyk_jpeg_whose_k_reuses_an_id_keeps_the_camera_cap() -> None:
    adobe = imaging.jpeg_with_repeated_k_id(imaging.jpeg_declaring(10_000, 5_000, "CMYK"))
    layout = id_card_images._jpeg_layout(adobe)
    assert layout.well_formed and layout.camera


@pytest.mark.parametrize(
    ("size", "ids"),
    [
        pytest.param((6399, 6399), (1, 1, 1, 1), id="b-2-41-mp-one-id-four-times"),
        pytest.param((800, 600), (1, 2, 1), id="one-id-repeated"),
        pytest.param((800, 600), (1, 2, 3), id="distinct-ids"),
    ],
)
def test_a_frame_with_a_component_no_scan_covers_is_refused_before_pillow(
    size: tuple[int, int], ids: tuple[int, ...], opened: list[str]
) -> None:
    """The frame's one scan names component 1 only: libjpeg would decode the others as nothing
    (the photo comes out in false colours), in its costly multi-scan mode."""
    data = imaging.jpeg_with_component_ids(size, ids)
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []


def test_a_frame_its_first_scan_does_not_cover_gets_the_16_mp_cap(opened: list[str]) -> None:
    """One scan per component: libjpeg keeps a full-size coefficient buffer for it."""
    data = imaging.jpeg_scanned_component_by_component((4001, 4001), (1, 2, 3))
    layout = id_card_images._jpeg_layout(data)
    assert layout.sound and not layout.camera
    assert refused(data).message == f"The front photo {TOO_MANY}"
    assert opened == ["JPEG"]


def test_a_small_jpeg_scanned_one_component_at_a_time_is_accepted() -> None:
    data = imaging.jpeg_scanned_component_by_component((800, 600), (1, 2, 3))
    result = process_id_card(data, "front")
    assert (result.width, result.height) == (800, 600)


def test_a_frame_and_scans_of_255_components_are_refused_at_once(opened: list[str]) -> None:
    """Pillow reads frames of 1, 3 or 4 components and libjpeg scans of at most 4, so the walk
    stops anything bigger itself (it used to reach Pillow), and matching a scan's ids to the
    frame's by position stays a few steps."""
    grey = photo(mode="L")
    sof = imaging.jpeg_segment(grey, 0xC0)
    ids = bytes(range(1, 256))
    frame = b"\xff\xc0" + (8 + 3 * 255).to_bytes(2, "big") + sof[4:9] + b"\xff"
    frame += b"".join(bytes([cid, 0x11, 0]) for cid in ids)
    scan = b"\xff\xda" + (6 + 2 * 255).to_bytes(2, "big") + b"\xff"
    scan += b"".join(bytes([cid, 0]) for cid in ids) + b"\x00\x3f\x00" + b"\x00" * 64
    sos = grey.index(b"\xff\xda")
    data = grey[:sos].replace(sof, frame) + scan * 3 + b"\xff\xd9"
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []
    assert time.monotonic() - started < 1


# --- 3. Frames no camera writes --------------------------------------------------------------


def test_a_real_arithmetic_coded_jpeg_is_refused_before_pillow(opened: list[str]) -> None:
    assert decoded(imaging.ARITHMETIC_JPEG).size == (480, 400)  # a real one: libjpeg reads it
    opened.clear()
    assert refused(imaging.ARITHMETIC_JPEG).message == f"The front photo {UNREADABLE}"
    assert opened == []


@pytest.mark.parametrize(
    "marker",
    [0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF],
    ids=lambda marker: f"SOF{marker - 0xC0}",
)
def test_a_lossless_hierarchical_or_arithmetic_frame_is_refused_before_pillow(
    marker: int, opened: list[str]
) -> None:
    data = imaging.jpeg_with_frame_marker(photo(), marker)
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []


@pytest.mark.parametrize("marker", [0xC0, 0xC1], ids=["SOF0", "SOF1"])
def test_baseline_and_extended_sequential_frames_are_still_accepted(marker: int) -> None:
    result = process_id_card(imaging.jpeg_with_frame_marker(photo(), marker), "front")
    assert (result.width, result.height) == (800, 600)


# --- 4. PNG chunks that Pillow inflates ------------------------------------------------------


def _png() -> bytes:
    return imaging.encode((800, 600), "PNG")


def test_the_reported_png_of_icc_profiles_is_refused_before_pillow_opens_it(
    opened: list[str],
) -> None:
    profile = imaging.icc_chunk(b"\0" * (1024 * 1024 - 4096))  # 1 KB that inflates to 1 MB
    base = _png()
    count = min((MAX_FILE_BYTES - len(base)) // len(profile), MAX_PNG_CHUNKS - 10)
    data = imaging.png_with_chunks_after_header(base, profile * count)
    assert count > 4_000
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []
    assert time.monotonic() - started < 1  # was about 40 s, and accepted


def _srgb() -> bytes:
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    assert isinstance(profile, bytes)
    return profile


def test_one_icc_profile_is_accepted() -> None:
    profile = _srgb()
    data = imaging.png_with_chunks_after_header(_png(), imaging.icc_chunk(profile))
    assert decoded(data).info["icc_profile"] == profile
    assert process_id_card(data, "front").width == 800


def test_a_second_icc_profile_is_refused_before_pillow(opened: list[str]) -> None:
    two = imaging.icc_chunk(_srgb()) + imaging.icc_chunk(_srgb(), b"again")
    data = imaging.png_with_chunks_after_header(_png(), two)
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert opened == []


def test_compressed_text_is_bounded_by_pillow_itself() -> None:
    """zTXt and iTXt share Pillow's own 64 MB cap on text (``MAX_TEXT_MEMORY``), which refuses
    the file once it is passed: no second walk is needed for them."""
    text = imaging.png_chunk(b"zTXt", b"Comment\0\0" + zlib.compress(b" " * 1_000_000, 9))
    data = imaging.png_with_chunks_after_header(_png(), text * 70)
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert process_id_card(imaging.png_with_chunks_after_header(_png(), text * 3), "front")
