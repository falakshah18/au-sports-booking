"""Hostile and unusual photos for ``process_id_card`` (security.md "ID card photos").

Every case either becomes a clean WebP or is refused with ``400 INVALID_ID_CARD_FILE`` naming the
side in its message and in ``details.side``; nothing may raise anything else (a 500) or let
original bytes through. Images are built in memory, at least 400 px on the short side when they
are meant to be accepted.
"""

import io
import random
import struct
import zlib

import pytest
from PIL import Image, ImageCms, ImageFile, ImageOps, features

from app.core.errors import ApiError, ErrorCode
from app.services import id_card_images
from app.services.id_card_images import (
    MAX_FILE_BYTES,
    MAX_IMAGE_PIXELS,
    MAX_LOSSLESS_PIXELS,
    MAX_SIDE_PIXELS,
    MIN_SHORT_SIDE_PIXELS,
    ProcessedImage,
    process_id_card,
    sniff_format,
)
from tests import imaging

QUADRANTS = ((255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0))  # TL, TR, BL, BR


def refused(data: bytes, side: str = "front") -> ApiError:
    with pytest.raises(ApiError) as excinfo:
        process_id_card(data, side)  # type: ignore[arg-type]
    assert excinfo.value.status_code == 400
    assert excinfo.value.error_code == ErrorCode.INVALID_ID_CARD_FILE
    assert excinfo.value.message.startswith(f"The {side} photo ")
    assert excinfo.value.details == {"side": side}
    return excinfo.value


def decoded(result: ProcessedImage) -> Image.Image:
    image = Image.open(io.BytesIO(result.webp))
    image.load()
    assert image.format == "WEBP"
    assert image.mode == "RGB"
    assert not {"exif", "icc_profile", "xmp"} & set(image.info)
    return image


def save(image: Image.Image, fmt: str, **params: object) -> bytes:
    out = io.BytesIO()
    image.save(out, format=fmt, **params)
    return out.getvalue()


