"""The ID photo pipeline's memory (S-01, security review of 25 Dec 2026).

A 200 KB, 7000 x 7000 semi-transparent PNG decoded to about 620 MB, and two at once (the old
limit) killed a 1 GiB api instance; two 48 MP phone photos at once came within a few MB of it.
These tests pin the fixes: a lower pixel cap for PNG, WebP and transparent photos, read from the
header before any pixel is decoded; libjpeg's reduced-size decoding for big JPEGs; shrinking a
camera photo before any copy is made; and one decode at a time per process. The budget tests run
the real pipeline in a child process and read its peak RSS, so nothing else in the test run can
hide or inflate it.
"""

import io
import json
import subprocess
import sys
from pathlib import Path

import pytest
from PIL import Image

from app.core.errors import ApiError, ErrorCode
from app.services import id_card_images
from app.services.id_card_images import (
    MAX_IMAGE_PIXELS,
    MAX_LONG_EDGE,
    MAX_LOSSLESS_PIXELS,
    process_id_card,
)
from tests import imaging

BACKEND = Path(__file__).resolve().parents[2]
TOO_MANY = "has too many pixels. Please use a smaller photo."
UNREADABLE = "could not be read. Please send another photo."


def refused(data: bytes, side: str = "front") -> ApiError:
    with pytest.raises(ApiError) as excinfo:
        process_id_card(data, side)  # type: ignore[arg-type]
    assert excinfo.value.status_code == 400
    assert excinfo.value.error_code == ErrorCode.INVALID_ID_CARD_FILE
    assert excinfo.value.details == {"side": side}
    return excinfo.value


@pytest.fixture
def loads(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int]]:
    """The size of every image whose pixels get decoded (``Image.load``)."""
    seen: list[tuple[int, int]] = []
    original = Image.Image.load

    def spy(self: Image.Image) -> object:
        seen.append(self.size)
        return original(self)

    monkeypatch.setattr(Image.Image, "load", spy)
    return seen


def big_jpeg(size: tuple[int, int], **params: object) -> bytes:
    """A real JPEG of ``size`` (left half red, right half blue), well under 5 MB."""
    return imaging.encode(size, "JPEG", "RGB", quality=70, **params)


# --- The caps, from the header --------------------------------------------------------------


def test_camera_photos_keep_50_mp_and_lossless_formats_get_16_mp() -> None:
    assert MAX_IMAGE_PIXELS == 50_000_000
    assert MAX_IMAGE_PIXELS >= 8064 * 6048  # a 48 MP phone photo
    assert MAX_LOSSLESS_PIXELS == 16_000_000
    assert MAX_LOSSLESS_PIXELS >= 5120 * 2880  # a 5K display's screenshot
    assert MAX_LOSSLESS_PIXELS >= 2064 * 2752  # a 13-inch tablet's
    assert MAX_LOSSLESS_PIXELS >= 1440 * 3200  # a phone's


def test_the_reported_7000_px_transparent_png_is_refused_before_decoding(
    loads: list[tuple[int, int]],
) -> None:
    attack = imaging.png_rgba(7000, 7000)
    assert len(attack) < 300_000  # about 200 KB on the wire, 196 MB once decoded
    loads.clear()
    assert refused(attack).message == f"The front photo {TOO_MANY}"
    assert loads == []


@pytest.mark.parametrize("size", [(4000, 4001), (4001, 4000), (7000, 7000), (10_000, 5_000)])
def test_a_png_over_16_mp_is_refused_from_its_header(
    size: tuple[int, int], loads: list[tuple[int, int]]
) -> None:
    data = imaging.png_declaring(*size)
    loads.clear()
    assert refused(data, "back").message == f"The back photo {TOO_MANY}"
    assert loads == []


def test_a_png_of_exactly_16_mp_passes_the_header_check() -> None:
    # 4000 x 4000 = MAX_LOSSLESS_PIXELS: not "too many pixels"; it fails later only because this
    # PNG has no real pixel data.
    assert refused(imaging.png_declaring(4000, 4000)).message == f"The front photo {UNREADABLE}"


@pytest.mark.parametrize(
    ("size", "expected"), [((4000, 4000), (1600, 1600)), ((5120, 2880), (1600, 900))]
)
def test_a_real_16_mp_transparent_png_or_a_5k_screenshot_is_accepted(
    size: tuple[int, int], expected: tuple[int, int]
) -> None:
    result = process_id_card(imaging.png_rgba(*size), "front")
    assert (result.width, result.height) == expected


def test_a_webp_over_16_mp_is_refused_from_its_header(loads: list[tuple[int, int]]) -> None:
    out = io.BytesIO()
    Image.new("RGB", (4000, 4001), (9, 9, 9)).save(out, format="WEBP", lossless=True, method=0)
    loads.clear()
    assert refused(out.getvalue()).message == f"The front photo {TOO_MANY}"
    assert loads == []


