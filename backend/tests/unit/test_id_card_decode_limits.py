"""Bounds on one ID photo decode: time, memory and which image is decoded (25 Dec 2026).

An independent check of the S-01 fix found that with one decode slot per process a few hundred
bytes could still hold that slot for minutes (a progressive JPEG padded with thousands of empty
scans, IDPHOTO-0) or cost more memory than the budget (progressive and CMYK JPEGs keep a
full-size coefficient buffer that reduced-size decoding does not shrink, IDPHOTO-1; a HEIC that
is not 4:2:0, IDPHOTO-11), that a HEIC's hidden first image was decoded instead of the primary the
checks had seen (IDPHOTO-2), and that a tiny JPEG claiming a big frame cost a full-size decode
(IDPHOTO-12). Each test here failed before the fix.
"""

import io
import threading
import time
from collections.abc import AsyncIterator
from pathlib import Path

import anyio
import pytest
from PIL import Image

from app.api.v1 import me
from app.core.errors import ApiError, ErrorCode
from app.middleware.body_size import ONBOARDING_MAX_BODY_BYTES
from app.services import id_card_images
from app.services.id_card_images import (
    MAX_FILE_BYTES,
    MAX_IMAGE_PIXELS,
    MAX_JPEG_SCANS,
    MAX_LOSSLESS_PIXELS,
    MAX_OUTPUT_BYTES,
    process_id_card,
    process_id_card_async,
)
from tests import imaging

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
def loads(monkeypatch: pytest.MonkeyPatch) -> list[tuple[tuple[int, int], str]]:
    """The size and mode of every image whose pixels get decoded (``Image.load``)."""
    seen: list[tuple[tuple[int, int], str]] = []
    original = Image.Image.load

    def spy(self: Image.Image) -> object:
        seen.append((self.size, self.mode))
        return original(self)

    monkeypatch.setattr(Image.Image, "load", spy)
    return seen


def photo(size: tuple[int, int] = (800, 600), mode: str = "RGB", **params: object) -> bytes:
    return imaging.encode(size, "JPEG", mode, **params)


# --- IDPHOTO-0: scans ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("mode", "params", "scans"),
    [
        ("RGB", {}, 1),  # what phone cameras write
        ("RGB", {"progressive": True}, 10),  # libjpeg's own progressive script for colour
        ("RGB", {"progressive": True, "subsampling": 0}, 10),
        ("L", {"progressive": True}, 6),
        ("CMYK", {"progressive": True}, 18),  # the most libjpeg's script ever writes
        ("RGB", {"progressive": True, "optimize": True, "restart_marker_blocks": 4}, 10),
    ],
)
def test_common_encoders_stay_far_under_the_scan_limit_and_are_accepted(
    mode: str, params: dict[str, object], scans: int
) -> None:
    data = photo((800, 600), mode, **params)
    assert imaging.jpeg_scan_count(data) == scans
    assert scans * 5 < MAX_JPEG_SCANS
    result = process_id_card(data, "front")
    assert (result.width, result.height) == (800, 600)


def test_exactly_the_scan_limit_is_accepted_and_one_more_refused_before_decoding(
    loads: list[tuple[tuple[int, int], str]],
) -> None:
    source = photo(progressive=True)
    at_limit = imaging.jpeg_with_extra_scans(source, MAX_JPEG_SCANS - 10)
    assert imaging.jpeg_scan_count(at_limit) == MAX_JPEG_SCANS
    assert process_id_card(at_limit, "front").width == 800

    over = imaging.jpeg_with_extra_scans(source, MAX_JPEG_SCANS - 9)
    loads.clear()
    assert refused(over, "back").message == f"The back photo {UNREADABLE}"
    assert loads == []


@pytest.mark.parametrize("extra", [1_000, 3_000, 30_000])
def test_the_reported_scan_padded_jpeg_is_refused_at_once(
    extra: int, loads: list[tuple[tuple[int, int], str]]
) -> None:
    # The finding: a 16 x 16 progressive JPEG claiming a big frame, its last 11-byte scan repeated
    # thousands of times (33.5 KB for 3000), held the only decode slot for two minutes.
    data = imaging.jpeg_with_extra_scans(
        imaging.jpeg_declaring(4000, 3000, progressive=True), extra
    )
    assert len(data) < 5 * 1024 * 1024
    loads.clear()
    started = time.monotonic()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert loads == []
    assert time.monotonic() - started < 5  # the marker walk only; it was minutes


