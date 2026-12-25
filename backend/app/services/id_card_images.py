"""Validate and re-encode one uploaded ID card photo (ADR-006; security.md "ID card photos").

Nothing here touches the database or the disk. ``process_id_card`` takes the bytes a student sent
and returns a clean WebP made from the decoded **pixels only**: the original bytes, EXIF/GPS, XMP
and ICC profiles are never carried over, so a malformed or malicious file is neutralised and no
location data is stored.

The checks, in order, each failing with ``400 INVALID_ID_CARD_FILE``, a message naming the side and
``details={"side": side}`` (so the page marks only that photo):

1. not empty and at most 5 MiB (measured on the bytes received);
2. the type is found from the **magic bytes** (JPEG, PNG, WebP, HEIC/HEIF), never from the file
   name or the client's ``Content-Type``;
3. a JPEG's markers are walked once (``_jpeg_layout``) and one with over ``MAX_JPEG_SCANS``
   (100) scans, ``MAX_JPEG_MARKERS`` markers or ``MAX_JPEG_SKIPPED_BYTES`` of fill and junk is
   refused at once, before Pillow reads those markers itself (IDPHOTO-0);
4. Pillow opens it as that same format (decoders for other formats are not even tried);
5. the header size is within the pixel cap and ``MAX_SIDE_PIXELS`` **before** any pixel is
   decoded (decompression bombs), and Pillow's ``DecompressionBombWarning`` is an error; the short
   side is at least ``MIN_SHORT_SIDE_PIXELS`` (400 px): a smaller photo of a card can't be read.
   The cap is ``MAX_IMAGE_PIXELS`` (50 MP, a 48 MP phone photo) only for a photo laid out the way
   cameras write it (``_camera_layout``): a JPEG with one baseline scan, or a 4:2:0 (or grey) HEIC
   of at most 10 bits, without transparency. Everything else gets ``MAX_LOSSLESS_PIXELS`` (16 MP, a
   5K screen's screenshot): PNG, WebP and any photo with transparency (decoded and flattened at
   full size), a progressive or other multi-scan JPEG (libjpeg keeps a full-size coefficient
   buffer that reduced-size decoding does not shrink, IDPHOTO-1) and a 4:2:2, 4:4:4 or 12-bit
   HEIC (IDPHOTO-11);
6. the file is complete, checked from its structure rather than trusting the decoder (Pillow's
   process-wide ``LOAD_TRUNCATED_IMAGES`` would fill a cut JPEG with grey and accept a cut PNG or
   HEIC): a JPEG's segments and scans lead to its ``FF D9`` end (an EXIF thumbnail is skipped; data
   phones append after the end is allowed) and no scan has less data than its blocks need (at
   least 2 bits a block in a baseline scan, 1 in a progressive DC scan), every PNG chunk is whole
   with a correct CRC up to ``IEND``, and a HEIC's top-level boxes up to ``meta`` and ``mdat`` fit
   in the file (libwebp refuses a cut WebP itself); then it decodes completely. The scan check
   catches a scan cut well short, such as a 16 x 16 picture whose header claims 50 MP; a JPEG cut
   only a little and given a new ``FF D9`` still passes, and libjpeg paints its missing bottom
   grey (it only warns, and Pillow hides the warning; IDPHOTO-12): staff see that and reject it;
7. only the image the checks saw is decoded: the first frame of an animated PNG or WebP, the
   primary image of a HEIC (IDPHOTO-2);
8. it is shrunk to at most 1600 px on the long edge (never enlarged) and flattened to RGB: a JPEG
   or HEIC in L, RGB or CMYK is shrunk first and then flattened, any other photo (transparency,
   a palette, 16 bits) is flattened at full size first and then shrunk (resizing a transparent
   photo first makes a full-size premultiplied copy: 95 MiB above the decoded 16 MP PNG against
   61, and a palette would be resized nearest-neighbour; IDPHOTO-15); then it is turned upright
   from its EXIF orientation, copied into a fresh image and saved as WebP;
9. the output decodes again and is at most 1 MB.

Memory (S-01, 25 Dec 2026: a 200 KB, 49 MP semi-transparent PNG took 750 MB, and two 48 MP phone
photos at once over 900 MB, of the api's 1 GiB): a large JPEG is decoded by libjpeg at 1/2, 1/4
or 1/8 size, never below twice the output; a JPEG or HEIC is shrunk in its decoded mode before
any other copy is made, which frees the full-size pixels at once; only the lossless and
transparent photos (16 MP at most) are flattened at full size, straight into one new RGB image.
Decoding runs **one photo at a time per process**: the api has one vCPU, so a second decode at
once gains no speed and only doubles the memory. Every accepted photo stays under the 400 MiB
budget ``tests/unit/test_id_card_image_memory.py`` enforces. Measured peaks above the idle
process: a 48 MP phone JPEG about 75 MiB; the costliest one-scan JPEG, 41 MP and just too small
for a 1/2 decode, about 205 MiB; the costliest progressive one (16 MP, CMYK 4:4:4) about 185 MiB;
a 48 MP 4:2:0 HEIC about 340 MiB (360 at 10 bits: libheif's buffer plus Pillow's copy); a 16 MP
4:4:4 10-bit transparent HEIC about 310 MiB; a 16 MP transparent WebP about 255 MiB; two uploads
at once add under 30 MiB. Before IDPHOTO-1 and -11, a 704-byte progressive CMYK JPEG cost about
470 MiB and a 48 MP 4:4:4 HEIC about 434, both accepted. One exception is left: a HEIC whose
header says 4:2:0 and 8 bits while its picture data is 4:4:4 and 10 bits is decoded before
libheif notices and refuses it, at about 12 MiB per MP (under 600 MiB at 50 MP).

``process_id_card`` is CPU-bound: ``process_id_card_async`` runs it in a worker thread, one at a
time per process, so concurrent uploads can neither exhaust memory nor block the event loop. A
decode is bounded by the caps and the scan limit (a few seconds at worst); an upload that waits
over ``DECODE_WAIT_SECONDS`` for the slot is told to try again (``503 SERVICE_UNAVAILABLE``) rather
than queueing behind a slow one (IDPHOTO-0).
"""

