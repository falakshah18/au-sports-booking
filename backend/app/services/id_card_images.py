"""Validate and re-encode one uploaded ID card photo (ADR-006; security.md "ID card photos").

Nothing here touches the database or the disk. ``process_id_card`` takes the bytes a student sent
and returns a clean WebP made from the decoded **pixels only**: the original bytes, EXIF/GPS, XMP
and ICC profiles are never carried over, so a malformed or malicious file is neutralised and no
location data is stored.

The checks, in order, each failing with ``400 INVALID_ID_CARD_FILE`` and a message naming the side:

1. not empty and at most 5 MiB (measured on the bytes received);
2. the type is found from the **magic bytes** (JPEG, PNG, WebP, HEIC/HEIF), never from the file
   name or the client's ``Content-Type``;
3. Pillow opens it as that same format (decoders for other formats are not even tried);
4. the header size is within ``MAX_IMAGE_PIXELS`` and ``MAX_SIDE_PIXELS`` **before** any pixel is
   decoded (decompression bombs), and Pillow's ``DecompressionBombWarning`` is an error;
5. it decodes completely (a truncated file is refused);
6. rotation from EXIF is applied, then the image is flattened to RGB, shrunk to at most
   1600 px on the long edge (never enlarged), copied into a fresh image and saved as WebP;
7. the output decodes again and is at most 1 MB.

``process_id_card`` is CPU-bound: ``process_id_card_async`` runs it in worker threads, at most two
at a time per process, so concurrent uploads cannot exhaust memory or block the event loop.
"""

import io
import logging
import threading
import warnings
from dataclasses import dataclass
from typing import Final, Literal

import anyio
import anyio.to_thread
import pillow_heif
from PIL import Image, ImageCms, ImageOps, features

from app.core.errors import ApiError, ErrorCode

logger = logging.getLogger(__name__)

Side = Literal["front", "back"]

MAX_FILE_BYTES: Final = 5 * 1024 * 1024
MAX_IMAGE_PIXELS: Final = 50_000_000
MAX_SIDE_PIXELS: Final = 12_000
MAX_LONG_EDGE: Final = 1600
MAX_OUTPUT_BYTES: Final = 1_000_000
WEBP_QUALITIES: Final = (80, 65, 50)
WEBP_METHOD: Final = 4
MAX_CONCURRENT_ENCODES: Final = 2

INVALID_TYPE_MESSAGE: Final = "Please send a JPEG, PNG, WebP or HEIC photo."
HEIF_BRANDS: Final = frozenset(
    {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"}
)
# Pillow format names we are willing to decode; pillow-heif registers "HEIF" (and "AVIF", which
# is deliberately left out).
_PILLOW_FORMATS: Final = {"jpeg": "JPEG", "png": "PNG", "webp": "WEBP", "heif": "HEIF"}

# One limiter for the process: the bound on concurrent decodes/encodes.
_LIMITER: Final = anyio.CapacityLimiter(MAX_CONCURRENT_ENCODES)
# warnings.catch_warnings() edits process-wide state, so only one thread at a time may use it.
_WARNINGS_LOCK: Final = threading.Lock()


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
    return ApiError(400, ErrorCode.INVALID_ID_CARD_FILE, message)


def _name(side: Side) -> str:
    return f"The {side} photo"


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


def _open(data: bytes, expected: str, side: Side) -> Image.Image:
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
        raise _invalid(
            side, f"{_name(side)} could not be read. Please send another photo."
        ) from None
    width, height = image.size
    if (
        width < 1
        or height < 1
        or width * height > MAX_IMAGE_PIXELS
        or max(width, height) > MAX_SIDE_PIXELS
    ):
        image.close()
        raise _invalid(side, f"{_name(side)} has too many pixels. Please use a smaller photo.")
    return image


def _to_rgb(image: Image.Image) -> Image.Image:
    """Flatten transparency onto white and convert any mode (CMYK, palette, 16-bit) to RGB."""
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
        rgba = image.convert("RGBA")
        flat = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        flat.alpha_composite(rgba)
        return flat.convert("RGB")
    return image.convert("RGB")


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
        raise _invalid(side, INVALID_TYPE_MESSAGE)
    if kind == "heif":
        # The browser converts HEIC first; reaching the server means that conversion failed.
        brand = data[8:12].decode("ascii", errors="replace")
        logger.info("Converting a HEIC/HEIF ID card photo on the server", extra={"brand": brand})

    image = _open(data, kind, side)
    try:
        if kind == "jpeg":
            # Let libjpeg decode at 1/2, 1/4 or 1/8 size when the photo is far bigger than the
            # output: far less memory, no visible loss at 1600 px.
            image.draft("RGB", (MAX_LONG_EDGE * 2, MAX_LONG_EDGE * 2))
        image.load()  # a truncated or corrupt file fails here
        image.seek(0)  # first frame only (animated WebP/PNG)
        image = ImageOps.exif_transpose(image)  # before the metadata is dropped
        rgb = _to_rgb(image)
        rgb.thumbnail((MAX_LONG_EDGE, MAX_LONG_EDGE), Image.Resampling.LANCZOS)
        # A fresh image from the raw pixels: no info dict, no EXIF/XMP/ICC can come along.
        clean = Image.frombytes("RGB", rgb.size, rgb.tobytes())
        webp = _encode(clean, side)
        _verify_output(webp, clean.size, side)
    except ApiError:
        raise
    except Exception:
        raise _invalid(
            side, f"{_name(side)} could not be read. Please send another photo."
        ) from None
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
    """``process_id_card`` in a worker thread, at most two at a time per process."""
    return await anyio.to_thread.run_sync(process_id_card, data, side, limiter=_LIMITER)