# --- IDPHOTO-0: waiting for the decode slot -----------------------------------------------------


@pytest.fixture
def short_wait(monkeypatch: pytest.MonkeyPatch) -> float:
    monkeypatch.setattr(id_card_images, "DECODE_WAIT_SECONDS", 0.2)
    return 0.2


@pytest.fixture
async def slot_taken() -> AsyncIterator[object]:
    """The decode slot held by someone else (as a running decode holds it)."""
    borrower = object()
    await id_card_images._LIMITER.acquire_on_behalf_of(borrower)
    try:
        yield borrower
    finally:
        id_card_images._LIMITER.release_on_behalf_of(borrower)


def _slot_is_free() -> bool:
    stats = id_card_images._LIMITER.statistics()
    return stats.borrowed_tokens == 0 and stats.tasks_waiting == 0


async def test_an_upload_that_waits_too_long_for_the_decode_slot_is_told_to_try_again(
    short_wait: float, slot_taken: object
) -> None:
    started = time.monotonic()
    with anyio.fail_after(5), pytest.raises(ApiError) as excinfo:  # it used to wait for ever
        await process_id_card_async(photo(), "back")
    waited = time.monotonic() - started

    assert excinfo.value.status_code == 503
    assert excinfo.value.error_code == ErrorCode.SERVICE_UNAVAILABLE
    assert excinfo.value.message == id_card_images.DECODE_BUSY_MESSAGE
    assert "try again" in excinfo.value.message.lower()
    assert short_wait <= waited < short_wait + 2
    stats = id_card_images._LIMITER.statistics()
    assert stats.borrowed_tokens == 1 and stats.tasks_waiting == 0  # only the holder


HOSTING_TIMEOUT_SECONDS = 60  # Firebase Hosting's limit for a request it sends to Cloud Run
# The longest one photo was measured to hold the decode slot, rounded up (module docstring).
WORST_DECODE_SECONDS = 5
# Receiving two 5 MB photos on a slow connection, writing them and the row lock.
REST_OF_THE_REQUEST_SECONDS = 15


async def test_the_default_wait_and_two_worst_decodes_fit_hostings_timeout() -> None:
    """Front and back each wait at most ``DECODE_WAIT_SECONDS`` for the slot, one after the other,
    and each is then decoded, all inside Hosting's 60 s. Postgres' 30 s idle-in-transaction limit
    is no bound: no transaction is open meanwhile (test_onboarding_transaction.py). The first
    version of this test allowed 20 s a side, past that limit before any decode."""
    wait = id_card_images.DECODE_WAIT_SECONDS
    assert wait >= 5  # long enough to queue behind one ordinary decode
    assert (
        2 * wait + 2 * WORST_DECODE_SECONDS + REST_OF_THE_REQUEST_SECONDS <= HOSTING_TIMEOUT_SECONDS
    )
    doc = " ".join((id_card_images.__doc__ or "").split())
    assert f"about {WORST_DECODE_SECONDS} s at worst" in doc


MIB = 1024 * 1024
INSTANCE_MEMORY = 1024 * MIB  # Cloud Run's --memory 1Gi (deploy/gcp/deploy.sh)
DECODE_BUDGET = 400 * MIB  # the one decode at a time (test_id_card_image_memory.py's BUDGET_MIB)
IDLE_PROCESS = 130 * MIB  # the app imported and created, measured on the test runner
# The other requests Cloud Run sends the instance at once (up to 80) and Python's heap growth.
ROOM_FOR_EVERYTHING_ELSE = 256 * MIB


def test_the_uploads_in_progress_and_one_decode_fit_the_instance_memory() -> None:
    """Each upload in progress holds at worst its body, spooled to /tmp (memory on Cloud Run) up
    to the body-size cap, both photos read into memory and their WebP copies. 80 uploads of
    9.3 MB at once (Cloud Run's concurrency) killed a 1 GiB instance on 25 Dec 2026."""
    per_upload = ONBOARDING_MAX_BODY_BYTES + 2 * (MAX_FILE_BYTES + 1) + 2 * MAX_OUTPUT_BYTES
    uploads = me.MAX_UPLOADS_IN_PROGRESS
    assert uploads >= 2  # one photo decoding while another upload is received
    worst = uploads * per_upload + DECODE_BUDGET + IDLE_PROCESS
    assert worst + ROOM_FOR_EVERYTHING_ELSE <= INSTANCE_MEMORY


