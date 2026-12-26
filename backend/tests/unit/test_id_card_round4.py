"""Round 4 of the ID photo review (26 Dec 2026).

1. The walk matched a scan's component ids to the frame's its own way, not libjpeg-turbo's
   (``get_sos``: the scan's ``i``-th id goes to the first frame component of that id at position
   ``i`` or later, and one component named twice in a scan is refused). Once a frame could repeat
   an id, the walk could count a small component while libjpeg decoded a big one (5.8 million
   blocks counted, 27.8 million decoded), or call a file a camera photo that libjpeg refuses. The
   brute-force test below decodes every small frame and scan with libjpeg and compares.
2. An embedded colour profile could hold the decode slot for minutes: littlecms samples a
   profile's whole pipeline to build a transform, and a v4 D2B0 multiProcessElements pipeline
   can have any number of stages (12,000: 45 s, and accepted). Such a profile, or one too big,
   is now ignored and the photo read as sRGB; sRGB and Display P3 profiles still work.
"""

import io
import itertools
import time
from collections.abc import Callable

import pytest
from PIL import Image, ImageCms

from app.core.errors import ApiError
from app.services import id_card_images
from app.services.id_card_images import MAX_ICC_PROFILE_BYTES, process_id_card
from tests import imaging

# --- 1. Matching a scan's ids to the frame's components -------------------------------------------

FRAMES = [
    *(ids for size in (1, 3) for ids in itertools.product((1, 2, 3), repeat=size)),
    *itertools.product((1, 2), repeat=4),
]
SCANS = [ids for size in range(1, 5) for ids in itertools.product((1, 2, 3), repeat=size)]


def _channels(data: bytes) -> tuple[int, ...] | None:
    """The one pixel libjpeg decodes from ``data`` (CMYK un-inverted), or ``None`` if it
    refuses the file."""
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except OSError:
        return None
    pixel = image.getpixel((0, 0))
    channels = (pixel,) if isinstance(pixel, int) else tuple(pixel)  # type: ignore[arg-type]
    return tuple(255 - v for v in channels) if image.mode == "CMYK" else channels


def _walk_prediction(
    frame: tuple[int, ...], scans: list[tuple[int, ...]], levels: list[list[int]]
) -> tuple[int, ...] | None:
    """The pixel the walk's matching says libjpeg decodes: each scan writes its levels into the
    positions ``_scan_positions`` gives (a later scan over an earlier one), ``None`` if refused."""
    components = [(cid, 1, 1) for cid in frame]
    channels = [128] * len(frame)
    for ids, scan_levels in zip(scans, levels, strict=True):
        positions = id_card_images._scan_positions(list(ids), components)
        if positions is None:
            return None
        for position, level in zip(positions, scan_levels, strict=True):
            channels[position] = 128 + level
    return tuple(channels)


def _disagreements(frame: tuple[int, ...], scans: list[tuple[int, ...]]) -> list[object]:
    """What the walk says about this file that libjpeg's decode contradicts: the pixel its
    matching predicts, and whether the whole walk calls the file well formed (libjpeg decodes it
    and every component is in a scan: the walk also refuses a component no scan covers, which
    libjpeg paints grey) and a one-scan camera photo (also each component exactly once)."""
    levels = [[1 + j + 4 * k for j in range(len(ids))] for k, ids in enumerate(scans)]
    data = imaging.dc_only_jpeg(frame, scans, levels)
    predicted, decoded = _walk_prediction(frame, scans, levels), _channels(data)
    layout = id_card_images._jpeg_layout(data)
    covered = decoded is not None and 128 not in decoded
    found: list[object] = []
    if predicted != decoded:
        found.append(("pixel", predicted, decoded))
    if layout.well_formed != covered:
        found.append(("well formed", layout.well_formed, decoded))
    if layout.camera != (covered and len(scans) == 1 and len(scans[0]) == len(frame)):
        found.append(("camera", layout.camera, decoded))
    return found


def test_one_scan_is_matched_to_the_frame_exactly_as_libjpeg_decodes_it() -> None:
    """Every frame of 1, 3 or 4 components with ids from a small set, against every scan of 1 to
    4 ids from it (5,520 files, 282 of them decoded): the walk refuses exactly what libjpeg
    refuses and maps every other scan id to the component libjpeg decodes it into."""
    differ = []
    decoded = 0
    for frame, scan in itertools.product(FRAMES, SCANS):
        differ += [(frame, scan, found) for found in _disagreements(frame, [scan])]
        decoded += _channels(imaging.dc_only_jpeg(frame, [scan], [[1] * len(scan)])) is not None
    assert differ == []
    assert len(FRAMES) * len(SCANS) == 5520 and decoded == 282


def test_each_scan_starts_matching_afresh_as_libjpeg_does() -> None:
    """Two scans that leave components out: libjpeg clears its matches at every scan."""
    frames = [ids for size in (3, 4) for ids in itertools.product((1, 2), repeat=size)]
    scans = [ids for size in (1, 2) for ids in itertools.product((1, 2), repeat=size)]
    differ = [
        (frame, pair, found)
        for frame in frames
        for pair in itertools.product(scans, repeat=2)
        for found in _disagreements(frame, list(pair))
    ]
    assert differ == []