import io
import logging
import math
import re
import threading
import warnings
import zlib
from dataclasses import dataclass
from typing import Final, Literal

import anyio
import anyio.to_thread
import pillow_heif
from PIL import ExifTags, Image, ImageCms, features

from app.core.errors import ApiError, ErrorCode

logger = logging.getLogger(__name__)

Side = Literal["front", "back"]

MAX_FILE_BYTES: Final = 5 * 1024 * 1024
# A photo laid out the way cameras write it (``_camera_layout``): a 48 MP phone photo (8064 x 6048)
# fits.
MAX_IMAGE_PIXELS: Final = 50_000_000
# Everything else (S-01, IDPHOTO-1 and -11): PNG, WebP, any photo with transparency, a JPEG with
# more than one scan (progressive) and a HEIC that is not 4:2:0 or has over 10 bits. None of these
# is how a phone camera writes a photo, and each costs far more memory per pixel: decoded and
# flattened at full size, or (a progressive JPEG) libjpeg's full-size coefficient buffer, which
# reduced-size decoding does not shrink. 16 MP still takes a 5K display's screenshot (5120 x 2880).
MAX_LOSSLESS_PIXELS: Final = 16_000_000
# Scans in one JPEG (IDPHOTO-0): libjpeg walks every block of the frame once per scan, so a few
# bytes per extra scan bought seconds of decoding each. libjpeg's own progressive script writes
# 10 scans for a colour photo (6 for grey, 18 for CMYK), mozjpeg and Photoshop fewer or about as
# many, a camera 1.
MAX_JPEG_SCANS: Final = 100
# Markers outside the scans (segments, and stray RSTn) and bytes skipped between them (fill bytes
# and junk). Pillow reads each one in Python before libjpeg starts, keeping every APPn segment in
# memory: 5 MB of empty APP15 segments took 20 s and 165 MiB, stray RSTn markers 12 s. A real
# photo has a few dozen markers (a few hundred for a progressive one with a table per scan, or an
# ICC profile split over many APP2 segments) and no junk.
MAX_JPEG_MARKERS: Final = 1000
MAX_JPEG_SKIPPED_BYTES: Final = 65_536
# JPEG frames whose decoding is bounded the way a camera photo's is (SOF0 baseline and SOF1
# extended, Huffman-coded, sequential); with exactly one scan they get the camera cap.
_CAMERA_JPEG_FRAMES: Final = frozenset({0xC0, 0xC1})
# HEIC chroma (pillow-heif's ``info["chroma"]``) that phones write; anything else, or more than
# 10 bits, gets the lower cap (a 4:4:4 one costs about 9 MiB per MP, 10-bit 4:4:4 about 15).
_CAMERA_HEIF_CHROMA: Final = frozenset({420})
_CAMERA_HEIF_MAX_BITS: Final = 10
MAX_SIDE_PIXELS: Final = 12_000
# The shortest side we accept: a card photographed smaller than this can't be read by staff.
MIN_SHORT_SIDE_PIXELS: Final = 400
MAX_LONG_EDGE: Final = 1600
MAX_OUTPUT_BYTES: Final = 1_000_000
WEBP_QUALITIES: Final = (80, 65, 50)
WEBP_METHOD: Final = 4
# Decoding is the step that needs memory, and the api has one vCPU: one photo at a time per
# process, so two uploads at once never hold two full-size decodes (S-01).
MAX_CONCURRENT_DECODES: Final = 1
# How long an upload waits for that slot before it is told to try again (IDPHOTO-0): front and
# back each wait at most this long, inside Firebase Hosting's 60 s for a Cloud Run request. The
# browser sends most photos at 2000 px or less, which decode in well under a second.
DECODE_WAIT_SECONDS: Final = 15.0
DECODE_BUSY_MESSAGE: Final = (
    "We're checking other students' photos right now. Please try again in a minute."
)
# Modes a decoded JPEG or HEIC is shrunk in as it is. Anything else (transparency, a palette,
# 16-bit grey) is flattened to RGB or L at full size first, so it gets the lower pixel cap.
_SHRINKABLE_MODES: Final = frozenset({"L", "RGB", "CMYK"})
# EXIF orientation -> the transpose that makes the photo upright (as ImageOps.exif_transpose).
_UPRIGHT: Final = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}