# --- Round 2: the work of all the scans together ------------------------------------------------
# A refinement scan of 31 bytes makes libjpeg visit every block of its component again: a 16 MP
# photo padded to the 100-scan limit with copies of its last scan was accepted, and took about
# twice the photo's own time (2.2 s against 1.2 s on an idle runner).

MAX_JPEG_SCAN_BLOCKS = id_card_images.MAX_JPEG_SCAN_BLOCKS
BLOCKS_PER_CMYK_COMPONENT = 4000 * 4000 // 64  # 16 MP at 4:4:4: 250,000 blocks each


@pytest.fixture(scope="module")
def cmyk_16_mp() -> bytes:
    """The costliest progressive photo the caps allow: 16 MP, CMYK, 4:4:4, libjpeg's 18 scans."""
    return imaging.encode((4000, 4000), "JPEG", "CMYK", quality=70, progressive=True, subsampling=0)


def test_libjpegs_own_progressive_script_is_far_under_the_scan_work_budget(
    cmyk_16_mp: bytes,
) -> None:
    layout = id_card_images._jpeg_layout(cmyk_16_mp)
    assert layout.scan_blocks == 6 * 4 * BLOCKS_PER_CMYK_COMPONENT  # each block 6 times
    assert layout.readable
    assert layout.scan_blocks * 1.5 < MAX_JPEG_SCAN_BLOCKS


def test_exactly_the_scan_work_budget_passes_and_one_more_scan_does_not(cmyk_16_mp: bytes) -> None:
    room = MAX_JPEG_SCAN_BLOCKS - id_card_images._jpeg_layout(cmyk_16_mp).scan_blocks
    extra = room // BLOCKS_PER_CMYK_COMPONENT  # copies of the last, one-component scan
    at_budget = id_card_images._jpeg_layout(imaging.jpeg_with_extra_scans(cmyk_16_mp, extra))
    assert at_budget.scan_blocks == MAX_JPEG_SCAN_BLOCKS
    assert at_budget.readable
    over = id_card_images._jpeg_layout(imaging.jpeg_with_extra_scans(cmyk_16_mp, extra + 1))
    assert over.sound and not over.readable


def test_a_photo_padded_with_refinement_scans_is_refused_before_decoding(
    cmyk_16_mp: bytes, loads: list[tuple[tuple[int, int], str]]
) -> None:
    padded = imaging.jpeg_with_extra_scans(cmyk_16_mp, MAX_JPEG_SCANS - 18)
    assert imaging.jpeg_scan_count(padded) == MAX_JPEG_SCANS  # within the scan limit
    loads.clear()
    started = time.monotonic()
    assert refused(padded).message == f"The front photo {UNREADABLE}"
    assert loads == []
    assert time.monotonic() - started < 1  # the marker walk only; it was decoded and accepted


def test_a_small_photo_may_still_use_every_scan_the_limit_allows() -> None:
    data = imaging.jpeg_with_extra_scans(photo(progressive=True), MAX_JPEG_SCANS - 10)
    assert id_card_images._jpeg_layout(data).scan_blocks < MAX_JPEG_SCAN_BLOCKS // 10
    assert process_id_card(data, "front").width == 800


async def test_after_timeouts_the_slot_is_free_and_the_next_upload_is_decoded(
    short_wait: float,
) -> None:
    borrower = object()
    await id_card_images._LIMITER.acquire_on_behalf_of(borrower)
    try:
        for _ in range(3):
            with anyio.fail_after(5), pytest.raises(ApiError):
                await process_id_card_async(photo(), "front")
    finally:
        id_card_images._LIMITER.release_on_behalf_of(borrower)
    assert _slot_is_free()
    result = await process_id_card_async(photo(), "front")
    assert result.width == 800
    assert _slot_is_free()


