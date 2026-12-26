"""Validation and re-encoding of one ID card photo (#35): sniffing, limits, metadata stripping,
the 400 px minimum and complete files only (23 Dec 2026)."""

import io
import threading
import time

import pytest
from PIL import Image, ImageFile

from app.core.errors import ApiError, ErrorCode
from app.services import id_card_images
from app.services.id_card_images import (
    MAX_FILE_BYTES,
    MAX_IMAGE_PIXELS,
    MIN_SHORT_SIDE_PIXELS,
    check_image_support,
    process_id_card,
    process_id_card_async,
    sniff_format,
)
from tests import imaging


def refused(data: bytes, side: str = "front") -> ApiError:
    with pytest.raises(ApiError) as excinfo:
        process_id_card(data, side)  # type: ignore[arg-type]
    assert excinfo.value.status_code == 400
    assert excinfo.value.error_code == ErrorCode.INVALID_ID_CARD_FILE
    assert excinfo.value.details == {"side": side}
    return excinfo.value


def webp_of(data: bytes) -> Image.Image:
    image = Image.open(io.BytesIO(data))
    image.load()
    return image


def test_startup_check_passes() -> None:
    check_image_support()
    assert Image.MAX_IMAGE_PIXELS == MAX_IMAGE_PIXELS


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (imaging.encode((8, 8), "JPEG"), "jpeg"),
        (imaging.encode((8, 8), "PNG"), "png"),
        (imaging.encode((8, 8), "WEBP"), "webp"),
        (imaging.heic((16, 16)), "heif"),
        (b"GIF89a" + b"\x00" * 20, None),
        (b"%PDF-1.7\n" + b"\x00" * 20, None),
        (b"RIFF\x00\x00\x00\x00WAVE" + b"\x00" * 8, None),
        (b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00avif\x00\x00\x00\x00", None),
        (b"", None),
    ],
)
def test_sniff_format_uses_magic_bytes(data: bytes, expected: str | None) -> None:
    assert sniff_format(data) == expected


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_jpeg_png_webp_become_webp(fmt: str) -> None:
    result = process_id_card(imaging.encode((640, 480), fmt), "front")
    out = webp_of(result.webp)
    assert out.format == "WEBP"
    assert out.size == (640, 480)
    assert result.source_format == fmt.lower()


