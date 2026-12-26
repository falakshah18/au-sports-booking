"""Validate and re-encode one uploaded ID card photo (ADR-006; security.md "ID card photos").

Nothing here touches the database or the disk. ``process_id_card`` takes the bytes a student sent
and returns a clean WebP made from the decoded **pixels only**: the original bytes, EXIF/GPS, XMP
and ICC profiles are never carried over, so a malformed or malicious file is neutralised and no
location data is stored. An embedded colour profile is used to convert the colours to sRGB only
when it is small, holds no unbounded pipeline and declares no more than it holds
(``_icc_profile_is_cheap``, rounds 4 and 5); any other, and a PNG profile Pillow cannot read
(``_png_without_unusable_profile``), is ignored and the photo read as sRGB.

The checks, in order, each failing with ``400 INVALID_ID_CARD_FILE``, a message naming the side and
``details={"side": side}`` (so the page marks only that photo):

1. not empty and at most 5 MiB (measured on the bytes received);
2. the type is found from the **magic bytes** (JPEG, PNG, WebP, HEIC/HEIF), never from the file
   name or the client's ``Content-Type``;
3. its structure is walked once, before Pillow reads the same structures itself in Python, and
   a file the walk cannot follow to its end, or that has too many parts, is refused at once
   (``_structure_is_sound``; IDPHOTO-0, round 2's b-1 and b-5): a JPEG's markers
   (``_jpeg_layout``: over ``MAX_JPEG_SCANS`` (100) scans, ``MAX_JPEG_MARKERS`` markers or
   ``MAX_JPEG_SKIPPED_BYTES`` of fill and junk, a segment length under 2 or past the end, a
   second frame header, a marker libjpeg and Pillow do not both read as the walk does, a frame
   other than baseline, extended or progressive Huffman, a scan naming a component the frame
   lacks or that libjpeg's matching refuses (round 4), a component in no scan, no scan, no
   ``FF D9`` end; round 3), a PNG's chunks (over
   ``MAX_PNG_CHUNKS``, more than ``MAX_PNG_ICC_PROFILES`` colour profile, a cut chunk or a
   wrong CRC, no ``IEND``) and a HEIC's top-level
   boxes (over ``MAX_HEIF_BOXES`` before ``meta`` and ``mdat``, a box past the end). libwebp
   reads a WebP's chunks in C;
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
   HEIC): the walk of step 3 already found a JPEG's segments and scans leading to its ``FF D9``
   end (an EXIF thumbnail is skipped; data phones append after the end is allowed), every PNG
   chunk whole up to ``IEND`` and a HEIC's top-level boxes up to ``meta`` and ``mdat`` within the
   file (libwebp refuses a cut WebP itself); now no JPEG scan may have less data than its blocks
   need (at least 2 bits a block in a baseline scan, 1 in a progressive DC scan), and all its
   scans together may decode at most ``MAX_JPEG_SCAN_BLOCKS`` blocks; then it decodes
   completely. The scan check catches a scan cut well short, such as a 16 x 16 picture whose
   header claims 50 MP; a JPEG cut only a little and given a new ``FF D9`` still passes, and
   libjpeg paints its missing bottom grey (it only warns, and Pillow hides the warning;
   IDPHOTO-12): staff see that and reject it;
7. only the image the checks saw is decoded: the first frame of an animated PNG or WebP, the
   primary image of a HEIC (IDPHOTO-2);
8. it is shrunk to at most 1600 px on the long edge (never enlarged) and flattened to RGB: a JPEG
   or HEIC in L, RGB or CMYK is shrunk first and then flattened, any other photo (transparency,
   a palette, 16 bits) is flattened at full size first and then shrunk (resizing a transparent
   photo first makes a full-size premultiplied copy: 95 MiB above the decoded 16 MP PNG against
   61, and a palette would be resized nearest-neighbour; IDPHOTO-15); an embedded colour profile
   converts only the shrunk photo's colours (round 4); then it is turned upright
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
decode is bounded by the caps and the structure limits. Measured on an idle test runner (25 Dec
2026, round 2), the slowest accepted photos took about 2 s (2.1 s a 16 MP progressive CMYK JPEG
at the scan-work limit, 1.2 s a 48 MP HEIC, 0.9 s a 16 MP 16-bit PNG, 0.8 s a 16 MP lossless
WebP) and the slowest refusals 0.3 s (a HEIC whose ``ftyp`` lists a million brands; every file
refused by the walk before Pillow under 0.05 s). The same files took up to 5 times longer while
other jobs shared the runner's cores; on the api's one dedicated vCPU allow about 5 s at worst
(``tests/unit/test_id_card_decode_limits.py`` fits two waits and two such decodes in Firebase
Hosting's 60 s). An upload that waits over
``DECODE_WAIT_SECONDS`` for the slot is told to try again (``503 SERVICE_UNAVAILABLE``) rather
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
from PIL import ExifTags, Image, ImageCms, PngImagePlugin, features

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
# Blocks all of a JPEG's scans decode together, a block counted once per scan it is in (25 Dec
# 2026, round 2). A progressive refinement scan of 31 bytes makes libjpeg visit every block of its
# component again: within the scan limit a 16 MP photo could make it visit 26.5 million blocks
# (copies of its last scan, 2.2 s against the photo's own 1.2 s) or 45 million (copies of its first
# scan). libjpeg's own progressive script visits each block 4.7 to 6 times: at most 6 million
# visits, for the costliest frame allowed (16 MP CMYK at 4:4:4, a million blocks); a camera's one
# scan visits each block once (at most 3.1 million, 50 MP CMYK). Checked once the frame has passed
# the pixel cap.
MAX_JPEG_SCAN_BLOCKS: Final = 10_000_000
# Markers outside the scans (segments, and stray RSTn) and bytes skipped between them (fill bytes
# and junk). Pillow reads each one in Python before libjpeg starts, keeping every APPn segment in
# memory: 5 MB of empty APP15 segments took 20 s and 165 MiB, stray RSTn markers 12 s. A real
# photo has a few dozen markers (a few hundred for a progressive one with a table per scan, or an
# ICC profile split over many APP2 segments) and no junk.
MAX_JPEG_MARKERS: Final = 1000
MAX_JPEG_SKIPPED_BYTES: Final = 65_536
# Chunks in one PNG, IEND included (25 Dec 2026, b-5). Pillow reads every chunk before and after
# the pixels in Python, keeping each private one: 436,665 empty chunks (5 MB) held the decode slot
# for 9 s and were accepted. libpng writes the pixels in 8 KiB IDAT chunks (640 for a 5 MiB file),
# most other encoders in 32-64 KiB ones or a single one, and a photo or screenshot has a handful of
# others (colour profile, EXIF, text). 10,000 still admits 5 MiB of pixels in 512-byte chunks.
MAX_PNG_CHUNKS: Final = 10_000
# Colour profiles (iCCP chunks) in one PNG (26 Dec 2026, round 3). Pillow inflates every one, up to
# 1 MB each with no total cap (its text chunks share a 64 MB cap): 4,971 profiles of 1 KB took
# about 40 s and were accepted. The PNG specification allows one, and libpng refuses a second.
MAX_PNG_ICC_PROFILES: Final = 1
# The biggest embedded colour profile that is used (26 Dec 2026, round 4); a bigger one is ignored
# and the photo read as sRGB. Phones and cameras embed matrix profiles of a few KB; print and
# scanner software writes lookup-table ones, mostly a few hundred KB. A 2 MB lookup-table profile
# took littlecms no longer than a small one (about 0.2 s on a busy test runner). A PNG's profile
# stops at 1 MiB, where Pillow stops inflating it (``PngImagePlugin.MAX_TEXT_CHUNK``): a bigger
# one is taken out before Pillow reads the PNG (``_png_without_unusable_profile``, round 5).
MAX_ICC_PROFILE_BYTES: Final = 2 * 1024 * 1024
# Tags whose profile is ignored (round 4): a v4 float pipeline (``D2Bx`` device to PCS, ``B2Dx``
# back) holds multiProcessElements, as many stages as the profile likes, and littlecms runs them
# all for every colour it samples to build a transform: 12,000 stages took 45 s and the photo was
# accepted. Photos rarely carry them; the usual A2B, matrix and curve tags are still used.
_ICC_COSTLY_TAGS: Final = frozenset(
    {b"D2B0", b"D2B1", b"D2B2", b"D2B3", b"B2D0", b"B2D1", b"B2D2", b"B2D3"}
)
# littlecms refuses a profile with more tags than this (its ``MAX_TABLE_TAG``), and a lookup table
# with more inputs or outputs than this (``MAX_INPUT_DIMENSIONS``).
_ICC_MAX_TAGS: Final = 100
_ICC_MAX_CHANNELS: Final = 15
# Top-level boxes of a HEIC up to its ``meta`` and ``mdat`` (b-5): walked in Python, 1.7 s for
# 650,000 empty ones. A phone writes three (``ftyp``, ``meta``, ``mdat``).
MAX_HEIF_BOXES: Final = 1000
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
# How long an upload waits for that slot before it is told to try again (IDPHOTO-0). Front and
# back each wait at most this long and are then decoded (about 5 s at worst, module docstring), so
# an upload ends inside Firebase Hosting's 60 s for a Cloud Run request: 2 x 15 s + 2 x 5 s = 40 s,
# leaving 20 s to receive the photos and store them. No database transaction is open meanwhile
# (services.onboarding ends it before the first wait), so Postgres' 30 s
# idle_in_transaction_session_timeout plays no part (round 2's b-4). The browser sends most photos
# at 2000 px or less, which decode in well under a second.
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
    # Exactly one frame header (SOFn) before the first scan, every scan's ids matched to the
    # frame's components as libjpeg matches them (``_scan_positions``), and every component in a
    # scan.
    well_formed: bool = False
    # The frame header's marker: 0xC0 baseline, 0xC1 extended, 0xC2 progressive, ...
    frame: int = 0
    scans: int = 0
    # The first scan holds every component of the frame (a camera's single interleaved scan).
    first_scan_has_every_component: bool = False
    # A scan has less data than its blocks need, so it was cut short (IDPHOTO-12).
    short_scan: bool = False
    # Blocks decoded by all the scans together (``MAX_JPEG_SCAN_BLOCKS``).
    scan_blocks: int = 0
    # Over ``MAX_JPEG_SCANS``, ``MAX_JPEG_MARKERS`` or ``MAX_JPEG_SKIPPED_BYTES``: refused before
    # Pillow reads the markers itself (the walk stops there).
    excessive: bool = False

    @property
    def sound(self) -> bool:
        """The walk followed every marker to the end and found nothing broken or excessive: only
        then may Pillow read the same markers (b-1)."""
        return self.ends and self.well_formed and self.scans >= 1 and not self.excessive

    @property
    def readable(self) -> bool:
        """Sound, no scan cut short, and no more scan work than ``MAX_JPEG_SCAN_BLOCKS``."""
        return self.sound and not self.short_scan and self.scan_blocks <= MAX_JPEG_SCAN_BLOCKS

    @property
    def camera(self) -> bool:
        """One interleaved, Huffman-coded sequential scan: what cameras and phones write, and
        what libjpeg decodes one row at a time, at reduced size, with no full-size buffer."""
        return (
            self.frame in _CAMERA_JPEG_FRAMES
            and self.scans == 1
            and self.first_scan_has_every_component
        )


# Frame headers we decode: Huffman-coded baseline (SOF0), extended sequential (SOF1) and
# progressive (SOF2), what cameras, phones and browsers write (26 Dec 2026, round 3). libjpeg
# refuses hierarchical frames, has no least amount of data per block for arithmetic-coded ones (it
# decodes every block in full: a 2,772-byte SOF9 file at the scan-work limit held the decode slot
# for 14 to 25 s and was accepted) and decodes lossless ones sample by sample; no camera writes
# any of them, so a file with one is unreadable.
_JPEG_FRAMES: Final = frozenset({0xC0, 0xC1, 0xC2})
# Components in a frame or a scan: Pillow reads frames of 1, 3 or 4 (grey, colour, CMYK) and
# libjpeg scans of at most 4. It also keeps matching a scan's ids to the frame's cheap.
_JPEG_MAX_COMPONENTS: Final = 4
# Markers without a length that libjpeg and Pillow both pass over: stuffing (FF 00, junk outside a
# scan), RSTn and SOI.
_JPEG_MARKERS_WITHOUT_LENGTH: Final = frozenset({0x00, *range(0xD0, 0xD9)})
# Markers with a length that libjpeg and Pillow both read the same way: the frames above, DHT,
# DAC, SOS, DQT, DNL, DRI, APPn and COM. Any other is unreadable (round 3): libjpeg refuses JPG
# (C8), JPGn (F0-FD), DHP, EXP, the reserved markers and other frames, and Pillow refuses TEM.
# Worse, Pillow reads JPG and JPGn without a length, so a walk that skipped one by its length let
# Pillow read what it hid: 1.3 million APP15 segments in JPGn bodies, 9 to 13 s in Python before
# libjpeg refused the file.
_JPEG_MARKERS_WITH_LENGTH: Final = _JPEG_FRAMES | {
    0xC4,
    0xCC,
    0xDA,
    0xDB,
    0xDC,
    0xDD,
    *range(0xE0, 0xF0),
    0xFE,
}


def _blocks(width: int, height: int, sampling: tuple[int, int], most: tuple[int, int]) -> int:
    """8 x 8 blocks of one component, without the MCU padding (so a lower bound)."""
    columns = math.ceil(math.ceil(width * sampling[0] / most[0]) / 8)
    rows = math.ceil(math.ceil(height * sampling[1] / most[1]) / 8)
    return columns * rows


def _scan_positions(ids: list[int], components: list[tuple[int, int, int]]) -> list[int] | None:
    """Which of the frame's components a scan's ids stand for, matched exactly as libjpeg-turbo's
    ``get_sos`` does (round 4, 26 Dec 2026): the scan's ``i``-th id goes to the first frame
    component of that id at position ``i`` or later (among the first four), and a component the
    scan has already named is refused. ``None`` when libjpeg refuses the scan.
    ``test_id_card_round4.py`` checks this against libjpeg's decodes of every small frame and
    scan."""
    used: list[int] = []
    last = min(len(components), _JPEG_MAX_COMPONENTS)
    for index, wanted in enumerate(ids):
        position = next((p for p in range(index, last) if components[p][0] == wanted), None)
        if position is None or position in used:
            return None
        used.append(position)
    return used


def _jpeg_layout(data: bytes) -> _JpegLayout:
    """Walk a JPEG's markers from SOI to EOI and describe it (never raises).

    A segment with a length is skipped whole, so the ``FF D9`` of an EXIF thumbnail inside APP1
    does not count; after each start of scan (SOS) the entropy-coded data is skipped up to the next
    marker (``FF 00`` stuffing and ``RSTn`` belong to the data). Fill bytes (``FF FF``) and stray
    bytes between segments are passed over, as libjpeg does. Anything after EOI (a phone's
    trailer, a second MPF picture) is ignored. The walk stops as soon as the file is
    ``excessive`` (too many scans, markers or skipped bytes) or broken (a segment length under 2 or
    past the end, a second frame header, a marker libjpeg and Pillow do not both read the way the
    walk does, a frame we do not decode, a scan naming a component the frame lacks), and the layout
    then says so: such a file never reaches Pillow. A file is broken too when a component of its
    frame is in no scan at all (libjpeg would decode it as nothing, in false colours).

    The frame's components are kept by position, as libjpeg keeps them, and a scan's ids are
    matched to them exactly as libjpeg-turbo matches them (``_scan_positions``), so the walk counts
    the blocks libjpeg decodes and refuses the scans it refuses: a CMYK file whose K reuses the C
    id in one interleaved scan is read like the file with distinct ids (libjpeg-turbo 1.2.1 added
    this for files some Adobe software wrote). A dict of the ids once saw a frame of one
    component named four times, with its one scan, as a camera's one-scan photo, while libjpeg
    saw a 4-component frame with a 1-component scan and kept a full-size coefficient buffer
    (430 MiB at 41 MP, b-2): only a first scan that covers every component by position gets the
    camera cap. A scan header must also have exactly the length its components need, as libjpeg
    requires (round 4).

    Each scan's data is also measured against the least its blocks can take: in a sequential
    Huffman scan every block costs at least 2 bits (its DC code and one AC code, each at least
    1 bit), in a progressive DC scan at least 1 bit. Less data means the scan was cut short (a
    file cut and given a new ``FF D9``, or a 16 x 16 picture claiming a 50 MP frame), which libjpeg
    would quietly fill with grey. Progressive AC scans (whose end-of-band runs can cover thousands
    of blocks in a few bits) have no such bound; arithmetic-coded and lossless frames, which have
    none either, are refused (``_JPEG_FRAMES``).
    """
    end = len(data)
    pos = 2  # after SOI, which sniff_format has seen
    frame = 0
    width = height = 0
    components: list[tuple[int, int, int]] = []  # (id, horizontal, vertical sampling) by position
    covered: set[int] = set()  # positions some scan has named
    most = (1, 1)
    scans = markers = skipped = scan_blocks = 0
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
            scan_blocks=scan_blocks,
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
            return layout(ends=True, well_formed=len(covered) == len(components))
        if marker == 0xFF:  # fill bytes before the marker: the last FF of the run is its own
            run = _FILL_BYTES.match(data, pos)
            run_end = run.end() if run else pos + 2
            skipped += run_end - 1 - pos
            pos = run_end - 1
            continue
        markers += 1
        if marker in _JPEG_MARKERS_WITHOUT_LENGTH:
            pos += 2
            continue
        if marker not in _JPEG_MARKERS_WITH_LENGTH:  # round 3: unreadable, or read another way
            return layout(ends=False, well_formed=False)
        if pos + 4 > end:
            return layout(ends=False)
        length = int.from_bytes(data[pos + 2 : pos + 4], "big")
        if length < 2 or pos + 2 + length > end:
            return layout(ends=False)
        body = data[pos + 4 : pos + 2 + length]
        pos += 2 + length
        if marker in _JPEG_FRAMES:
            count = body[5] if len(body) >= 6 else 0
            if frame or not 0 < count <= _JPEG_MAX_COMPONENTS or len(body) < 6 + 3 * count:
                return layout(ends=False, well_formed=False)
            frame = marker
            height = int.from_bytes(body[1:3], "big")
            width = int.from_bytes(body[3:5], "big")
            for index in range(count):
                packed = body[7 + 3 * index]
                sampling = (max(1, packed >> 4), max(1, packed & 0x0F))
                components.append((body[6 + 3 * index], *sampling))
            most = (max(c[1] for c in components), max(c[2] for c in components))
        elif marker == 0xDA:  # SOS: its components, then the entropy-coded data
            scans += 1
            if scans > MAX_JPEG_SCANS:
                return layout(ends=False, excessive=True)
            count = body[0] if body else 0
            ids = [body[1 + 2 * index] for index in range(count) if 2 + 2 * index < len(body)]
            positions = _scan_positions(ids, components)
            if (
                not frame
                or not 0 < count <= _JPEG_MAX_COMPONENTS
                or len(body) != 4 + 2 * count  # libjpeg refuses any other length
                or positions is None
            ):
                return layout(ends=False, well_formed=False)
            if scans == 1:
                first_full = len(positions) == len(components)
            covered.update(positions)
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
            blocks = sum(_blocks(width, height, components[p][1:], most) for p in positions)
            scan_blocks += blocks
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
    """True when every PNG chunk is whole and its CRC is correct, up to and including ``IEND``,
    and there are at most ``MAX_PNG_CHUNKS`` of them and ``MAX_PNG_ICC_PROFILES`` colour profiles
    (the walk stops past either).

    Bytes after ``IEND`` are ignored (they never reach the output).
    """
    view = memoryview(data)
    end = len(data)
    pos = 8  # after the signature
    chunks = profiles = 0
    while pos + 12 <= end:
        chunks += 1
        if chunks > MAX_PNG_CHUNKS:
            return False
        length = int.from_bytes(view[pos : pos + 4], "big")
        chunk_end = pos + 12 + length
        if length > 0x7FFF_FFFF or chunk_end > end:
            return False
        crc = int.from_bytes(view[chunk_end - 4 : chunk_end], "big")
        if zlib.crc32(view[pos + 4 : chunk_end - 4]) != crc:
            return False
        kind = data[pos + 4 : pos + 8]
        if kind == b"IEND":
            return True
        if kind == b"iCCP":
            profiles += 1
            if profiles > MAX_PNG_ICC_PROFILES:
                return False
        pos = chunk_end
    return False


def _png_profile_pillow_reads(body: bytes) -> bool:
    """Whether Pillow's PNG reader takes this ``iCCP`` chunk body rather than refusing the whole
    PNG for it, read exactly as its ``chunk_iCCP`` reads it: compression method 0 after the
    name, and a profile that inflates to at most ``PngImagePlugin.MAX_TEXT_CHUNK`` (1 MiB). Data
    that does not inflate is fine: Pillow drops that profile itself."""
    name_end = body.find(b"\0")
    if name_end + 1 >= len(body) or body[name_end + 1] != 0:
        return False
    inflater = zlib.decompressobj()
    try:
        inflater.decompress(body[name_end + 2 :], PngImagePlugin.MAX_TEXT_CHUNK)
    except zlib.error:
        return True
    return not inflater.unconsumed_tail


def _png_without_unusable_profile(data: bytes) -> bytes:
    """``data`` (a PNG ``_png_is_complete`` passed) without its colour profile chunk when Pillow
    would refuse the whole photo for it (``_png_profile_pillow_reads``; round 5, 26 Dec 2026: a
    scanner's 1.1 MB profile made the photo unreadable). The profile is then ignored and the
    photo read as sRGB, like any profile ``_icc_profile_is_cheap`` does not pass; ``data``
    itself otherwise."""
    pos = 8
    while pos + 12 <= len(data):
        end = pos + 12 + int.from_bytes(data[pos : pos + 4], "big")
        kind = data[pos + 4 : pos + 8]
        if kind == b"iCCP" and not _png_profile_pillow_reads(data[pos + 8 : end - 4]):
            logger.info("Ignored a PNG colour profile Pillow cannot read")
            return data[:pos] + data[end:]
        if kind in (b"iCCP", b"IEND"):  # at most one profile (``MAX_PNG_ICC_PROFILES``)
            return data
        pos = end
    return data


def _heif_is_complete(data: bytes) -> bool:
    """True when the top-level ISO-BMFF boxes up to ``meta`` and ``mdat`` all fit in the file.

    A cut file leaves its last box (usually ``mdat``, the pixels) shorter than its declared size.
    Anything after both boxes is ignored, like data after a JPEG's end (600,000 empty boxes there
    cost the whole upload 0.2 s). A box declared to run to the end of the file (size 0) cannot be
    checked and is left to the decoder. More than ``MAX_HEIF_BOXES`` boxes before both is refused
    (the walk stops there).
    """
    end = len(data)
    pos = 0
    boxes = 0
    seen: set[bytes] = set()
    while pos + 8 <= end:
        boxes += 1
        if boxes > MAX_HEIF_BOXES:
            return False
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


# The walks of a PNG's chunks and a HEIC's top-level boxes (a JPEG's markers: ``_jpeg_layout``).
# libwebp parses a WebP's chunks in C and refuses a cut one itself.
_STRUCTURE_CHECKS: Final = {"png": _png_is_complete, "heif": _heif_is_complete}


def _structure_is_sound(kind: str, data: bytes, jpeg: _JpegLayout | None) -> bool:
    """True when the file's structure was walked whole and found sound: a JPEG's markers, a PNG's
    chunks, a HEIC's top-level boxes. Checked before Pillow opens the file, because Pillow walks
    the same markers and chunks in Python (b-1, b-5); a JPEG's scan sizes are checked once its
    frame size has passed the header checks."""
    if jpeg is not None:
        return jpeg.sound
    check = _STRUCTURE_CHECKS.get(kind)
    return check is None or check(data)


def _icc_tag_holds_what_it_declares(data: bytes) -> bool:
    """Whether a tag's data (as far as the tag table's size for it) holds every entry its header
    declares, for the types whose size littlecms takes from the header: a lookup table (``mft1``,
    ``mft2``, ``mAB ``, ``mBA ``), a curve (``curv``) or a named-colour list (``ncl2``). littlecms
    allocates and zero-fills that size before it reads the data (round 5, 26 Dec 2026: a 376-byte
    profile declaring a 97^4-point table cost 513 MiB, over the 400 MiB decode budget, and the
    photo was accepted). Other types are read within their data. Curves inside an ``mAB `` or
    ``mBA `` are left to littlecms, which refuses one of over 65,530 entries (128 KB)."""
    kind = data[:4]
    inputs, outputs = data[8] if len(data) > 9 else 0, data[9] if len(data) > 9 else 0
    if kind in (b"mft1", b"mft2", b"mAB ", b"mBA ") and not (
        0 < inputs <= _ICC_MAX_CHANNELS and 0 < outputs <= _ICC_MAX_CHANNELS
    ):
        return False
    declared: int  # bytes the header says follow (``int ** int`` is typed Any)
    if kind == b"mft1":
        grid = data[10] if len(data) > 10 else 0
        declared = 48 + 256 * inputs + grid**inputs * outputs + 256 * outputs
    elif kind == b"mft2":
        grid = data[10] if len(data) > 10 else 0
        input_entries = int.from_bytes(data[48:50], "big")
        output_entries = int.from_bytes(data[50:52], "big")
        declared = 52 + 2 * (input_entries * inputs + grid**inputs * outputs)
        declared += 2 * output_entries * outputs
    elif kind in (b"mAB ", b"mBA "):
        table = int.from_bytes(data[24:28], "big")
        declared = 32
        if table:
            points = math.prod(data[table : table + inputs])  # the points a side multiplied
            precision = data[table + 16] if len(data) > table + 16 else 0
            declared = table + 20 + points * outputs * precision
    elif kind == b"curv":
        declared = 12 + 2 * int.from_bytes(data[8:12], "big")
    elif kind == b"ncl2":
        colours = int.from_bytes(data[12:16], "big")
        declared = 84 + colours * (38 + 2 * int.from_bytes(data[16:20], "big"))
    else:
        return True
    return declared <= len(data)


def _icc_profile_is_cheap(icc: bytes) -> bool:
    """Whether littlecms may build a transform from this embedded profile in bounded time and
    memory: at most ``MAX_ICC_PROFILE_BYTES``, a tag table littlecms can read, no tag of
    ``_ICC_COSTLY_TAGS``, no multiProcessElements (``mpet``) data under any tag, and every tag
    holding the entries its header declares (``_icc_tag_holds_what_it_declares``, round 5).
    littlecms reads only the tags this table lists, so every pipeline it can then build has a
    fixed number of stages, each a matrix, curves or a lookup table no bigger than the profile,
    and allocates little more than the profile's size; a profile that fails is ignored."""
    if not 132 <= len(icc) <= MAX_ICC_PROFILE_BYTES:
        return False
    count = int.from_bytes(icc[128:132], "big")
    if count > _ICC_MAX_TAGS or len(icc) < 132 + 12 * count:
        return False
    for start in range(132, 132 + 12 * count, 12):
        offset = int.from_bytes(icc[start + 4 : start + 8], "big")
        size = int.from_bytes(icc[start + 8 : start + 12], "big")
        data = icc[offset : offset + size]
        if (
            icc[start : start + 4] in _ICC_COSTLY_TAGS
            or data[:4] == b"mpet"
            or not _icc_tag_holds_what_it_declares(data)
        ):
            return False
    return True