async def test_a_waiter_gets_the_slot_as_soon_as_a_slow_decode_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(id_card_images, "DECODE_WAIT_SECONDS", 5.0)
    running = peak = 0
    lock = threading.Lock()
    real = id_card_images.process_id_card

    def slow(data: bytes, side: id_card_images.Side) -> id_card_images.ProcessedImage:
        nonlocal running, peak
        with lock:
            running += 1
            peak = max(peak, running)
        time.sleep(0.3)
        with lock:
            running -= 1
        return real(data, side)

    monkeypatch.setattr(id_card_images, "process_id_card", slow)
    results: list[int] = []

    async def one() -> None:
        results.append((await process_id_card_async(photo(), "front")).width)

    async with anyio.create_task_group() as group:
        for _ in range(3):
            group.start_soon(one)
    assert results == [800, 800, 800]
    assert peak == 1
    assert _slot_is_free()


async def test_a_cancelled_upload_keeps_the_slot_until_its_decode_really_ends(
    monkeypatch: pytest.MonkeyPatch, short_wait: float
) -> None:
    """A decode in a thread cannot be stopped, so its memory is in use until it returns: the slot
    must stay taken that long, or a second decode would run beside it."""
    finished = threading.Event()

    def slow(data: bytes, side: id_card_images.Side) -> object:
        time.sleep(0.6)
        finished.set()
        return object()

    monkeypatch.setattr(id_card_images, "process_id_card", slow)
    async with anyio.create_task_group() as group:
        group.start_soon(process_id_card_async, b"x", "front")
        await anyio.sleep(0.1)
        group.cancel_scope.cancel()
    # The cancelled call returned only once its thread had finished, holding the slot till then.
    assert finished.is_set()
    assert _slot_is_free()


async def test_a_decode_running_while_another_upload_is_cancelled_is_not_doubled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(id_card_images, "DECODE_WAIT_SECONDS", 0.3)
    release = threading.Event()

    def blocked(data: bytes, side: id_card_images.Side) -> object:
        release.wait(5)
        return object()

    monkeypatch.setattr(id_card_images, "process_id_card", blocked)
    async with anyio.create_task_group() as group:
        group.start_soon(process_id_card_async, b"x", "front")
        await anyio.sleep(0.05)
        # The slot is taken by the running decode: a second upload waits, then gives up.
        with anyio.fail_after(3), pytest.raises(ApiError) as excinfo:
            await process_id_card_async(b"y", "back")
        assert excinfo.value.status_code == 503
        release.set()
    assert _slot_is_free()


# --- IDPHOTO-1: memory of multi-scan JPEGs ------------------------------------------------------

MULTI_SCAN: dict[str, tuple[str, dict[str, object]]] = {
    "progressive-4:2:0": ("RGB", {"progressive": True}),
    "progressive-4:4:4": ("RGB", {"progressive": True, "subsampling": 0}),
    "progressive-grey": ("L", {"progressive": True}),
    "progressive-cmyk": ("CMYK", {"progressive": True}),
}


@pytest.mark.parametrize("layout", list(MULTI_SCAN))
@pytest.mark.parametrize("size", [(4000, 4001), (6399, 6399), (10_000, 5_000)])
def test_a_multi_scan_jpeg_over_16_mp_is_refused_from_its_header(
    layout: str, size: tuple[int, int], loads: list[tuple[tuple[int, int], str]]
) -> None:
    mode, params = MULTI_SCAN[layout]
    data = imaging.jpeg_declaring(*size, mode, **params)
    loads.clear()
    assert refused(data).message == f"The front photo {TOO_MANY}"
    assert loads == []


@pytest.mark.parametrize("layout", list(MULTI_SCAN))
def test_a_multi_scan_jpeg_of_exactly_16_mp_passes_the_header_check(layout: str) -> None:
    mode, params = MULTI_SCAN[layout]
    assert MAX_LOSSLESS_PIXELS == 4000 * 4000
    error = refused(imaging.jpeg_declaring(4000, 4000, mode, **params))
    assert error.message == f"The front photo {UNREADABLE}"  # no scan data, but not too many


def test_a_real_16_mp_progressive_photo_is_accepted() -> None:
    result = process_id_card(photo((4000, 4000), progressive=True, quality=60), "front")
    assert (result.width, result.height) == (1600, 1600)


@pytest.mark.parametrize("mode", ["RGB", "L", "CMYK"])
def test_a_one_scan_jpeg_keeps_the_50_mp_camera_cap_in_every_colour_mode(mode: str) -> None:
    assert MAX_IMAGE_PIXELS == 10_000 * 5_000
    error = refused(imaging.jpeg_declaring(10_000, 5_000, mode))
    assert error.message == f"The front photo {UNREADABLE}"  # no scan data, but not too many
    assert refused(imaging.jpeg_declaring(10_001, 5_000, mode)).message.endswith(TOO_MANY)