ACCEPTED_TYPES: Final = "Please send a JPEG, PNG, WebP or HEIC photo."
HEIF_BRANDS: Final = frozenset(
    {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"}
)
# Pillow format names we are willing to decode; pillow-heif registers "HEIF" (and "AVIF", which
# is deliberately left out).
_PILLOW_FORMATS: Final = {"jpeg": "JPEG", "png": "PNG", "webp": "WEBP", "heif": "HEIF"}

# One limiter for the process: the bound on concurrent decodes/encodes.
_LIMITER: Final = anyio.CapacityLimiter(MAX_CONCURRENT_DECODES)
# warnings.catch_warnings() edits process-wide state, so only one thread at a time may use it.
_WARNINGS_LOCK: Final = threading.Lock()
# Inside a JPEG scan, the next marker: an FF not followed by 00 (stuffing), D0-D7 (RSTn) or another
# FF (a fill byte; the last FF of a run is the marker's).
_NEXT_JPEG_MARKER: Final = re.compile(rb"\xff(?=[^\x00\xd0-\xd7\xff])")
_FILL_BYTES: Final = re.compile(rb"\xff+")


def configure_pillow() -> None:
    """Set the decompression-bomb limit and register the HEIC/HEIF opener (idempotent)."""
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    # Pillow's DEBUG output quotes EXIF tag values (GPS, names); never let it reach the logs.
    logging.getLogger("PIL").setLevel(logging.WARNING)
    pillow_heif.register_heif_opener()


def check_image_support() -> None:
    """Startup assertion: WebP encoding works and the HEIF opener is registered.

    Raises ``RuntimeError`` so the API refuses to start with a broken image stack.
    """
    configure_pillow()
    if not features.check("webp"):
        raise RuntimeError("Pillow was built without WebP support.")
    if "HEIF" not in Image.OPEN:
        raise RuntimeError("The HEIC/HEIF opener (pillow-heif) is not registered.")


configure_pillow()


@dataclass(frozen=True, slots=True)
class ProcessedImage:
    """A re-encoded photo: the WebP bytes and what to log (never the content)."""

    webp: bytes
    width: int
    height: int
    source_format: str
    input_bytes: int


def _invalid(side: Side, message: str) -> ApiError:
    return ApiError(400, ErrorCode.INVALID_ID_CARD_FILE, message, details={"side": side})


def _name(side: Side) -> str:
    return f"The {side} photo"


def _unreadable(side: Side) -> ApiError:
    return _invalid(side, f"{_name(side)} could not be read. Please send another photo.")


def sniff_format(data: bytes) -> Literal["jpeg", "png", "webp", "heif"] | None:
    """The image type from the leading magic bytes, or ``None`` if it is none of the four.

    JPEG ``FF D8 FF``; PNG ``89 50 4E 47 0D 0A 1A 0A``; WebP ``RIFF....WEBP``; HEIC/HEIF an
    ISO-BMFF ``ftyp`` box whose major or compatible brand is one of ``HEIF_BRANDS``.
    """
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if len(data) >= 16 and data[4:8] == b"ftyp":
        box_size = int.from_bytes(data[:4], "big")
        # A box size below 16 or past the data is malformed; clamp to what we have for the brands.
        end = min(len(data), box_size) if box_size >= 16 else 0
        brands = {data[8:12]} | {data[i : i + 4] for i in range(16, end - 3, 4)}
        if brands & HEIF_BRANDS:
            return "heif"
    return None


def _shrinkable(image: Image.Image) -> bool:
    """True when the decoded image can be shrunk as it is (no transparency, no palette)."""
    return image.mode in _SHRINKABLE_MODES and "transparency" not in image.info


@dataclass(frozen=True, slots=True)
class _JpegLayout:
    """What a JPEG's markers say, read without decoding a pixel (``_jpeg_layout``)."""

    # Its segments and scans lead to its end marker (EOI, ``FF D9``).
    ends: bool = False
    # Exactly one frame header (SOFn) before the first scan, and every scan's components in it.
    well_formed: bool = False
    # The frame header's marker: 0xC0 baseline, 0xC1 extended, 0xC2 progressive, ...
    frame: int = 0
    scans: int = 0
    # The first scan holds every component of the frame (a camera's single interleaved scan).
    first_scan_has_every_component: bool = False
    # A scan has less data than its blocks need, so it was cut short (IDPHOTO-12).
    short_scan: bool = False
    # Over ``MAX_JPEG_SCANS``, ``MAX_JPEG_MARKERS`` or ``MAX_JPEG_SKIPPED_BYTES``: refused before
    # Pillow reads the markers itself (the walk stops there).
    excessive: bool = False

    @property
    def readable(self) -> bool:
        return (
            self.ends
            and self.well_formed
            and self.scans >= 1
            and not self.short_scan
            and not self.excessive
        )

    @property
    def camera(self) -> bool:
        """One interleaved, Huffman-coded sequential scan: what cameras and phones write, and
        what libjpeg decodes one row at a time, at reduced size, with no full-size buffer."""
        return (
            self.frame in _CAMERA_JPEG_FRAMES
            and self.scans == 1
            and self.first_scan_has_every_component
        )


# Frame headers (SOFn): C0-CF except DHT (C4), JPG (C8) and DAC (CC).
_JPEG_FRAMES: Final = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}


