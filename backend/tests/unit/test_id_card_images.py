"""Validation and re-encoding of one ID card photo (#35): sniffing, limits, metadata stripping."""

import io
import threading
import time

import pytest
from PIL import Image

from app.core.errors import ApiError, ErrorCode
from app.services import id_card_images
from app.services.id_card_images import (
    MAX_FILE_BYTES,
    MAX_IMAGE_PIXELS,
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
    assert out.size == (320, 240)
    assert len(result.webp) <= 1_000_000
    assert any(getattr(r, "brand", None) for r in caplog.records)


def test_exif_gps_and_rotation(monkeypatch: pytest.MonkeyPatch) -> None:
    source = imaging.jpeg_with_gps_and_rotation((400, 300))
    # The input really carries the metadata we expect to lose.
    assert imaging.GPS_MARKER in source
    assert Image.open(io.BytesIO(source)).getexif().get_ifd(0x8825)

    result = process_id_card(source, "front")
    out = webp_of(result.webp)
    # Orientation 6 turns a 400x300 landscape upright: 300x400.
    assert out.size == (300, 400)
    # Upright: the red (left) half of the source is now the top half.
    top, bottom = out.getpixel((150, 50)), out.getpixel((150, 350))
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
    source = imaging.encode((200, 100), "PNG")
    result = process_id_card(source + b"", "front")
    assert result.webp != source
    assert result.webp[:4] == b"RIFF"
    assert result.webp[8:12] == b"WEBP"


def test_large_image_is_shrunk_never_enlarged() -> None:
    big = process_id_card(imaging.encode((4000, 3000), "JPEG"), "front")
    assert webp_of(big.webp).size == (1600, 1200)
    small = process_id_card(imaging.encode((320, 200), "JPEG"), "front")
    assert webp_of(small.webp).size == (320, 200)


@pytest.mark.parametrize("mode", ["RGBA", "P", "L", "CMYK", "LA"])
def test_other_modes_become_rgb(mode: str) -> None:
    fmt = "JPEG" if mode == "CMYK" else "PNG"
    result = process_id_card(imaging.encode((120, 80), fmt, mode), "front")
    assert webp_of(result.webp).mode == "RGB"


def test_transparency_is_flattened_onto_white() -> None:
    clear = Image.new("RGBA", (40, 40), (255, 0, 0, 0))
    out = io.BytesIO()
    clear.save(out, format="PNG")
    pixel = webp_of(process_id_card(out.getvalue(), "front").webp).getpixel((20, 20))
    assert isinstance(pixel, tuple)
    assert all(channel >= 250 for channel in pixel[:3])


def test_sixteen_bit_grayscale_png() -> None:
    image = Image.new("I;16", (50, 50), 40000)
    out = io.BytesIO()
    image.save(out, format="PNG")
    assert webp_of(process_id_card(out.getvalue(), "front").webp).size == (50, 50)


def test_animated_webp_keeps_first_frame_only() -> None:
    frames = [imaging.gradient((60, 40)), Image.new("RGB", (60, 40), (0, 255, 0))]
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
    assert refused(data).message == "Please send a JPEG, PNG, WebP or HEIC photo."


def test_truncated_jpeg_is_refused() -> None:
    source = imaging.encode((800, 600), "JPEG")
    refused(source[: len(source) // 2])


def test_truncated_png_is_refused() -> None:
    source = imaging.encode((300, 300), "PNG")
    refused(source[: len(source) // 2])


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
    assert peak <= 2
    assert threading.get_ident() not in threads