def _not_too_many_pixels(data: bytes) -> None:
    """Passes the header's pixel check: accepted, or refused for some other reason."""
    try:
        process_id_card(data, "front")
    except ApiError as error:
        assert error.error_code == ErrorCode.INVALID_ID_CARD_FILE
        assert error.message != f"The front photo {TOO_MANY}"


@pytest.mark.parametrize("size", [(10_000, 5_000), (8064, 6048), (7071, 7071)])
def test_a_jpeg_keeps_the_50_mp_camera_cap(size: tuple[int, int]) -> None:
    _not_too_many_pixels(imaging.jpeg_declaring(*size))


@pytest.mark.parametrize("size", [(7100, 7100), (10_001, 5_000), (20_000, 6_000)])
def test_a_jpeg_over_50_mp_is_refused_from_its_header(
    size: tuple[int, int], loads: list[tuple[int, int]]
) -> None:
    data = imaging.jpeg_declaring(*size)
    loads.clear()
    assert refused(data).message == f"The front photo {TOO_MANY}"
    assert loads == []


def test_a_heic_without_transparency_keeps_the_camera_cap() -> None:
    _not_too_many_pixels(imaging.heic_declaring(8064, 6048))


def test_a_heic_with_transparency_gets_the_lossless_cap(loads: list[tuple[int, int]]) -> None:
    data = imaging.heic_declaring(4000, 4001, "RGBA")
    loads.clear()
    assert refused(data).message == f"The front photo {TOO_MANY}"
    assert loads == []


def test_the_same_heic_without_transparency_passes_the_header_check() -> None:
    _not_too_many_pixels(imaging.heic_declaring(4000, 4001))


# --- Decoding and shrinking -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("size", "expected"),
    [
        ((8064, 6048), (3200, 2400)),  # 48 MP, 4:3: decoded at 1/2 (4032 x 3024)
        ((6048, 8064), (2400, 3200)),
        ((6400, 4800), (3200, 2400)),
        ((7071, 7071), (3200, 3200)),
        ((12_000, 4_000), (3200, 1067)),
        ((6399, 4799), None),  # 1/2 would leave less than twice the output: decoded whole
        ((4032, 3024), None),
        ((800, 600), None),
    ],
)
def test_the_jpeg_draft_keeps_the_photo_shape(
    size: tuple[int, int], expected: tuple[int, int] | None
) -> None:
    assert id_card_images._draft_size(size) == expected


def test_a_48_mp_jpeg_is_decoded_at_half_size_and_shrunk_before_any_copy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    converted: list[tuple[int, int]] = []
    original = id_card_images._to_rgb

    def spy(image: Image.Image) -> Image.Image:
        converted.append(image.size)
        return original(image)

    monkeypatch.setattr(id_card_images, "_to_rgb", spy)
    decoded: list[tuple[int, int]] = []
    original_small = id_card_images._small_rgb

    def small_spy(image: Image.Image) -> Image.Image:
        decoded.append(image.size)
        return original_small(image)

    monkeypatch.setattr(id_card_images, "_small_rgb", small_spy)

    result = process_id_card(big_jpeg((8064, 6048)), "front")

    assert decoded == [(4032, 3024)]  # libjpeg's 1/2 scale, still over twice the output
    assert converted == [(1600, 1200)]  # converted only once small
    assert (result.width, result.height) == (1600, 1200)


@pytest.mark.parametrize(("orientation", "expected"), [(1, (1600, 1200)), (6, (1200, 1600))])
def test_a_48_mp_phone_jpeg_is_accepted_upright(
    orientation: int, expected: tuple[int, int]
) -> None:
    exif = Image.Exif()
    exif[0x0112] = orientation
    source = big_jpeg((8064, 6048), exif=exif)
    assert len(source) < 5 * 1024 * 1024

    result = process_id_card(source, "front")

    out = Image.open(io.BytesIO(result.webp))
    out.load()
    assert out.size == expected
    # imaging.gradient: red on the left, blue on the right. Orientation 6 turns it upright, so
    # the red half ends up on top.
    probe = (300, 100) if orientation == 6 else (100, 300)
    pixel = out.getpixel(probe)
    assert isinstance(pixel, tuple)
    assert pixel[0] > 150 > pixel[2]


def test_a_12_mp_heic_is_accepted() -> None:
    result = process_id_card(imaging.heic((4032, 3024)), "back")
    assert (result.width, result.height) == (1600, 1200)
    assert result.source_format == "heif"