def test_the_reported_scans_count_the_component_libjpeg_decodes() -> None:
    small_small_big = [(1, 1, 1), (2, 1, 1), (1, 3, 3)]
    assert id_card_images._scan_positions([2, 1], small_small_big) == [1, 2]  # was [1, 0]
    distinct = [(1, 1, 1), (2, 1, 1), (3, 1, 1)]
    assert id_card_images._scan_positions([1, 3, 2], distinct) is None  # was a camera photo
    assert id_card_images._scan_positions([2, 1, 1], small_small_big) is None


def test_a_file_libjpeg_refuses_for_its_scan_order_never_reaches_pillow() -> None:
    data = imaging.dc_only_jpeg((1, 2, 3), [(1, 3, 2)], [[1, 2, 3]])
    assert _channels(data) is None
    layout = id_card_images._jpeg_layout(data)
    assert not layout.well_formed and not layout.camera


@pytest.mark.parametrize("extra", [b"\x00", b"\x00\x00"], ids=["one-byte", "two-bytes"])
def test_a_scan_header_of_the_wrong_length_is_refused_as_libjpeg_refuses_it(extra: bytes) -> None:
    """libjpeg refuses a scan header whose length is not 6 + 2 per component; the walk read the
    ids it needed and called the file sound."""
    data = imaging.dc_only_jpeg((1, 2, 3), [(1, 2, 3)], [[1, 2, 3]])
    start = data.index(b"\xff\xda")
    length = int.from_bytes(data[start + 2 : start + 4], "big")
    longer = data[: start + 2] + (length + len(extra)).to_bytes(2, "big")
    longer += data[start + 4 : start + 2 + length] + extra + data[start + 2 + length :]
    assert _channels(data) is not None and _channels(longer) is None
    assert id_card_images._jpeg_layout(data).well_formed
    assert not id_card_images._jpeg_layout(longer).well_formed


# --- 2. Embedded colour profiles ----------------------------------------------------------------

COLOUR = (200, 100, 50)


def _png(profile: bytes | None = None, mode: str = "RGB") -> bytes:
    out = io.BytesIO()
    Image.new(mode, (800, 600), COLOUR).save(out, "PNG", icc_profile=profile)
    return out.getvalue()


def _jpeg(profile: bytes | None = None, mode: str = "RGB") -> bytes:
    out = io.BytesIO()
    colour = COLOUR if mode == "RGB" else (20, 60, 90, 10)
    Image.new(mode, (800, 600), colour).save(out, "JPEG", quality=95, icc_profile=profile)
    return out.getvalue()


def _pixel(webp: bytes) -> tuple[int, ...]:
    pixel = Image.open(io.BytesIO(webp)).convert("RGB").getpixel((400, 300))
    assert isinstance(pixel, tuple)
    return pixel


def _close(a: tuple[int, ...], b: tuple[int, ...], within: int = 3) -> bool:
    return all(abs(x - y) <= within for x, y in zip(a, b, strict=True))


@pytest.mark.parametrize("container", [_png, _jpeg], ids=["png-iccp", "jpeg-app2"])
def test_a_multi_process_profile_is_ignored_at_once(container: Callable[..., bytes]) -> None:
    plain = process_id_card(container(), "front")
    data = container(imaging.multi_process_profile(3000))
    started = time.monotonic()
    result = process_id_card(data, "front")
    assert time.monotonic() - started < 2  # was about 11 s (3.7 ms a stage), with the slot held
    assert result.webp == plain.webp  # read as sRGB


def test_a_profile_over_the_size_limit_is_ignored() -> None:
    profile = imaging.lookup_table_profile(71)  # its table turns every colour grey
    assert len(profile) > MAX_ICC_PROFILE_BYTES
    assert process_id_card(_jpeg(profile), "front").webp == process_id_card(_jpeg(), "front").webp


@pytest.mark.parametrize(
    ("grid", "space", "mode"),
    [(59, b"RGB ", "RGB"), (23, b"CMYK", "CMYK")],
    ids=["rgb-1.2-mb", "cmyk-1.7-mb"],
)
def test_a_big_ordinary_lookup_table_profile_is_still_used_and_cheap(
    grid: int, space: bytes, mode: str
) -> None:
    profile = imaging.lookup_table_profile(grid, space)
    assert 1_000_000 < len(profile) <= MAX_ICC_PROFILE_BYTES
    data = _jpeg(profile, mode)
    started = time.monotonic()
    result = process_id_card(data, "front")
    assert time.monotonic() - started < 2
    red, green, blue = _pixel(result.webp)
    assert abs(red - green) <= 3 and abs(green - blue) <= 3  # the table's grey: it was applied