@pytest.mark.parametrize(
    ("marker", "name"), [(0xC9, "arithmetic"), (0xC3, "lossless"), (0xCA, "arithmetic-progressive")]
)
def test_a_jpeg_coded_in_a_way_no_camera_uses_is_refused_before_decoding(
    marker: int, name: str, loads: list[tuple[tuple[int, int], str]]
) -> None:
    """It used to get the 16 MP cap; round 3 (26 Dec 2026) found that an arithmetic-coded one at
    the scan-work limit still held the decode slot for 14 to 25 s (test_id_card_structure_round3).
    """
    data = imaging.jpeg_with_frame_marker(imaging.jpeg_declaring(4000, 4000), marker)
    loads.clear()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert loads == []


# --- IDPHOTO-12: a tiny JPEG claiming a big frame -----------------------------------------------


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(imaging.jpeg_declaring(2000, 1500), id="baseline-2000x1500"),
        pytest.param(imaging.jpeg_declaring(10_000, 5_000), id="baseline-50-mp"),
        pytest.param(imaging.jpeg_declaring(8064, 6048, "CMYK"), id="cmyk-48-mp"),
        pytest.param(imaging.jpeg_declaring(4000, 4000, progressive=True), id="progressive"),
        pytest.param(imaging.jpeg_declaring(4000, 4000, "L", progressive=True), id="grey"),
    ],
)
def test_a_tiny_jpeg_claiming_a_big_frame_is_refused_before_decoding(
    data: bytes, loads: list[tuple[tuple[int, int], str]]
) -> None:
    # The finding: a 652-byte file whose 16 x 16 scan was decoded into a grey 50 MP frame.
    assert len(data) < 1000
    loads.clear()
    assert refused(data).message == f"The front photo {UNREADABLE}"
    assert loads == []


@pytest.mark.parametrize(
    ("size", "mode", "params"),
    [
        ((8064, 6048), "RGB", {"optimize": True}),
        ((8064, 6048), "RGB", {"optimize": True, "subsampling": 0}),
        ((4000, 4000), "RGB", {"optimize": True, "progressive": True}),
        ((4000, 4000), "L", {"optimize": True, "progressive": True}),
        ((4000, 3000), "CMYK", {"optimize": True}),
        ((4000, 3000), "RGB", {"optimize": True, "restart_marker_blocks": 1}),
    ],
)
def test_the_smallest_possible_real_jpeg_still_passes_the_scan_size_check(
    size: tuple[int, int], mode: str, params: dict[str, object]
) -> None:
    """One flat colour with optimised Huffman tables is the least scan data a real photo can
    have (1 bit for each block's DC and 1 for its end of block): it must still be accepted."""
    out = io.BytesIO()
    Image.new(mode, size, (90, 90, 90, 0)[: len(mode)] if mode != "L" else 90).save(
        out, format="JPEG", quality=50, **params
    )
    result = process_id_card(out.getvalue(), "front")
    assert max(result.width, result.height) == 1600


# --- IDPHOTO-2: a HEIC whose first image is not the primary -------------------------------------


@pytest.mark.parametrize(
    "hidden",
    [
        pytest.param(((1200, 200), "RGB"), id="too-thin"),
        pytest.param(((12_100, 400), "RGB"), id="past-the-longest-side"),
        pytest.param(((4200, 4000), "RGBA"), id="transparent-over-16-mp"),
    ],
)
def test_only_the_primary_image_the_checks_saw_is_decoded(
    hidden: tuple[tuple[int, int], str], loads: list[tuple[tuple[int, int], str]]
) -> None:
    size, mode = hidden
    data = imaging.heic_with_hidden_first_image(
        Image.new(mode, size, (0, 200, 0, 255)[: len(mode)])
    )
    loads.clear()

    result = process_id_card(data, "front")

    assert (result.width, result.height) == (800, 600)
    assert [seen for seen, _ in loads if seen == size] == []
    out = Image.open(io.BytesIO(result.webp))
    pixel = out.convert("RGB").getpixel((400, 300))
    assert isinstance(pixel, tuple)
    assert pixel[0] > 150 > pixel[1]  # the primary's red, never the hidden green