@pytest.mark.parametrize("mode", ["RGBA", "LA", "P"])
def test_a_transparent_photo_is_flattened_once_at_full_size(mode: str) -> None:
    clear = Image.new("RGBA", (2000, 1000), (255, 0, 0, 0)).convert(mode)
    params: dict[str, object] = {"transparency": 0} if mode == "P" else {}
    out = io.BytesIO()
    clear.save(out, format="PNG", **params)

    result = process_id_card(out.getvalue(), "front")

    image = Image.open(io.BytesIO(result.webp))
    assert image.size == (MAX_LONG_EDGE, 800)
    pixel = image.convert("RGB").getpixel((800, 400))
    assert isinstance(pixel, tuple)
    assert all(channel >= 250 for channel in pixel)  # onto white


# --- Memory budgets, measured in a child process ----------------------------------------------

# VmHWM, not ru_maxrss: the kernel carries ru_maxrss over from the forking parent (here pytest,
# already hundreds of MB), while VmHWM starts again with the new program.
_CHILD = """
import json, sys
import anyio
from app.services.id_card_images import process_id_card_async

def peak_kib():
    with open("/proc/self/status") as status:
        return next(int(line.split()[1]) for line in status if line.startswith("VmHWM:"))

copies = int(sys.argv[1])
payloads = [open(path, "rb").read() for path in sys.argv[2:] for _ in range(copies)]
base = peak_kib()
outcomes = []

async def one(data):
    try:
        await process_id_card_async(data, "front")
        outcomes.append("ok")
    except Exception as error:
        outcomes.append(getattr(error, "message", type(error).__name__))

async def main():
    async with anyio.create_task_group() as group:
        for data in payloads:
            group.start_soon(one, data)

anyio.run(main)
print(json.dumps({"delta_mib": (peak_kib() - base) / 1024, "outcomes": outcomes}))
"""
needs_proc = pytest.mark.skipif(
    not Path("/proc/self/status").exists(), reason="reads the peak RSS from /proc (Linux, as CI)"
)


def _peak_above_idle(tmp_path: Path, copies: int, *files: bytes) -> tuple[float, list[str]]:
    """Run ``copies`` uploads of each file at once in a fresh interpreter; return how far its
    peak RSS rose above the idle process (MiB) and each upload's outcome."""
    paths = []
    for index, data in enumerate(files):
        path = tmp_path / f"in-{index}"
        path.write_bytes(data)
        paths.append(str(path))
    done = subprocess.run(  # noqa: S603 - our own interpreter and script, no shell
        [sys.executable, "-c", _CHILD, str(copies), *paths],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    report = json.loads(done.stdout.strip().splitlines()[-1])
    return float(report["delta_mib"]), list(report["outcomes"])


# The api runs in 1 GiB on Cloud Run and idles at about 100-150 MiB. One decode at a time must
# stay far enough below that to leave room for every other request in flight.
BUDGET_MIB = 400


@pytest.mark.slow
@needs_proc
def test_two_of_the_reported_pngs_at_once_cost_almost_nothing(tmp_path: Path) -> None:
    delta, outcomes = _peak_above_idle(tmp_path, 2, imaging.png_rgba(7000, 7000))
    assert outcomes == [f"The front photo {TOO_MANY}"] * 2
    assert delta < 40  # was about 620 MiB each, and two at once ran out of memory


@pytest.mark.slow
@needs_proc
def test_the_worst_allowed_png_alone_and_two_at_once_stay_within_budget(tmp_path: Path) -> None:
    worst = imaging.png_rgba(4000, 4000)  # 16 MP, transparent: flattened at full size
    alone, outcomes = _peak_above_idle(tmp_path, 1, worst)
    assert outcomes == ["ok"]
    together, outcomes = _peak_above_idle(tmp_path, 2, worst)
    assert outcomes == ["ok", "ok"]
    assert alone < 200  # a 24 MP one took about 370 MiB, and 740 MiB for two at once
    assert together < alone + 60  # one at a time: the second waits instead of decoding
    assert together < BUDGET_MIB


@pytest.mark.slow
@needs_proc
def test_two_48_mp_jpegs_at_once_stay_within_budget(tmp_path: Path) -> None:
    delta, outcomes = _peak_above_idle(tmp_path, 2, big_jpeg((8064, 6048)))
    assert outcomes == ["ok", "ok"]
    assert delta < 150  # was about 890 MiB: decoded whole, three copies each, two at once


@pytest.mark.slow
@needs_proc
def test_the_worst_allowed_webp_alone_and_two_at_once_stay_within_budget(tmp_path: Path) -> None:
    # libwebp's decoder keeps its own full-size canvas, so a WebP costs the most per pixel.
    out = io.BytesIO()
    Image.new("RGBA", (4000, 4000), (200, 30, 30, 128)).save(out, format="WEBP", lossless=True)
    alone, outcomes = _peak_above_idle(tmp_path, 1, out.getvalue())
    assert outcomes == ["ok"]
    together, outcomes = _peak_above_idle(tmp_path, 2, out.getvalue())
    assert outcomes == ["ok", "ok"]
    assert together < alone + 60
    assert together < BUDGET_MIB  # a 24 MP one took about 380 MiB, before and after the fix
