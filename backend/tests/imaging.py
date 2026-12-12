"""Build small test images in memory for the ID card upload tests."""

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


def jpeg_with_gps_and_rotation(size: tuple[int, int] = (400, 300)) -> bytes:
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


def heic(size: tuple[int, int] = (320, 240)) -> bytes:
    out = io.BytesIO()
    gradient(size).save(out, format="HEIF", quality=70)
    return out.getvalue()