def _blocks(width: int, height: int, sampling: tuple[int, int], most: tuple[int, int]) -> int:
    """8 x 8 blocks of one component, without the MCU padding (so a lower bound)."""
    columns = math.ceil(math.ceil(width * sampling[0] / most[0]) / 8)
    rows = math.ceil(math.ceil(height * sampling[1] / most[1]) / 8)
    return columns * rows


def _jpeg_layout(data: bytes) -> _JpegLayout:
    """Walk a JPEG's markers from SOI to EOI and describe it (never raises).

    A segment with a length is skipped whole, so the ``FF D9`` of an EXIF thumbnail inside APP1
    does not count; after each start of scan (SOS) the entropy-coded data is skipped up to the next
    marker (``FF 00`` stuffing and ``RSTn`` belong to the data). Fill bytes (``FF FF``) and stray
    bytes between segments are passed over, as libjpeg does. Anything after EOI (a phone's
    trailer, a second MPF picture) is ignored. The walk stops as soon as the file is
    ``excessive`` (too many scans, markers or skipped bytes).

    Each scan's data is also measured against the least its blocks can take: in a sequential
    Huffman scan every block costs at least 2 bits (its DC code and one AC code, each at least
    1 bit), in a progressive DC scan at least 1 bit. Less data means the scan was cut short (a
    file cut and given a new ``FF D9``, or a 16 x 16 picture claiming a 50 MP frame), which libjpeg
    would quietly fill with grey. Progressive AC scans (whose end-of-band runs can cover thousands
    of blocks in a few bits), arithmetic-coded and lossless scans have no such bound.
    """
    end = len(data)
    pos = 2  # after SOI, which sniff_format has seen
    frame = 0
    width = height = 0
    components: dict[int, tuple[int, int]] = {}
    most = (1, 1)
    scans = markers = skipped = 0
    first_full = False
    short = False

    def layout(*, ends: bool, well_formed: bool = True, excessive: bool = False) -> _JpegLayout:
        return _JpegLayout(
            ends=ends,
            well_formed=well_formed and frame != 0,
            frame=frame,
            scans=scans,
            first_scan_has_every_component=first_full,
            short_scan=short,
            excessive=excessive,
        )

    while pos < end:
        if skipped > MAX_JPEG_SKIPPED_BYTES or markers > MAX_JPEG_MARKERS:
            return layout(ends=False, excessive=True)
        if data[pos] != 0xFF:  # junk between segments
            found_ff = data.find(b"\xff", pos)
            if found_ff < 0:
                return layout(ends=False)
            skipped += found_ff - pos
            pos = found_ff
            continue
        if pos + 1 >= end:
            return layout(ends=False)
        marker = data[pos + 1]
        if marker == 0xD9:
            return layout(ends=True)
        if marker == 0xFF:  # fill bytes before the marker: the last FF of the run is its own
            run = _FILL_BYTES.match(data, pos)
            run_end = run.end() if run else pos + 2
            skipped += run_end - 1 - pos
            pos = run_end - 1
            continue
        markers += 1
        if marker in (0x00, 0x01) or 0xD0 <= marker <= 0xD8:  # no length: stuffing, TEM, RSTn, SOI
            pos += 2
            continue
        if pos + 4 > end:
            return layout(ends=False)
        length = int.from_bytes(data[pos + 2 : pos + 4], "big")
        if length < 2 or pos + 2 + length > end:
            return layout(ends=False)
        body = data[pos + 4 : pos + 2 + length]
        pos += 2 + length
        if marker in _JPEG_FRAMES:
            count = body[5] if len(body) >= 6 else 0
            if frame or count == 0 or len(body) < 6 + 3 * count:
                return layout(ends=False, well_formed=False)
            frame = marker
            height = int.from_bytes(body[1:3], "big")
            width = int.from_bytes(body[3:5], "big")
            for index in range(count):
                packed = body[7 + 3 * index]
                components[body[6 + 3 * index]] = (max(1, packed >> 4), max(1, packed & 0x0F))
            most = (max(h for h, _ in components.values()), max(v for _, v in components.values()))
        elif marker == 0xDA:  # SOS: its components, then the entropy-coded data
            scans += 1
            if scans > MAX_JPEG_SCANS:
                return layout(ends=False, excessive=True)
            count = body[0] if body else 0
            ids = [body[1 + 2 * index] for index in range(count) if 2 + 2 * index < len(body)]
            if not frame or count == 0 or len(ids) != count or not set(ids) <= set(components):
                return layout(ends=False, well_formed=False)
            if scans == 1:
                first_full = set(ids) == set(components)
            spectral_start = body[1 + 2 * count] if len(body) > 1 + 2 * count else 0
            found = _NEXT_JPEG_MARKER.search(data, pos)
            if found is None:
                return layout(ends=False)
            if frame in _CAMERA_JPEG_FRAMES:
                bits_per_block = 2
            elif frame == 0xC2 and spectral_start == 0:  # progressive, DC
                bits_per_block = 1
            else:
                bits_per_block = 0
            blocks = sum(_blocks(width, height, components[i], most) for i in set(ids))
            if (found.start() - pos) * 8 < bits_per_block * blocks:
                short = True
            pos = found.start()
    return layout(ends=False)


