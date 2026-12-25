"""Build test images in memory for the ID card upload tests.

The server refuses a photo whose short side is under 400 px (``MIN_SHORT_SIDE_PIXELS``), so a
photo meant to be accepted is at least 400 px on both sides.
"""

import functools
import io
import struct
import zlib

import pillow_heif
from PIL import Image

pillow_heif.register_heif_opener()

# Orientation 6 = "rotate 90 degrees clockwise to display"; the GPS block marks sensitive data.
GPS_MARKER = b"GPS-LOCATION-MARKER"


def gradient(size: tuple[int, int], mode: str = "RGB") -> Image.Image:
    """A non-trivial picture: left half red-ish, right half blue-ish, so rotation is visible."""
    image = Image.new("RGB", size, (200, 30, 30))
    image.paste((30, 30, 200), (size[0] // 2, 0, size[0], size[1]))
    return image if mode == "RGB" else image.convert(mode)


def jpeg_with_gps_and_rotation(size: tuple[int, int] = (800, 600)) -> bytes:
    """A JPEG with EXIF orientation 6, a GPS IFD and an ICC-less XMP-like comment."""
    image = gradient(size)
    exif = Image.Exif()
    exif[0x0112] = 6
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (23.0, 1.0, 2.0)
    gps[3] = "E"
    gps[4] = (72.0, 33.0, 4.0)
    exif[0x010E] = GPS_MARKER.decode()
    out = io.BytesIO()
    image.save(out, format="JPEG", exif=exif, quality=90, comment=GPS_MARKER)
    return out.getvalue()


def encode(size: tuple[int, int], fmt: str, mode: str = "RGB", **params: object) -> bytes:
    out = io.BytesIO()
    gradient(size, mode).save(out, format=fmt, **params)
    return out.getvalue()


def png_declaring(width: int, height: int) -> bytes:
    """A tiny, valid-looking PNG whose header claims ``width`` x ``height`` (no real pixels)."""

    def chunk(kind: bytes, body: bytes) -> bytes:
        crc = zlib.crc32(kind + body)
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00" * 16)
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    )


@functools.lru_cache(maxsize=4)
def png_rgba(
    width: int, height: int, rgba: tuple[int, int, int, int] = (200, 30, 30, 128)
) -> bytes:
    """A real, fully decodable one-colour RGBA PNG, built row by row so the test never holds the
    pixels: 7000 x 7000 is about 200 KB on disk and 196 MB once decoded (S-01's crafted file).
    Cached: building the big ones takes a few seconds."""

    def chunk(kind: bytes, body: bytes) -> bytes:
        crc = zlib.crc32(kind + body)
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", crc)

    row = b"\x00" + bytes(rgba) * width  # filter type 0, then the pixels
    packer = zlib.compressobj(9)
    idat = b"".join(packer.compress(row) for _ in range(height)) + packer.flush()
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    )


def jpeg_declaring(width: int, height: int) -> bytes:
    """A complete 16 x 16 JPEG whose frame header (SOF0) claims ``width`` x ``height``."""
    data = bytearray(encode((16, 16), "JPEG"))
    sof = bytes(data).index(b"\xff\xc0")
    data[sof + 5 : sof + 9] = struct.pack(">HH", height, width)
    return bytes(data)


def heic(size: tuple[int, int] = (640, 480)) -> bytes:
    out = io.BytesIO()
    gradient(size).save(out, format="HEIF", quality=70)
    return out.getvalue()


def heic_declaring(width: int, height: int, mode: str = "RGB") -> bytes:
    """A 64 x 64 HEIC whose image size box (``ispe``, which an alpha plane shares) claims
    ``width`` x ``height``."""
    out = io.BytesIO()
    Image.new(mode, (64, 64), (200, 30, 30, 128)[: len(mode)]).save(out, format="HEIF", quality=50)
    data = bytearray(out.getvalue())
    found, start = 0, 0
    while (index := bytes(data).find(b"ispe", start)) >= 0:
        size_at = index + 8  # after "ispe" and its version/flags
        assert bytes(data[size_at : size_at + 8]) == struct.pack(">II", 64, 64)
        data[size_at : size_at + 8] = struct.pack(">II", width, height)
        found, start = found + 1, size_at
    assert found >= 1
    return bytes(data)


def jpeg_with_embedded_thumbnail(size: tuple[int, int] = (800, 600)) -> bytes:
    """A JPEG whose APP1 segment carries a whole small JPEG (its own SOS and ``FF D9`` end), as a
    phone's EXIF thumbnail does: a naive "contains FF D9" check would wrongly call it complete."""
    thumbnail = encode((160, 120), "JPEG")
    # A valid big-endian TIFF header and an empty IFD0, then the thumbnail's bytes.
    tiff = b"MM\x00\x2a" + struct.pack(">I", 8) + b"\x00\x00" + b"\x00\x00\x00\x00"
    body = b"Exif\x00\x00" + tiff + thumbnail
    segment = b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body
    main = encode(size, "JPEG")
    return main[:2] + segment + main[2:]