def test_a_display_p3_profile_is_used() -> None:
    profile = imaging.display_p3_profile()
    expected = ImageCms.profileToProfile(
        Image.new("RGB", (1, 1), COLOUR),
        ImageCms.ImageCmsProfile(io.BytesIO(profile)),
        ImageCms.createProfile("sRGB"),
        outputMode="RGB",
    )
    assert expected is not None
    wanted = expected.getpixel((0, 0))
    assert isinstance(wanted, tuple)
    assert not _close(wanted, COLOUR, 5)  # P3 colours are more saturated in sRGB numbers
    for data in (_png(profile), _jpeg(profile)):
        assert _close(_pixel(process_id_card(data, "front").webp), wanted)


def test_an_srgb_profile_is_used_and_changes_nothing() -> None:
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    assert isinstance(profile, bytes)
    result = process_id_card(_png(profile), "front")
    assert _close(_pixel(result.webp), _pixel(process_id_card(_png(), "front").webp))


def test_a_profile_for_another_colour_space_or_broken_is_ignored() -> None:
    """Each passes ``_icc_profile_is_cheap`` and then fails in littlecms, each its own way: the
    photo is read as sRGB, never refused (round 5: the broken one used to stop at the D2B0 rule
    and never reach littlecms)."""
    plain = process_id_card(_png(), "front").webp
    grey = imaging.icc_profile([(b"wtpt", b"XYZ \0\0\0\0" + b"\0" * 12)], space=b"GRAY")
    p3 = imaging.display_p3_profile()
    unsigned = imaging.with_bad_signature(p3)  # will not open: OSError, not PyCMSError
    red_entry = 132 + 12 * 1 + 4  # rXYZ's offset in the tag table
    red_past_the_end = p3[:red_entry] + (len(p3) + 64).to_bytes(4, "big") + p3[red_entry + 4 :]
    for profile in (grey, unsigned, red_past_the_end):
        assert id_card_images._icc_profile_is_cheap(profile)
        assert process_id_card(_png(profile), "front").webp == plain
        expected = process_id_card(_jpeg(), "front").webp
        assert process_id_card(_jpeg(profile), "front").webp == expected


def _segment(marker: int, body: bytes) -> bytes:
    return bytes([0xFF, marker]) + (len(body) + 2).to_bytes(2, "big") + body


def test_a_scan_counted_on_the_small_component_libjpeg_skips_is_now_counted_big() -> None:
    """Round 4's file: a progressive 4000 x 4000 frame of ids (1, 2, 1), the last 3 x 3 sampled,
    and 99 DC scans naming (2, 1). libjpeg decodes the big third component in every one (27.8
    million blocks); the walk used to count the small first one (5.8 million) and let it decode."""
    frame = bytes([8]) + (4000).to_bytes(2, "big") * 2 + bytes([3])
    frame += bytes([1, 0x11, 0, 2, 0x11, 0, 1, 0x33, 0])
    huffman = bytes([0, 0, 1, 5, 1, 1, 1, 1, 1, 1] + [0] * 7) + bytes(range(12))
    data = b"\xff\xd8" + _segment(0xDB, bytes([0]) + bytes([1] * 64)) + _segment(0xC2, frame)
    data += _segment(0xC4, huffman)
    for ids in [(1, 1), *[(2, 1)] * 99]:
        header = bytes([2]) + b"".join(bytes([cid, 0]) for cid in ids) + bytes([0, 0, 0])
        data += _segment(0xDA, header) + b"\x55" * 35_000
    data += b"\xff\xd9"

    layout = id_card_images._jpeg_layout(data)

    assert layout.sound
    assert layout.scan_blocks > 27_000_000
    assert not layout.readable
    with pytest.raises(ApiError):
        process_id_card(data, "front")


def test_a_lossless_photo_has_its_colours_converted_only_once_small(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """littlecms converts every pixel it is given. A photo without transparency is shrunk before
    its colours are converted, but an RGB PNG with a transparent colour (``tRNS``) is flattened at
    full size, and its profile was applied there: with Display P3 at 16 MP, about 1.4 s on a busy
    runner (4 times its idle speed). Its colours are now converted once it is small."""
    sizes: list[tuple[int, int]] = []
    original = ImageCms.profileToProfile

    def spy(image: Image.Image, *args: object, **kwargs: object) -> Image.Image | None:
        sizes.append(image.size)
        return original(image, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(ImageCms, "profileToProfile", spy)
    profile = imaging.display_p3_profile()
    out = io.BytesIO()
    Image.new("RGB", (3200, 1600), COLOUR).save(
        out, "PNG", icc_profile=profile, transparency=(1, 2, 3)
    )
    expected = original(
        Image.new("RGB", (1, 1), COLOUR),
        ImageCms.ImageCmsProfile(io.BytesIO(profile)),
        ImageCms.createProfile("sRGB"),
        outputMode="RGB",
    )
    assert expected is not None
    wanted = expected.getpixel((0, 0))
    assert isinstance(wanted, tuple)

    result = process_id_card(out.getvalue(), "front")

    assert sizes == [(1600, 800)]
    assert _close(_pixel(result.webp), wanted)