# --- IDPHOTO-11: HEIC layouts -------------------------------------------------------------------


@pytest.mark.parametrize("chroma", [422, 444])
def test_a_heic_that_is_not_4_2_0_gets_the_16_mp_cap(
    chroma: int, loads: list[tuple[tuple[int, int], str]]
) -> None:
    data = imaging.heic_declaring(4000, 4001, chroma=chroma)
    loads.clear()
    assert refused(data).message == f"The front photo {TOO_MANY}"
    assert loads == []
    assert not refused(imaging.heic_declaring(4000, 4000, chroma=chroma)).message.endswith(TOO_MANY)


def test_a_4_2_0_heic_keeps_the_50_mp_camera_cap() -> None:
    assert not refused(imaging.heic_declaring(8064, 6048, chroma=420)).message.endswith(TOO_MANY)
    assert refused(imaging.heic_declaring(10_001, 5_000, chroma=420)).message.endswith(TOO_MANY)


@pytest.mark.slow
def test_a_tiled_heic_over_16_mp_as_iphones_write_it_is_accepted() -> None:
    # An iPhone stores a photo as a grid of 512 px tiles; libheif reports the tiles' 4:2:0 chroma
    # for the whole image, so it keeps the camera cap (x265 takes about 20 s to write this one).
    data = imaging.heic((4100, 4000), tile_size=512)
    assert MAX_LOSSLESS_PIXELS < 4100 * 4000
    result = process_id_card(data, "back")
    assert (result.width, result.height) == (1600, 1561)


# --- Breaking the marker walk (25 Dec 2026) -----------------------------------------------------
# Pillow reads every marker before the first scan in Python and keeps each APPn segment: 5 MB of
# empty APP15 segments took 20 s and 165 MiB, stray RSTn markers 12 s, with the slot held.