def _in_srgb(image: Image.Image, icc: object) -> Image.Image:
    """``image`` (RGB or CMYK) converted to sRGB with the embedded colour profile ``icc``, or
    ``image`` itself: when there is none, the image is in another mode, or the profile is not
    ``_icc_profile_is_cheap`` or unusable. Such a profile is ignored and the photo read as sRGB
    (round 4): never a reason to refuse an ID photo. Called only once the photo is shrunk, since
    littlecms converts every pixel it is given."""
    if not icc or not isinstance(icc, bytes) or image.mode not in ("RGB", "CMYK"):
        return image
    if not _icc_profile_is_cheap(icc):
        logger.info("Ignored an embedded colour profile too big or too costly to apply")
        return image
    try:
        source = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        converted = ImageCms.profileToProfile(
            image, source, ImageCms.createProfile("sRGB"), outputMode="RGB"
        )
    except Exception:
        logger.debug("Ignored an unusable embedded colour profile")
        return image
    return converted if converted is not None else image


def _to_rgb(image: Image.Image) -> Image.Image:
    """Flatten transparency onto white and convert any mode (CMYK, palette, 16-bit) to RGB.

    Always a new image. Transparency is pasted straight into one new RGB image (no RGBA copies),
    because this runs at full size on the lossless and transparent photos. Colours are not
    converted here (``_in_srgb``).
    """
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
    flattened to one full-size RGB image, its decoded pixels are freed, then it is shrunk. Either
    way an embedded colour profile is applied only to the small image (``_in_srgb``, round 4).
    """
    box = (MAX_LONG_EDGE, MAX_LONG_EDGE)
    icc = image.info.get("icc_profile")
    if _shrinkable(image):
        image.thumbnail(box, Image.Resampling.LANCZOS)  # in place: the full size is released
        return _to_rgb(_in_srgb(image, icc))
    rgb_photo = image.mode == "RGB"  # with a transparent colour; a palette's profile is not used
    rgb = _to_rgb(image)
    image.close()  # the decoded pixels; ``rgb`` is a separate image
    rgb.thumbnail(box, Image.Resampling.LANCZOS)
    return _in_srgb(rgb, icc) if rgb_photo else rgb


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
        # The normal path for an iPhone photo: production builds never convert HEIC in the
        # browser (heic2any needs 'unsafe-eval', which the CSP never allows) and send one of 5 MB
        # or less as it is. Only ``pnpm dev`` converts it to JPEG first.
        brand = data[8:12].decode("ascii", errors="replace")
        logger.info("Converting a HEIC/HEIF ID card photo on the server", extra={"brand": brand})

    # The structure is walked once, before Pillow reads it again in Python: a file the walk could
    # not follow to its end, or that has too many markers, chunks or boxes, never reaches Pillow.
    # A JPEG's layout also sets its pixel cap; its scan sizes are checked right after the header.
    jpeg = _jpeg_layout(data) if kind == "jpeg" else None
    if not _structure_is_sound(kind, data, jpeg):
        raise _unreadable(side)
    received = len(data)
    if kind == "png":
        data = _png_without_unusable_profile(data)
    image = _open(data, kind, side, jpeg)
    try:
        if jpeg is not None and not jpeg.readable:  # a scan cut short, or too much scan work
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
        input_bytes=received,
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