def _jpeg_is_complete(data: bytes) -> bool:
    """True when the JPEG reaches its end marker in one piece and can be decoded as it stands
    (``_jpeg_layout``)."""
    return _jpeg_layout(data).readable


def _camera_layout(kind: str, image: Image.Image, jpeg: _JpegLayout | None) -> bool:
    """True for a photo laid out the way cameras write it, from the header alone: a one-scan
    baseline JPEG, or a 4:2:0 (or grey) HEIC of at most 10 bits, either without transparency."""
    if not _shrinkable(image):
        return False
    if kind == "jpeg":
        return jpeg is not None and jpeg.camera
    if kind == "heif":
        bits = image.info.get("bit_depth", 8)
        chroma_ok = image.mode == "L" or image.info.get("chroma") in _CAMERA_HEIF_CHROMA
        return chroma_ok and isinstance(bits, int) and bits <= _CAMERA_HEIF_MAX_BITS
    return False


def _pixel_cap(kind: str, image: Image.Image, jpeg: _JpegLayout | None = None) -> int:
    """The most pixels allowed, from the header alone (mode and transparency are known by then).

    Only a photo laid out the way cameras write it (``_camera_layout``) gets the 50 MP camera cap;
    PNG, WebP, a photo that must be flattened at full size, a progressive JPEG and any other HEIC
    get ``MAX_LOSSLESS_PIXELS``.
    """
    if _camera_layout(kind, image, jpeg):
        return MAX_IMAGE_PIXELS
    return MAX_LOSSLESS_PIXELS