def quadrants(size: tuple[int, int] = (640, 480)) -> Image.Image:
    width, height = size
    image = Image.new("RGB", size)
    image.paste(QUADRANTS[0], (0, 0, width // 2, height // 2))
    image.paste(QUADRANTS[1], (width // 2, 0, width, height // 2))
    image.paste(QUADRANTS[2], (0, height // 2, width // 2, height))
    image.paste(QUADRANTS[3], (width // 2, height // 2, width, height))
    return image


def corners(image: Image.Image) -> list[tuple[int, ...]]:
    width, height = image.size
    points = [(2, 2), (width - 3, 2), (2, height - 3), (width - 3, height - 3)]
    pixels: list[tuple[int, ...]] = []
    for point in points:
        pixel = image.getpixel(point)
        assert isinstance(pixel, tuple)
        pixels.append(tuple(pixel))
    return pixels


def nearest_quadrant(pixel: tuple[int, ...]) -> int:
    return min(
        range(4), key=lambda i: sum((a - b) ** 2 for a, b in zip(pixel, QUADRANTS[i], strict=False))
    )


# --- EXIF orientation ---------------------------------------------------------------------------


@pytest.mark.parametrize("orientation", range(1, 9))
def test_every_exif_orientation_is_applied_before_the_metadata_is_dropped(
    orientation: int,
) -> None:
    exif = Image.Exif()
    exif[0x0112] = orientation
    source = save(quadrants(), "PNG", exif=exif)
    with Image.open(io.BytesIO(source)) as original:
        expected = ImageOps.exif_transpose(original).convert("RGB")

    out = decoded(process_id_card(source, "front"))

    assert out.size == expected.size
    assert out.size == ((480, 640) if orientation >= 5 else (640, 480))
    assert [nearest_quadrant(p) for p in corners(out)] == [
        nearest_quadrant(p) for p in corners(expected)
    ]


@pytest.mark.parametrize("orientation", [0, 9, 255, 65535])
def test_an_invalid_orientation_leaves_the_photo_as_it_is(orientation: int) -> None:
    exif = Image.Exif()
    exif[0x0112] = orientation
    source = save(quadrants(), "JPEG", exif=exif, quality=95)

    out = decoded(process_id_card(source, "back"))

    assert out.size == (640, 480)
    assert [nearest_quadrant(p) for p in corners(out)] == [0, 1, 2, 3]


def test_a_corrupt_exif_block_is_refused_or_ignored_never_a_crash() -> None:
    source = imaging.encode((640, 480), "JPEG")
    # Insert an APP1 "Exif" segment whose TIFF header is garbage, right after SOI.
    body = b"Exif\x00\x00MM\x00\x2a\xff\xff\xff\xff" + b"\x13" * 40
    segment = b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body
    hostile = source[:2] + segment + source[2:]

    try:
        result = process_id_card(hostile, "front")
    except ApiError as error:
        assert error.error_code == ErrorCode.INVALID_ID_CARD_FILE
    else:
        assert decoded(result).size == (640, 480)


# --- Polyglots and lying magic bytes ----------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        b"<script>alert(1)</script>",
        b"PK\x03\x04" + b"\x00" * 26 + b"evil.sh",  # a zip appended after the image
        b"<?php system($_GET['c']); ?>",
        b"%PDF-1.7\n1 0 obj<<>>endobj\n",
    ],
)
@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_a_polyglot_keeps_only_the_pixels(fmt: str, payload: bytes) -> None:
    source = imaging.encode((600, 400), fmt) + payload

    result = process_id_card(source, "front")

    assert payload not in result.webp
    assert decoded(result).size == (600, 400)


@pytest.mark.parametrize(
    ("magic", "body_fmt"),
    [
        (b"\x89PNG\r\n\x1a\n", "JPEG"),  # PNG signature on JPEG data
        (b"\xff\xd8\xff", "PNG"),  # JPEG signature on PNG data
        (b"\xff\xd8\xff", "WEBP"),
    ],
)
def test_a_magic_that_lies_about_the_content_is_refused(magic: bytes, body_fmt: str) -> None:
    # Pillow is only allowed the sniffed format's decoder, so it cannot fall back to the real one.
    refused(magic + imaging.encode((400, 400), body_fmt))


def test_html_and_svg_with_an_image_name_are_refused() -> None:
    assert refused(b"<html><img src=x onerror=alert(1)></html>").message == (
        "The front photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo."
    )


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        # Major brand is not HEIF but a compatible brand is.
        (b"\x00\x00\x00\x18ftypisom\x00\x00\x00\x00heic", "heif"),
        # Box size below 16: no brands are read.
        (b"\x00\x00\x00\x08ftypheic\x00\x00\x00\x00mif1", "heif"),
        (b"\x00\x00\x00\x08ftypisom\x00\x00\x00\x00mif1", None),
        # Box size past the data: clamped, no IndexError.
        (b"\xff\xff\xff\xffftypisom\x00\x00\x00\x00mif1", "heif"),
        (b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00isom", None),  # an MP4 video
        (b"\x00\x00\x00\x18ftyp", None),  # too short
        (b"RIFF\x00\x00\x00\x00WEB", None),  # cut-off WebP magic
        (b"\xff\xd8", None),  # cut-off JPEG magic
        (b"\x89PNG\r\n\x1a", None),  # cut-off PNG magic
        (b"BM", None),
    ],
)
def test_sniff_format_edge_cases(data: bytes, expected: str | None) -> None:
    assert sniff_format(data) == expected


def test_an_mp4_is_refused_by_type() -> None:
    video = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00isom" + b"\x00" * 64
    assert refused(video).message == (
        "The front photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo."
    )


def test_a_heif_brand_on_garbage_is_refused() -> None:
    refused(b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1" + b"\x00" * 200)


# --- Size and pixel boundaries ------------------------------------------------------------------


def test_exactly_5_mib_is_accepted() -> None:
    small = imaging.encode((400, 400), "PNG")
    padded = small + b"\x00" * (MAX_FILE_BYTES - len(small))  # trailing bytes after IEND
    assert len(padded) == MAX_FILE_BYTES

    result = process_id_card(padded, "front")

    assert result.input_bytes == MAX_FILE_BYTES
    assert decoded(result).size == (400, 400)


@pytest.mark.parametrize(
    "size",
    [
        (1, 1),
        (1, 2),
        (MAX_SIDE_PIXELS, 1),
        (1, MAX_SIDE_PIXELS),
        (MAX_SIDE_PIXELS, MIN_SHORT_SIDE_PIXELS - 1),
        (MIN_SHORT_SIDE_PIXELS - 1, MIN_SHORT_SIDE_PIXELS - 1),
    ],
)
def test_tiny_and_extremely_thin_photos_are_refused_as_too_small(size: tuple[int, int]) -> None:
    """A 1x1 PNG used to be accepted end to end (raters, 23 Dec 2026): nobody can read a card."""
    data = save(Image.new("RGB", size, (9, 9, 9)), "PNG")
    assert refused(data, "back").message == (
        "The back photo is too small to read. Take it again with your phone camera, close to the "
        "card."
    )


@pytest.mark.parametrize(
    "size", [(MAX_SIDE_PIXELS, MIN_SHORT_SIDE_PIXELS), (MIN_SHORT_SIDE_PIXELS, MAX_SIDE_PIXELS)]
)
def test_the_thinnest_photo_allowed_is_accepted(size: tuple[int, int]) -> None:
    out = decoded(process_id_card(save(Image.new("L", size, 9), "PNG"), "back"))
    assert max(out.size) <= 1600
    assert min(out.size) >= 1


def test_a_small_photo_padded_to_a_big_file_is_still_too_small() -> None:
    small = imaging.encode((200, 150), "PNG")
    padded = small + b"\x00" * (MAX_FILE_BYTES - len(small))
    assert "too small" in refused(padded).message


def test_a_png_that_lies_about_a_big_size_is_unreadable_not_accepted() -> None:
    """The size check reads the header; a header that claims 800x600 over a 1x1 picture's data
    must still fail to decode."""
    assert "could not be read" in refused(imaging.png_declaring(800, 600)).message


@pytest.mark.parametrize("size", [(MAX_SIDE_PIXELS + 1, 1), (1, MAX_SIDE_PIXELS + 1)])
def test_one_pixel_past_the_longest_side_is_refused(size: tuple[int, int]) -> None:
    data = save(Image.new("L", size), "PNG")
    assert "too many pixels" in refused(data).message


def test_exactly_the_pixel_limit_passes_the_header_check() -> None:
    # 10000 x 5000 = MAX_IMAGE_PIXELS exactly, for a camera layout (a one-scan JPEG): not "too many
    # pixels". Its 16 x 16 of scan data cannot cover that frame, so it is refused as unreadable
    # instead of decoded grey at full size (IDPHOTO-12, 25 Dec 2026).
    assert MAX_IMAGE_PIXELS == 10_000 * 5_000
    error = refused(imaging.jpeg_declaring(10_000, 5_000))
    assert "too many pixels" not in error.message
    assert "could not be read" in error.message


def test_exactly_the_lossless_pixel_limit_passes_the_header_check() -> None:
    # 4000 x 4000 = MAX_LOSSLESS_PIXELS exactly, for a PNG: not "too many pixels"; it fails later
    # only because this PNG has no real pixel data. One pixel more is too many (S-01).
    assert MAX_LOSSLESS_PIXELS == 4000 * 4000
    error = refused(imaging.png_declaring(4000, 4000))
    assert "too many pixels" not in error.message
    assert "could not be read" in error.message
    assert "too many pixels" in refused(imaging.png_declaring(4000, 4001)).message


def test_a_zero_width_header_is_refused() -> None:
    refused(imaging.png_declaring(0, 10))


def _png_chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def _insert_before_idat(png: bytes, chunk: bytes) -> bytes:
    index = png.index(b"IDAT") - 4
    return png[:index] + chunk + png[index:]


def test_a_ztxt_zip_bomb_is_refused_or_ignored_without_inflating_it() -> None:
    # 64 MB of zeros compress to ~64 KB: Pillow refuses text chunks over its safe limit.
    bomb = zlib.compress(b"\x00" * (64 * 1024 * 1024), 9)
    chunk = _png_chunk(b"zTXt", b"Comment\x00\x00" + bomb)
    hostile = _insert_before_idat(imaging.encode((400, 400), "PNG"), chunk)
    assert len(hostile) < MAX_FILE_BYTES

    try:
        result = process_id_card(hostile, "front")
    except ApiError as error:
        assert error.error_code == ErrorCode.INVALID_ID_CARD_FILE
    else:
        assert len(result.webp) < 100_000
        assert b"Comment" not in result.webp


def test_an_iccp_zip_bomb_is_refused_or_ignored() -> None:
    bomb = zlib.compress(b"\x00" * (64 * 1024 * 1024), 9)
    chunk = _png_chunk(b"iCCP", b"icc\x00\x00" + bomb)
    hostile = _insert_before_idat(imaging.encode((400, 400), "PNG"), chunk)

    try:
        result = process_id_card(hostile, "front")
    except ApiError as error:
        assert error.error_code == ErrorCode.INVALID_ID_CARD_FILE
    else:
        assert decoded(result).size == (400, 400)


# --- Colour modes -------------------------------------------------------------------------------


def _with_mode(mode: str, size: tuple[int, int] = (480, 400)) -> Image.Image:
    return imaging.gradient(size).convert(mode)


@pytest.mark.parametrize(
    ("mode", "fmt", "params"),
    [
        ("1", "PNG", {}),
        ("L", "JPEG", {}),
        ("CMYK", "JPEG", {}),
        ("RGB", "PNG", {"transparency": (200, 30, 30)}),  # tRNS colour key on an RGB PNG
        ("L", "PNG", {"transparency": 0}),
        ("P", "PNG", {"transparency": 0}),
        ("RGBA", "WEBP", {}),
        ("RGBA", "WEBP", {"lossless": True}),
        ("LA", "PNG", {}),
        ("I;16", "PNG", {}),
    ],
)
def test_every_colour_mode_becomes_plain_rgb(
    mode: str, fmt: str, params: dict[str, object]
) -> None:
    source = save(_with_mode(mode), fmt, **params)
    assert decoded(process_id_card(source, "front")).size == (480, 400)


def test_a_sixteen_bit_rgb_png_is_accepted() -> None:
    # Pillow cannot write 48-bit PNGs, so build one by hand: IHDR bit depth 16, colour type 2.
    width, height = 400, 400
    header = struct.pack(">IIBBBBB", width, height, 16, 2, 0, 0, 0)
    row = b"\x00" + b"\x12\x34\xab\xcd\x00\x00" * width
    png = (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", header)
        + _png_chunk(b"IDAT", zlib.compress(row * height))
        + _png_chunk(b"IEND", b"")
    )
    assert decoded(process_id_card(png, "back")).size == (width, height)


def test_a_cmyk_jpeg_with_a_broken_icc_profile_is_still_converted() -> None:
    # A real CMYK lookup-table profile littlecms will not open (OSError): it passes the cost
    # checks, so the photo depends on that error being caught (round 5; 25 junk bytes used to
    # stop at the length check and never reach littlecms).
    broken = imaging.with_bad_signature(imaging.lookup_table_profile(9, b"CMYK"))
    assert id_card_images._icc_profile_is_cheap(broken)
    source = save(_with_mode("CMYK"), "JPEG", icc_profile=broken)
    plain = save(_with_mode("CMYK"), "JPEG")
    result = process_id_card(source, "front")
    assert decoded(result).size == (480, 400)
    assert result.webp == process_id_card(plain, "front").webp


def test_an_srgb_profile_is_used_then_dropped() -> None:
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    source = save(imaging.gradient((480, 400)), "JPEG", icc_profile=profile)

    result = process_id_card(source, "front")

    assert profile not in result.webp
    assert decoded(result).size == (480, 400)


def test_heic_with_alpha_is_flattened() -> None:
    clear = Image.new("RGBA", (400, 400), (255, 0, 0, 0))
    source = save(clear, "HEIF", quality=90)
    pixel = decoded(process_id_card(source, "front")).getpixel((200, 200))
    assert isinstance(pixel, tuple)
    assert all(channel >= 240 for channel in pixel[:3])


# --- Multi-frame --------------------------------------------------------------------------------


def test_an_animated_png_keeps_the_first_frame() -> None:
    first = Image.new("RGB", (600, 400), (255, 0, 0))
    second = Image.new("RGB", (600, 400), (0, 0, 255))
    source = save(first, "PNG", save_all=True, append_images=[second], duration=100)

    out = decoded(process_id_card(source, "front"))

    pixel = out.getpixel((300, 200))
    assert isinstance(pixel, tuple)
    assert pixel[0] > 200 and pixel[2] < 60
    assert getattr(out, "n_frames", 1) == 1


def test_a_multi_picture_jpeg_keeps_the_first_picture() -> None:
    first = Image.new("RGB", (600, 400), (255, 0, 0))
    second = Image.new("RGB", (600, 400), (0, 0, 255))
    try:
        source = save(first, "MPO", save_all=True, append_images=[second])
    except (KeyError, OSError, ValueError):
        pytest.skip("MPO writing is not available")

    out = decoded(process_id_card(source, "back"))

    pixel = out.getpixel((300, 200))
    assert isinstance(pixel, tuple)
    assert pixel[0] > 200 and pixel[2] < 60


def test_an_animated_gif_is_refused_by_type() -> None:
    frames = [Image.new("P", (10, 10), 1), Image.new("P", (10, 10), 2)]
    source = save(frames[0], "GIF", save_all=True, append_images=frames[1:])
    assert refused(source).message == (
        "The front photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo."
    )


# --- Output limits ------------------------------------------------------------------------------


def test_an_output_over_the_limit_at_every_quality_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(id_card_images, "MAX_OUTPUT_BYTES", 10)
    error = refused(imaging.encode((600, 400), "PNG"), "back")
    assert error.message == "The back photo is too detailed to store. Please use another photo."


def test_a_lower_quality_retry_fits_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    rng = random.Random(7)  # noqa: S311 - seeded test data, not cryptography
    noise = Image.frombytes("RGB", (400, 400), rng.randbytes(400 * 400 * 3))
    source = save(noise, "PNG")
    sizes = {}
    for quality in id_card_images.WEBP_QUALITIES:
        out = io.BytesIO()
        noise.save(out, format="WEBP", quality=quality, method=id_card_images.WEBP_METHOD)
        sizes[quality] = out.tell()
    best, *_, worst = id_card_images.WEBP_QUALITIES
    assert sizes[worst] < sizes[best]
    monkeypatch.setattr(id_card_images, "MAX_OUTPUT_BYTES", sizes[worst])

    result = process_id_card(source, "front")

    assert len(result.webp) <= sizes[worst]


def test_an_output_that_does_not_decode_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(id_card_images, "_encode", lambda image, side: b"RIFF\x00\x00\x00\x00WEBP")
    error = refused(imaging.encode((400, 400), "PNG"), "back")
    assert error.message == "The back photo could not be processed. Please send another photo."


# --- Incomplete files: the structure checks (23 Dec 2026) -------------------------------------


def _sos_offset(jpeg: bytes) -> int:
    """Where the first scan's entropy-coded data starts."""
    index = jpeg.index(b"\xff\xda")
    return index + 2 + int.from_bytes(jpeg[index + 2 : index + 4], "big")


def test_a_scan_of_only_stuffing_with_no_end_is_refused() -> None:
    source = imaging.encode((800, 600), "JPEG")
    start = _sos_offset(source)
    hostile = source[:start] + b"\xff\x00" * 200_000 + b"\xff\xd0" * 1000
    assert "could not be read" in refused(hostile).message


def test_a_jpeg_segment_running_past_the_end_is_refused() -> None:
    source = imaging.encode((800, 600), "JPEG")
    # An APP15 segment that claims 65535 bytes, at the very end of the file instead of EOI.
    hostile = source[:-2] + b"\xff\xef\xff\xff" + b"\x00" * 100
    assert "could not be read" in refused(hostile).message


def test_a_jpeg_cut_inside_its_exif_thumbnail_is_refused() -> None:
    source = imaging.jpeg_with_embedded_thumbnail()
    thumbnail_end = source.index(b"\xff\xd9") + 2  # the thumbnail's own end comes first
    assert "could not be read" in refused(source[:thumbnail_end]).message


def _heic_boxes(data: bytes) -> list[tuple[int, bytes, int]]:
    boxes, pos = [], 0
    while pos + 8 <= len(data):
        size = int.from_bytes(data[pos : pos + 4], "big")
        boxes.append((pos, data[pos + 4 : pos + 8], size))
        pos += size
    return boxes


def test_a_heic_with_data_after_its_boxes_is_accepted() -> None:
    source = imaging.heic((640, 480))
    assert {kind for _, kind, _ in _heic_boxes(source)} >= {b"ftyp", b"meta", b"mdat"}
    assert decoded(process_id_card(source + b"\x00" * 64 + b"trailer", "back")).size == (640, 480)


def test_a_heic_whose_last_box_claims_more_than_the_file_is_refused() -> None:
    source = bytearray(imaging.heic((640, 480)))
    offset, kind, size = _heic_boxes(bytes(source))[-1]
    source[offset : offset + 4] = (size + 1).to_bytes(4, "big")
    assert "could not be read" in refused(bytes(source)).message, kind


@pytest.mark.parametrize("cut", [0.25, 0.5, 0.75, 0.95, 0.999])
def test_a_heic_cut_anywhere_is_refused_even_with_truncated_loading_on(
    cut: float, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ImageFile, "LOAD_TRUNCATED_IMAGES", True)
    source = imaging.heic((640, 480))
    assert "could not be read" in refused(source[: int(len(source) * cut)]).message


@pytest.mark.parametrize(
    "check",
    [
        id_card_images._jpeg_is_complete,
        id_card_images._png_is_complete,
        id_card_images._heif_is_complete,
    ],
)
def test_the_structure_checks_never_raise_on_random_bytes(check: object) -> None:
    rng = random.Random(f"structure-{getattr(check, '__name__', '')}")  # noqa: S311 - seeded
    prefixes = (b"\xff\xd8", b"\x89PNG\r\n\x1a\n", b"\x00\x00\x00\x18ftypheic")
    for _ in range(3000):
        data = rng.choice(prefixes) + rng.randbytes(rng.randrange(0, 64))
        if rng.random() < 0.5:  # sprinkle markers and box sizes the walkers react to
            for _ in range(rng.randrange(1, 6)):
                index = rng.randrange(len(data))
                marker = rng.choice((b"\xff\xd9", b"\xff\xda\x00\x02", b"\x00\x00\x00\x01"))
                data = data[:index] + marker + data[index:]
        assert check(data) in (True, False)  # type: ignore[operator]


def test_a_png_chunk_claiming_four_gigabytes_is_refused() -> None:
    source = imaging.encode((400, 400), "PNG")
    iend = source.rindex(b"IEND") - 4
    hostile = source[:iend] + b"\xff\xff\xff\xfftEXt" + b"\x00" * 64
    assert "could not be read" in refused(hostile).message


# --- Fuzzing ------------------------------------------------------------------------------------


def _seeds() -> dict[str, bytes]:
    return {
        "jpeg": imaging.encode((480, 400), "JPEG"),
        "png": imaging.encode((480, 400), "PNG"),
        "webp": imaging.encode((480, 400), "WEBP"),
        "heic": imaging.heic((480, 400)),
        "exif-jpeg": imaging.jpeg_with_gps_and_rotation((480, 400)),
    }


@pytest.mark.parametrize("kind", ["jpeg", "png", "webp", "heic", "exif-jpeg"])
def test_random_corruption_never_escapes_as_anything_but_a_400(kind: str) -> None:
    rng = random.Random(f"id-card-fuzz-{kind}")  # noqa: S311 - seeded, reproducible fuzzing
    seed = _seeds()[kind]
    for _ in range(60):
        data = bytearray(seed)
        for _ in range(rng.randint(1, 8)):
            # Keep the magic bytes so the decoder, not the sniffer, sees the damage.
            index = rng.randrange(12, len(data))
            data[index] = rng.randrange(256)
        if rng.random() < 0.3:
            del data[rng.randrange(12, len(data)) :]
        try:
            result = process_id_card(bytes(data), "front")
        except ApiError as error:
            assert error.status_code == 400
            assert error.error_code == ErrorCode.INVALID_ID_CARD_FILE
        else:
            assert result.webp[:4] == b"RIFF"
            assert bytes(data) != result.webp


# --- Startup check ------------------------------------------------------------------------------


def test_startup_refuses_pillow_without_webp(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(features, "check", lambda name: False)
    with pytest.raises(RuntimeError, match="WebP"):
        id_card_images.check_image_support()


def test_startup_refuses_a_missing_heif_opener(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(id_card_images, "configure_pillow", lambda: None)
    monkeypatch.setattr(Image, "OPEN", {k: v for k, v in Image.OPEN.items() if k != "HEIF"})
    with pytest.raises(RuntimeError, match="HEIC"):
        id_card_images.check_image_support()