def test_heic_is_converted_to_webp(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level("INFO", logger="app.services.id_card_images"):
        result = process_id_card(imaging.heic(), "back")
    out = webp_of(result.webp)
    assert out.format == "WEBP"
    assert out.size == (640, 480)
    assert len(result.webp) <= 1_000_000
    assert any(getattr(r, "brand", None) for r in caplog.records)


def test_exif_gps_and_rotation(monkeypatch: pytest.MonkeyPatch) -> None:
    source = imaging.jpeg_with_gps_and_rotation((800, 600))
    # The input really carries the metadata we expect to lose.
    assert imaging.GPS_MARKER in source
    assert Image.open(io.BytesIO(source)).getexif().get_ifd(0x8825)

    result = process_id_card(source, "front")
    out = webp_of(result.webp)
    # Orientation 6 turns an 800x600 landscape upright: 600x800.
    assert out.size == (600, 800)
    # Upright: the red (left) half of the source is now the top half.
    top, bottom = out.getpixel((300, 100)), out.getpixel((300, 700))
    assert isinstance(top, tuple)
    assert isinstance(bottom, tuple)
    assert top[0] > 150 > bottom[0]
    assert len(out.getexif()) == 0
    assert not {"exif", "icc_profile", "xmp"} & set(out.info)
    assert imaging.GPS_MARKER not in result.webp
    assert b"EXIF" not in result.webp
    assert b"Exif" not in result.webp
    assert b"XMP" not in result.webp
    assert b"ICCP" not in result.webp


def test_original_bytes_do_not_survive() -> None:
    source = imaging.encode((600, 400), "PNG")
    result = process_id_card(source + b"", "front")
    assert result.webp != source
    assert result.webp[:4] == b"RIFF"
    assert result.webp[8:12] == b"WEBP"


def test_large_image_is_shrunk_never_enlarged() -> None:
    big = process_id_card(imaging.encode((4000, 3000), "JPEG"), "front")
    assert webp_of(big.webp).size == (1600, 1200)
    small = process_id_card(imaging.encode((480, 400), "JPEG"), "front")
    assert webp_of(small.webp).size == (480, 400)


@pytest.mark.parametrize("mode", ["RGBA", "P", "L", "CMYK", "LA"])
def test_other_modes_become_rgb(mode: str) -> None:
    fmt = "JPEG" if mode == "CMYK" else "PNG"
    result = process_id_card(imaging.encode((600, 400), fmt, mode), "front")
    assert webp_of(result.webp).mode == "RGB"


def test_transparency_is_flattened_onto_white() -> None:
    clear = Image.new("RGBA", (400, 400), (255, 0, 0, 0))
    out = io.BytesIO()
    clear.save(out, format="PNG")
    pixel = webp_of(process_id_card(out.getvalue(), "front").webp).getpixel((200, 200))
    assert isinstance(pixel, tuple)
    assert all(channel >= 250 for channel in pixel[:3])


def test_sixteen_bit_grayscale_png() -> None:
    image = Image.new("I;16", (400, 400), 40000)
    out = io.BytesIO()
    image.save(out, format="PNG")
    assert webp_of(process_id_card(out.getvalue(), "front").webp).size == (400, 400)


def test_animated_webp_keeps_first_frame_only() -> None:
    frames = [imaging.gradient((600, 400)), Image.new("RGB", (600, 400), (0, 255, 0))]
    out = io.BytesIO()
    frames[0].save(out, format="WEBP", save_all=True, append_images=frames[1:], duration=100)
    result = process_id_card(out.getvalue(), "front")
    assert getattr(webp_of(result.webp), "n_frames", 1) == 1


def test_size_limit_is_on_the_bytes_received() -> None:
    exactly = imaging.encode((10, 10), "PNG")
    padded = exactly + b"\x00" * (MAX_FILE_BYTES + 1 - len(exactly))
    assert len(padded) == MAX_FILE_BYTES + 1
    error = refused(padded, "back")
    assert error.message == "The back photo is too big. Please use a photo under 5 MB."


def test_empty_file() -> None:
    assert "front photo is empty" in refused(b"", "front").message


@pytest.mark.parametrize(
    "data",
    [
        b"GIF89a" + b"\x00" * 64,
        b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<>>\nendobj\n",
        b"<svg xmlns='http://www.w3.org/2000/svg'/>",
        b"MZ" + b"\x00" * 64,
        b"BM" + b"\x00" * 64,
    ],
)
def test_other_types_are_refused_whatever_the_name_says(data: bytes) -> None:
    # The file name and Content-Type never reach this function: only bytes are looked at.
    assert refused(data).message == (
        "The front photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo."
    )


def test_the_type_message_names_the_side() -> None:
    assert refused(b"GIF89a" + b"\x00" * 64, "back").message == (
        "The back photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo."
    )


# --- The 400 px minimum (23 Dec 2026) ---------------------------------------------------------

TOO_SMALL = "is too small to read. Take it again with your phone camera, close to the card."


def test_the_minimum_is_400_px_on_the_short_side() -> None:
    assert MIN_SHORT_SIDE_PIXELS == 400


@pytest.mark.parametrize(
    "size", [(1, 1), (399, 399), (399, 400), (400, 399), (4000, 399), (399, 3000), (320, 240)]
)
@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_a_photo_under_400_px_on_its_short_side_is_refused(size: tuple[int, int], fmt: str) -> None:
    error = refused(imaging.encode(size, fmt), "back")
    assert error.message == f"The back photo {TOO_SMALL}"


@pytest.mark.parametrize("size", [(400, 400), (400, 3000), (3000, 400), (401, 401)])
def test_exactly_400_px_on_the_short_side_is_accepted(size: tuple[int, int]) -> None:
    result = process_id_card(imaging.encode(size, "JPEG"), "front")
    assert min(result.width, result.height) >= 1
    assert result.source_format == "jpeg"


def test_a_small_heic_is_refused_too() -> None:
    assert refused(imaging.heic((320, 240)), "front").message == f"The front photo {TOO_SMALL}"


def test_too_small_is_found_from_the_header_before_decoding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loaded: list[bool] = []
    original = Image.Image.load

    def spy(self: Image.Image) -> object:
        loaded.append(True)
        return original(self)

    monkeypatch.setattr(Image.Image, "load", spy)
    assert TOO_SMALL in refused(imaging.png_declaring(300, 200)).message
    assert loaded == []


def test_a_sideways_small_photo_is_judged_on_its_short_side_whatever_the_exif() -> None:
    # 600x300 with "rotate 90": upright it is 300x600; either way the short side is 300.
    exif = Image.Exif()
    exif[0x0112] = 6
    data = imaging.encode((600, 300), "JPEG", exif=exif)
    assert TOO_SMALL in refused(data).message


# --- details.side on every refusal (23 Dec 2026) ----------------------------------------------


@pytest.mark.parametrize(
    "make",
    [
        lambda: b"",
        lambda: imaging.encode((10, 10), "PNG").ljust(MAX_FILE_BYTES + 1, b"\x00"),
        lambda: b"GIF89a" + b"\x00" * 64,
        lambda: imaging.encode((100, 100), "PNG"),
        lambda: imaging.png_declaring(30000, 30000),
        lambda: imaging.encode((800, 600), "JPEG")[:-2],
        lambda: b"\xff\xd8\xff" + b"\x00" * 200,
    ],
    ids=["empty", "too-big", "not-an-image", "too-small", "too-many-pixels", "truncated", "junk"],
)
@pytest.mark.parametrize("side", ["front", "back"])
def test_every_refusal_names_its_side_in_details(make: object, side: str) -> None:
    error = refused(make(), side)  # type: ignore[operator]
    assert error.details == {"side": side}
    assert error.message.startswith(f"The {side} photo ")


# --- Truncated and corrupt files: never accepted, even if the decoder would fill in grey -------

UNREADABLE = "could not be read. Please send another photo."


def _cut(data: bytes, fraction: float) -> bytes:
    return data[: int(len(data) * fraction)]


def _jpeg(*, progressive: bool = False, restart_marker_blocks: int = 0) -> bytes:
    return imaging.encode(
        (800, 600),
        "JPEG",
        progressive=progressive,
        restart_marker_blocks=restart_marker_blocks,
    )


def _png_chunks(data: bytes) -> list[tuple[int, bytes, int]]:
    """(offset, type, total length) of every chunk of a PNG."""
    chunks, pos = [], 8
    while pos < len(data):
        length = int.from_bytes(data[pos : pos + 4], "big")
        chunks.append((pos, data[pos + 4 : pos + 8], 12 + length))
        pos += 12 + length
    return chunks


def _flip(data: bytes, index: int) -> bytes:
    damaged = bytearray(data)
    damaged[index] ^= 0xFF
    return bytes(damaged)


def _png_with_bad_crc(kind: bytes) -> bytes:
    source = imaging.encode((800, 600), "PNG")
    offset, _, total = next(c for c in _png_chunks(source) if c[1] == kind)
    return _flip(source, offset + total - 1)  # the last byte of that chunk's CRC


def _baseline_and_progressive_jpegs() -> dict[str, bytes]:
    return {
        "baseline": _jpeg(),
        "progressive": _jpeg(progressive=True),
        "restart-markers": _jpeg(restart_marker_blocks=4),
        "exif-thumbnail": imaging.jpeg_with_embedded_thumbnail(),
    }


TRUNCATED: dict[str, object] = {
    "jpeg-50%": lambda: _cut(_jpeg(), 0.5),
    "jpeg-90%": lambda: _cut(_jpeg(), 0.9),
    "jpeg-99%": lambda: _cut(_jpeg(), 0.99),
    "jpeg-without-ff-d9": lambda: _jpeg()[:-2],
    "jpeg-without-d9": lambda: _jpeg()[:-1],
    "progressive-jpeg-90%": lambda: _cut(_jpeg(progressive=True), 0.9),
    "progressive-jpeg-without-ff-d9": lambda: _jpeg(progressive=True)[:-2],
    "restart-markers-jpeg-99%": lambda: _cut(_jpeg(restart_marker_blocks=4), 0.99),
    "thumbnail-jpeg-without-ff-d9": lambda: imaging.jpeg_with_embedded_thumbnail()[:-2],
    "thumbnail-jpeg-50%": lambda: _cut(imaging.jpeg_with_embedded_thumbnail(), 0.5),
    "png-50%": lambda: _cut(imaging.encode((800, 600), "PNG"), 0.5),
    "png-90%": lambda: _cut(imaging.encode((800, 600), "PNG"), 0.9),
    "png-99%": lambda: _cut(imaging.encode((800, 600), "PNG"), 0.99),
    "png-without-iend": lambda: imaging.encode((800, 600), "PNG")[:-12],
    "png-without-the-iend-crc": lambda: imaging.encode((800, 600), "PNG")[:-4],
    "png-one-byte-short": lambda: imaging.encode((800, 600), "PNG")[:-1],
    "png-bad-idat-crc": lambda: _png_with_bad_crc(b"IDAT"),
    "png-bad-ihdr-crc": lambda: _png_with_bad_crc(b"IHDR"),
    "png-bad-iend-crc": lambda: _png_with_bad_crc(b"IEND"),
    "webp-50%": lambda: _cut(imaging.encode((800, 600), "WEBP"), 0.5),
    "webp-90%": lambda: _cut(imaging.encode((800, 600), "WEBP"), 0.9),
    "webp-99%": lambda: _cut(imaging.encode((800, 600), "WEBP"), 0.99),
    "webp-one-byte-short": lambda: imaging.encode((800, 600), "WEBP")[:-1],
    "heic-90%": lambda: _cut(imaging.heic((800, 600)), 0.9),
}


@pytest.mark.parametrize("name", list(TRUNCATED))
def test_a_truncated_or_corrupt_photo_is_refused(name: str) -> None:
    data = TRUNCATED[name]()  # type: ignore[operator]
    assert refused(data, "back").message == f"The back photo {UNREADABLE}"


@pytest.mark.parametrize("name", list(TRUNCATED))
def test_truncated_photos_stay_refused_even_if_pillow_is_told_to_load_them(
    name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Pillow's process-wide ``LOAD_TRUNCATED_IMAGES`` fills a cut JPEG with grey and skips PNG
    checksums; our own check of the file's structure must not depend on it."""
    monkeypatch.setattr(ImageFile, "LOAD_TRUNCATED_IMAGES", True)
    data = TRUNCATED[name]()  # type: ignore[operator]
    assert refused(data, "front").message == f"The front photo {UNREADABLE}"


@pytest.mark.parametrize("name", list(_baseline_and_progressive_jpegs()))
def test_complete_jpegs_of_every_layout_are_accepted(name: str) -> None:
    result = process_id_card(_baseline_and_progressive_jpegs()[name], "front")
    assert (result.width, result.height) == (800, 600)


@pytest.mark.parametrize(
    "trailer",
    [
        b"MPF\x00" + b"\x00" * 500,  # a multi-picture index or similar
        b"SEFH" + bytes(range(256)) * 4 + b"SEFT",  # Samsung's trailer after the image
        b"\xff\xd8\xff\xe0" + b"\x01" * 300,  # the start of a second, cut-off picture
        b"\xff\xda\x00\x0c" + b"\x02" * 50,  # a stray SOS-looking marker in the trailer
        b"\x00" * 4096,
    ],
)
def test_data_after_the_jpeg_end_is_accepted_and_dropped(trailer: bytes) -> None:
    """Phones append data after the image's ``FF D9`` end; the photo itself is complete."""
    source = imaging.encode((800, 600), "JPEG")
    result = process_id_card(source + trailer, "front")
    assert (result.width, result.height) == (800, 600)
    assert trailer not in result.webp


def test_fill_bytes_before_the_jpeg_end_are_accepted() -> None:
    source = imaging.encode((800, 600), "JPEG")
    assert source.endswith(b"\xff\xd9")
    padded = source[:-2] + b"\xff\xff\xff\xd9"  # "FF" fill bytes before a marker are allowed
    assert process_id_card(padded, "back").width == 800


def test_data_after_the_png_end_is_accepted() -> None:
    source = imaging.encode((800, 600), "PNG")
    assert process_id_card(source + b"trailing bytes", "front").height == 600


def test_garbage_after_a_valid_magic_is_refused() -> None:
    refused(b"\xff\xd8\xff" + b"\x00" * 200)
    refused(b"RIFF\x10\x00\x00\x00WEBPVP8 " + b"\x00" * 8)


def test_declared_huge_png_is_refused_before_decoding(monkeypatch: pytest.MonkeyPatch) -> None:
    loaded: list[bool] = []
    original = Image.Image.load

    def spy(self: Image.Image) -> object:
        loaded.append(True)
        return original(self)

    monkeypatch.setattr(Image.Image, "load", spy)
    error = refused(imaging.png_declaring(30000, 30000))
    assert "too many pixels" in error.message
    assert loaded == []


def test_just_over_the_pixel_limit_is_refused() -> None:
    # Between 1x and 2x the limit Pillow only warns; we turn the warning into a refusal.
    width = 7_100
    height = 7_100  # 50.41 MP
    assert MAX_IMAGE_PIXELS < width * height < 2 * MAX_IMAGE_PIXELS
    assert "too many pixels" in refused(imaging.png_declaring(width, height)).message


def test_over_twice_the_limit_is_refused() -> None:
    assert "too many pixels" in refused(imaging.png_declaring(20000, 6000)).message


def test_very_long_side_is_refused_even_under_the_pixel_limit() -> None:
    assert "too many pixels" in refused(imaging.png_declaring(13000, 100)).message


def test_declared_huge_heic_is_refused_before_decoding() -> None:
    source = bytearray(imaging.heic((64, 64)))
    marker = (64).to_bytes(4, "big") + (64).to_bytes(4, "big")
    index = bytes(source).find(b"ispe")
    assert index > 0
    start = index + 4 + 4  # skip "ispe" and version/flags
    assert bytes(source[start : start + 8]) == marker
    source[start : start + 8] = (30000).to_bytes(4, "big") * 2
    refused(bytes(source))


def test_avif_is_not_accepted() -> None:
    out = io.BytesIO()
    try:
        imaging.gradient((16, 16)).save(out, format="AVIF")
    except Exception:
        pytest.skip("AVIF encoding is not available")
    refused(out.getvalue())


async def test_processing_is_bounded_and_off_the_event_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import anyio

    running = 0
    peak = 0
    lock = threading.Lock()
    threads: set[int] = set()

    def slow(data: bytes, side: str) -> object:
        nonlocal running, peak
        with lock:
            running += 1
            peak = max(peak, running)
            threads.add(threading.get_ident())
        time.sleep(0.05)
        with lock:
            running -= 1
        return object()

    monkeypatch.setattr(id_card_images, "process_id_card", slow)
    async with anyio.create_task_group() as group:
        for _ in range(8):
            group.start_soon(process_id_card_async, b"x", "front")
    # One decode at a time per process (S-01): two at once ran a 1 GiB api out of memory.
    assert peak == 1
    assert threading.get_ident() not in threads