def _open(data: bytes, expected: str, side: Side, jpeg: _JpegLayout | None = None) -> Image.Image:
    """Open ``data`` as ``expected`` and enforce the pixel limits from the header alone."""
    try:
        with _WARNINGS_LOCK, warnings.catch_warnings():
            # Pillow only raises above 2x MAX_IMAGE_PIXELS; between 1x and 2x it warns.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(data), formats=[_PILLOW_FORMATS[expected]])
    except (Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise _invalid(
            side, f"{_name(side)} has too many pixels. Please use a smaller photo."
        ) from None
    except Exception:
        raise _unreadable(side) from None
    width, height = image.size
    if (
        width < 1
        or height < 1
        or width * height > _pixel_cap(expected, image, jpeg)
        or max(width, height) > MAX_SIDE_PIXELS
    ):
        image.close()
        raise _invalid(side, f"{_name(side)} has too many pixels. Please use a smaller photo.")
    if min(width, height) < MIN_SHORT_SIDE_PIXELS:
        image.close()
        raise _invalid(
            side,
            f"{_name(side)} is too small to read. "
            "Take it again with your phone camera, close to the card.",
        )
    return image


def _png_is_complete(data: bytes) -> bool:
    """True when every PNG chunk is whole and its CRC is correct, up to and including ``IEND``.

    Bytes after ``IEND`` are ignored (they never reach the output).
    """
    view = memoryview(data)
    end = len(data)
    pos = 8  # after the signature
    while pos + 12 <= end:
        length = int.from_bytes(view[pos : pos + 4], "big")
        chunk_end = pos + 12 + length
        if length > 0x7FFF_FFFF or chunk_end > end:
            return False
        crc = int.from_bytes(view[chunk_end - 4 : chunk_end], "big")
        if zlib.crc32(view[pos + 4 : chunk_end - 4]) != crc:
            return False
        if data[pos + 4 : pos + 8] == b"IEND":
            return True
        pos = chunk_end
    return False


def _heif_is_complete(data: bytes) -> bool:
    """True when the top-level ISO-BMFF boxes up to ``meta`` and ``mdat`` all fit in the file.

    A cut file leaves its last box (usually ``mdat``, the pixels) shorter than its declared size.
    Anything after both boxes is ignored, like data after a JPEG's end. A box declared to run to
    the end of the file (size 0) cannot be checked and is left to the decoder.
    """
    end = len(data)
    pos = 0
    seen: set[bytes] = set()
    while pos + 8 <= end:
        size = int.from_bytes(data[pos : pos + 4], "big")
        kind = data[pos + 4 : pos + 8]
        header = 8
        if size == 1:  # a 64-bit size follows the type
            if pos + 16 > end:
                return False
            size = int.from_bytes(data[pos + 8 : pos + 16], "big")
            header = 16
        elif size == 0:
            return True
        if size < header or pos + size > end:
            return False
        if kind in (b"meta", b"mdat"):
            seen.add(kind)
            if len(seen) == 2:
                return True
        pos += size
    return pos == end and b"meta" in seen


_COMPLETENESS_CHECKS: Final = {
    "jpeg": _jpeg_is_complete,
    "png": _png_is_complete,
    "heif": _heif_is_complete,
}


def _to_rgb(image: Image.Image) -> Image.Image:
    """Flatten transparency onto white and convert any mode (CMYK, palette, 16-bit) to RGB.

    Always a new image. Transparency is pasted straight into one new RGB image (no RGBA copies),
    because this runs at full size on the lossless and transparent photos.
    """
    icc = image.info.get("icc_profile")
    if icc and image.mode in ("RGB", "CMYK"):
        try:
            source = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            image = ImageCms.profileToProfile(
                image, source, ImageCms.createProfile("sRGB"), outputMode="RGB"
            )  # type: ignore[assignment]
        except Exception:
            logger.debug("Ignored an unusable embedded colour profile")
    if image.mode in ("I;16", "I;16L", "I;16B", "I"):
        image = image.point(lambda value: value / 256).convert("L")
    if image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info:
        rgba = image if image.mode == "RGBA" else image.convert("RGBA")
        flat = Image.new("RGB", rgba.size, (255, 255, 255))
        flat.paste(rgba, (0, 0), rgba)  # the alpha band is the mask: onto opaque white
        return flat
    return image.convert("RGB")


def _draft_size(size: tuple[int, int]) -> tuple[int, int] | None:
    """What to ask libjpeg for: the photo's own shape, its long edge twice the output's.

    libjpeg then decodes at 1/2, 1/4 or 1/8 size whenever that still leaves at least twice the
    pixels we keep (no visible loss at 1600 px). ``draft`` reduces only while *both* sides stay
    at or above the request, so a square request would not reduce a 4:3 photo at all (a 48 MP
    photo used to decode whole). ``None`` when the photo is too small to reduce.
    """
    width, height = size
    target = 2 * MAX_LONG_EDGE
    long_edge = max(width, height)
    if long_edge < 2 * target:
        return None
    scale = target / long_edge
    return max(1, math.ceil(width * scale)), max(1, math.ceil(height * scale))


def _upright_method(image: Image.Image) -> Image.Transpose | None:
    """The transpose that makes the photo upright, read before any pixel or metadata is dropped
    (EXIF, or XMP, orientation; as ``ImageOps.exif_transpose``)."""
    return _UPRIGHT.get(image.getexif().get(ExifTags.Base.Orientation, 1))


def _small_rgb(image: Image.Image) -> Image.Image:
    """A new RGB image at most ``MAX_LONG_EDGE`` on its long edge (never enlarged).

    A JPEG or HEIC (L, RGB, CMYK) is shrunk in its decoded mode first, which frees its full-size
    pixels at once, and only the small image is converted. Any other photo (16 MP at most) is
    flattened to one full-size RGB image, its decoded pixels are freed, then it is shrunk.
    """
    box = (MAX_LONG_EDGE, MAX_LONG_EDGE)
    if _shrinkable(image):
        image.thumbnail(box, Image.Resampling.LANCZOS)  # in place: the full size is released
        return _to_rgb(image)
    rgb = _to_rgb(image)
    image.close()  # the decoded pixels; ``rgb`` is a separate image
    rgb.thumbnail(box, Image.Resampling.LANCZOS)
    return rgb


def _encode(image: Image.Image, side: Side) -> bytes:
    """Save ``image`` as WebP without any metadata, retrying at lower quality if over 1 MB."""
    for quality in WEBP_QUALITIES:
        out = io.BytesIO()
        # No exif=, icc_profile= or xmp=: nothing but pixels is written.
        image.save(out, format="WEBP", quality=quality, method=WEBP_METHOD)
        if out.tell() <= MAX_OUTPUT_BYTES:
            return out.getvalue()
    raise _invalid(side, f"{_name(side)} is too detailed to store. Please use another photo.")


def _verify_output(webp: bytes, size: tuple[int, int], side: Side) -> None:
    """The output must decode, as WebP, at the size we encoded."""
    try:
        with Image.open(io.BytesIO(webp), formats=["WEBP"]) as check:
            check.load()
            ok = check.size == size and check.format == "WEBP"
    except Exception:
        ok = False
    if not ok:
        raise _invalid(side, f"{_name(side)} could not be processed. Please send another photo.")


def process_id_card(data: bytes, side: Side) -> ProcessedImage:
    """Validate ``data`` and return it re-encoded as a clean WebP (see the module docstring).

    Raises ``ApiError(400, INVALID_ID_CARD_FILE)`` naming ``side`` for every refusal. Blocking and
    CPU-bound; use ``process_id_card_async`` from request handlers.
    """
    if not data:
        raise _invalid(side, f"{_name(side)} is empty. Please choose a photo.")
    if len(data) > MAX_FILE_BYTES:
        raise _invalid(side, f"{_name(side)} is too big. Please use a photo under 5 MB.")
    kind = sniff_format(data)
    if kind is None:
        raise _invalid(side, f"{_name(side)} isn't a photo we can read. {ACCEPTED_TYPES}")
    if kind == "heif":
        # The browser converts HEIC first; reaching the server means that conversion failed.
        brand = data[8:12].decode("ascii", errors="replace")
        logger.info("Converting a HEIC/HEIF ID card photo on the server", extra={"brand": brand})

    # A JPEG's markers are read once, before anything is decoded: its layout sets the pixel cap,
    # and its structure (end marker, scan count, scan sizes) is checked right after the header.
    jpeg = _jpeg_layout(data) if kind == "jpeg" else None
    if jpeg is not None and jpeg.excessive:  # before Pillow walks the same markers in Python
        raise _unreadable(side)
    image = _open(data, kind, side, jpeg)
    try:
        if jpeg is not None:
            complete = jpeg.readable
        else:
            check = _COMPLETENESS_CHECKS.get(kind)
            complete = check is None or check(data)
        if not complete:
            raise _unreadable(side)
        draft = _draft_size(image.size) if kind == "jpeg" else None
        if draft is not None:
            image.draft("RGB", draft)  # libjpeg decodes at 1/2, 1/4 or 1/8 size
        # The image the header checks saw: the first frame of an animated PNG or WebP, the primary
        # image of a HEIC (never seek elsewhere: a HEIC's image 0 need not be its primary, and its
        # size, mode and transparency were never checked, IDPHOTO-2).
        image.load()  # a truncated or corrupt file fails here
        upright = _upright_method(image)  # before the metadata is dropped
        rgb = _small_rgb(image)
        if upright is not None:
            rgb = rgb.transpose(upright)
        # A fresh image from the raw pixels: no info dict, no EXIF/XMP/ICC can come along.
        clean = Image.frombytes("RGB", rgb.size, rgb.tobytes())
        webp = _encode(clean, side)
        _verify_output(webp, clean.size, side)
    except ApiError:
        raise
    except Exception:
        raise _unreadable(side) from None
    finally:
        image.close()
    return ProcessedImage(
        webp=webp,
        width=clean.width,
        height=clean.height,
        source_format=kind,
        input_bytes=len(data),
    )


async def process_id_card_async(data: bytes, side: Side) -> ProcessedImage:
    """``process_id_card`` in a worker thread, one at a time per process (S-01).

    An upload waits at most ``DECODE_WAIT_SECONDS`` for the decode slot, then gets ``503
    SERVICE_UNAVAILABLE`` ("try again in a minute") instead of queueing behind a slow decode for
    ever (IDPHOTO-0). A decode that has started cannot be stopped: the slot stays taken until its
    thread returns, even if the request is cancelled meanwhile, so two decodes never overlap.
    """
    try:
        with anyio.fail_after(DECODE_WAIT_SECONDS):
            await _LIMITER.acquire()
    except TimeoutError:
        logger.warning(
            "ID card photo upload gave up waiting for the decode slot",
            extra={"side": side, "waited_s": DECODE_WAIT_SECONDS},
        )
        raise ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, DECODE_BUSY_MESSAGE) from None
    try:
        return await anyio.to_thread.run_sync(process_id_card, data, side)
    finally:
        _LIMITER.release()