@pytest.fixture
def opened(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """How many times Pillow was asked to open a file."""
    calls: list[int] = []
    original = Image.open

    def spy(*args: object, **kwargs: object) -> Image.Image:
        calls.append(1)
        return original(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Image, "open", spy)
    return calls


def _after_soi(insert: bytes, source: bytes | None = None) -> bytes:
    source = source or photo()
    return source[:2] + insert + source[2:]


@pytest.mark.parametrize(
    ("name", "insert"),
    [
        ("empty-app-segments", b"\xff\xef\x00\x02" * (id_card_images.MAX_JPEG_MARKERS + 1)),
        ("stray-restart-markers", b"\xff\xd0" * (id_card_images.MAX_JPEG_MARKERS + 1)),
        ("fill-bytes", b"\xff" * (id_card_images.MAX_JPEG_SKIPPED_BYTES + 2) + b"\xfe\x00\x02"),
        ("junk-bytes", b"\xff\xfe\x00\x02" + b"\x00" * (id_card_images.MAX_JPEG_SKIPPED_BYTES + 1)),
    ],
)
def test_a_jpeg_padded_with_markers_or_junk_is_refused_before_pillow_reads_it(
    name: str, insert: bytes, opened: list[int]
) -> None:
    assert refused(_after_soi(insert)).message == f"The front photo {UNREADABLE}", name
    assert opened == []


@pytest.mark.parametrize(
    "insert",
    [
        pytest.param(b"\xff\xef\x00\x02" * 900, id="900-empty-segments"),
        pytest.param(b"\xff\xfe\x00\x02" + b"\x00" * 1000, id="some-junk"),
        pytest.param(b"\xff" * 1000 + b"\xfe\x00\x02", id="some-fill-bytes"),
    ],
)
def test_some_markers_or_junk_under_the_limits_are_still_accepted(insert: bytes) -> None:
    assert process_id_card(_after_soi(insert), "front").width == 800


@pytest.mark.parametrize(
    "unit", [b"\xff\xef\x00\x02", b"\xff\xd0", b"\xff", b"\x00"], ids=["app", "rst", "ff", "junk"]
)
def test_five_megabytes_of_markers_or_junk_are_refused_at_once(unit: bytes) -> None:
    lead = b"\xff\xfe\x00\x02" if unit == b"\x00" else b""
    data = _after_soi(lead + unit * ((5 * 1024 * 1024 - 60_000) // len(unit)))
    started = time.monotonic()
    refused(data)
    assert time.monotonic() - started < 2  # was 4 to 20 s with the decode slot held


def _segments(data: bytes) -> list[tuple[int, int]]:
    return [(pos, marker) for pos, marker in imaging._jpeg_segments(data)]


def _segment(data: bytes, wanted: int) -> bytes:
    [pos] = [pos for pos, marker in _segments(data) if marker == wanted]
    return data[pos : pos + 2 + int.from_bytes(data[pos + 2 : pos + 4], "big")]


def test_a_second_frame_header_is_refused() -> None:
    source = photo()
    sof = _segment(source, 0xC0)
    sos = source.index(b"\xff\xda")
    assert refused(source[:sos] + sof + source[sos:]).message.endswith(UNREADABLE)


def test_a_scan_before_the_frame_header_is_refused() -> None:
    source = photo()
    sof = _segment(source, 0xC0)
    without = source.replace(sof, b"")
    end = without.rindex(b"\xff\xd9")
    assert refused(without[:end] + sof + without[end:]).message.endswith(UNREADABLE)


def test_a_scan_of_a_component_the_frame_does_not_have_is_refused() -> None:
    source = bytearray(photo())
    sos = bytes(source).index(b"\xff\xda")
    source[sos + 5] = 9  # the first component id in the scan header
    assert refused(bytes(source)).message.endswith(UNREADABLE)


def test_one_scan_that_leaves_out_a_component_is_refused_before_decoding(
    loads: list[tuple[tuple[int, int], str]],
) -> None:
    """A colour frame whose only scan holds just its grey component: libjpeg keeps a full-size
    coefficient buffer for it, so it is not a camera layout, and it used to get the 16 MP cap.
    Since round 3 (26 Dec 2026) a component in no scan at all makes the file unreadable: libjpeg
    would decode the others as nothing, in false colours."""
    grey = photo(mode="L")
    sof = _segment(grey, 0xC0)
    components = sof[10:13] + bytes([2, 0x11, 0]) + bytes([3, 0x11, 0])
    colour_sof = b"\xff\xc0" + (8 + 3 * 3).to_bytes(2, "big") + sof[4:9] + b"\x03" + components
    data = grey.replace(sof, colour_sof)
    patched = bytearray(data)
    at = bytes(patched).index(colour_sof)
    patched[at + 5 : at + 9] = (4001).to_bytes(2, "big") + (4000).to_bytes(2, "big")
    loads.clear()
    assert refused(bytes(patched)).message == f"The front photo {UNREADABLE}"
    assert loads == []


def test_the_marker_walk_never_raises_on_random_bytes() -> None:
    import random

    rng = random.Random("jpeg-layout")  # noqa: S311 - seeded
    pieces = (b"\xff\xd9", b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00", b"\xff\xc0\x00\x0b\x08")
    for _ in range(3000):
        data = b"\xff\xd8" + rng.randbytes(rng.randrange(0, 64))
        for _ in range(rng.randrange(0, 6)):
            index = rng.randrange(len(data))
            data = data[:index] + rng.choice(pieces) + data[index:]
        layout = id_card_images._jpeg_layout(data)
        assert layout.readable in (True, False)
        assert layout.camera in (True, False)


# --- IDPHOTO-15: the documented order of shrinking and flattening -------------------------------


def test_the_documented_order_is_the_order_the_code_uses(monkeypatch: pytest.MonkeyPatch) -> None:
    flattened: list[tuple[int, int]] = []
    original = id_card_images._to_rgb

    def spy(image: Image.Image) -> Image.Image:
        flattened.append(image.size)
        return original(image)

    monkeypatch.setattr(id_card_images, "_to_rgb", spy)
    process_id_card(imaging.png_rgba(2000, 1000), "front")  # transparent: flattened, then shrunk
    process_id_card(photo((2000, 1000)), "front")  # a camera JPEG: shrunk, then flattened
    assert flattened == [(2000, 1000), (1600, 800)]

    doc = id_card_images.__doc__ or ""
    assert "is flattened at full size first and then shrunk" in doc
    assert "or CMYK is shrunk first and then flattened" in " ".join(doc.split())
    handover = Path(__file__).resolve().parents[3] / "handover" / "code-reference" / "backend.md"
    text = handover.read_text(encoding="utf-8")
    assert "a photo is shrunk before it is flattened or turned upright" not in text
    assert "is flattened at full size and then shrunk" in text
