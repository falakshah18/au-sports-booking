"""Build test images in memory for the ID card upload tests.

The server refuses a photo whose short side is under 400 px (``MIN_SHORT_SIDE_PIXELS``), so a
photo meant to be accepted is at least 400 px on both sides.
"""

import base64
import functools
import io
import random
import struct
import zlib

import pillow_heif
from PIL import Image

pillow_heif.register_heif_opener()

# Orientation 6 = "rotate 90 degrees clockwise to display"; the GPS block marks sensitive data.
GPS_MARKER = b"GPS-LOCATION-MARKER"

# A real arithmetic-coded JPEG (SOF9): 480 x 400, grey, 165 bytes, which libjpeg decodes. Made with
# a port of libjpeg's jcarith.c (round 3 of the ID photo review, 26 Dec 2026); Pillow cannot write
# one.
ARITHMETIC_JPEG = base64.b64decode(
    "/9j/2wBDAAgBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB"
    "AQEBAQEBAQH/yQALCAGQAeABAREA/90ABOpg/9oACAEBAAA/ALp8i/fm2CHWHy3Nn39jlEW+gkqKN4v4gK7Lzc3N"
    "zc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3NwP/Z"
)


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


def _jpeg_segments(data: bytes) -> list[tuple[int, int]]:
    """``(offset, marker)`` of every segment from SOI to EOI, each scan's data skipped."""
    out: list[tuple[int, int]] = []
    pos = 2
    while pos < len(data):
        assert data[pos] == 0xFF, f"not a marker at {pos}"
        marker = data[pos + 1]
        out.append((pos, marker))
        if marker == 0xD9:
            return out
        pos += 2 + int.from_bytes(data[pos + 2 : pos + 4], "big")
        if marker == 0xDA:  # skip the entropy-coded data up to the next real marker
            while not (data[pos] == 0xFF and data[pos + 1] not in (0x00, *range(0xD0, 0xD8))):
                pos += 1
    raise AssertionError("no EOI")


def jpeg_scan_count(data: bytes) -> int:
    """How many scans (SOS segments) a JPEG has before its end marker."""
    return sum(1 for _, marker in _jpeg_segments(data) if marker == 0xDA)


def jpeg_with_extra_scans(data: bytes, extra: int) -> bytes:
    """``data`` with its last scan (SOS header and data) repeated ``extra`` more times before its
    end marker: a few bytes each, yet libjpeg walks every block of the frame again for each one
    (IDPHOTO-0, 25 Dec 2026)."""
    start = data.rindex(b"\xff\xda")
    end = data.rindex(b"\xff\xd9")
    return data[:end] + data[start:end] * extra + data[end:]


def jpeg_declaring(width: int, height: int, mode: str = "RGB", /, **params: object) -> bytes:
    """A complete 16 x 16 JPEG whose frame header (SOF0, or SOF2 with ``progressive=True``)
    claims ``width`` x ``height``. ``mode`` and ``params`` (``subsampling``...) go to Pillow."""
    data = bytearray(encode((16, 16), "JPEG", mode, **params))
    [sof] = [pos for pos, marker in _jpeg_segments(bytes(data)) if marker in (0xC0, 0xC1, 0xC2)]
    data[sof + 5 : sof + 9] = struct.pack(">HH", height, width)
    return bytes(data)


def jpeg_with_frame_marker(data: bytes, marker: int) -> bytes:
    """``data`` with its frame header's marker byte changed (SOF9 arithmetic, SOF3 lossless...)."""
    out = bytearray(data)
    [sof] = [pos for pos, found in _jpeg_segments(data) if found in (0xC0, 0xC1, 0xC2)]
    out[sof + 1] = marker
    return bytes(out)


def heic(size: tuple[int, int] = (640, 480), **params: object) -> bytes:
    """A real HEIC of ``gradient(size)``; ``params`` (``chroma=444``...) go to the encoder."""
    out = io.BytesIO()
    gradient(size).save(out, format="HEIF", quality=70, **params)
    return out.getvalue()


def heic_high_bit_depth(image: Image.Image, **params: object) -> bytes:
    """``image`` (RGB or RGBA) as a 10-bit HEIC, the way some phones save HDR photos."""
    data = image.tobytes()
    wide = bytearray(2 * len(data))
    wide[1::2] = data  # little-endian 16-bit samples: each 8-bit value becomes value << 8
    heif = pillow_heif.from_bytes(mode=f"{image.mode};16", size=image.size, data=bytes(wide))
    out = io.BytesIO()
    heif.save(out, quality=50, **params)
    return out.getvalue()


def heic_with_hidden_first_image(
    hidden: Image.Image, primary_size: tuple[int, int] = (800, 600)
) -> bytes:
    """A HEIC of two top-level images: ``hidden`` first (index 0) and a red ``primary_size``
    primary (index 1), which is what a viewer shows and what the header checks see (IDPHOTO-2)."""
    heif = pillow_heif.from_pillow(hidden)
    heif.add_from_pillow(Image.new("RGB", primary_size, (200, 0, 0)))
    out = io.BytesIO()
    heif.save(out, quality=50, primary_index=1)
    return out.getvalue()


def heic_declaring(width: int, height: int, mode: str = "RGB", **params: object) -> bytes:
    """A 64 x 64 HEIC whose image size box (``ispe``, which an alpha plane shares) claims
    ``width`` x ``height``. ``params`` (``chroma=444``...) go to the encoder."""
    out = io.BytesIO()
    Image.new(mode, (64, 64), (200, 30, 30, 128)[: len(mode)]).save(
        out, format="HEIF", quality=50, **params
    )
    data = bytearray(out.getvalue())
    found, start = 0, 0
    while (index := bytes(data).find(b"ispe", start)) >= 0:
        size_at = index + 8  # after "ispe" and its version/flags
        assert bytes(data[size_at : size_at + 8]) == struct.pack(">II", 64, 64)
        data[size_at : size_at + 8] = struct.pack(">II", width, height)
        found, start = found + 1, size_at
    assert found >= 1
    return bytes(data)


def jpeg_segment(data: bytes, wanted: int) -> bytes:
    """The one whole segment (marker, length and body) with marker byte ``wanted``."""
    [pos] = [pos for pos, marker in _jpeg_segments(data) if marker == wanted]
    return data[pos : pos + 2 + int.from_bytes(data[pos + 2 : pos + 4], "big")]


def jpeg_with_component_ids(size: tuple[int, int], ids: tuple[int, ...]) -> bytes:
    """A real grey baseline JPEG of ``size`` whose frame header declares one component per entry
    of ``ids`` (each sampled 1 x 1), its one scan left as it was (component 1 only).

    ``(1, 1, 1, 1)`` names one component four times: libjpeg keeps a frame's components by
    position, so it sees a 4-component frame with a 1-component scan and keeps a full-size
    coefficient buffer, while a dict of the ids saw one component and one scan of it (b-2).
    """
    grey = encode(size, "JPEG", "L", quality=70)
    sof = jpeg_segment(grey, 0xC0)
    table = sof[12:13]  # component 1's quantisation table
    components = b"".join(bytes([cid, 0x11]) + table for cid in ids)
    header = sof[4:9]  # precision, height, width
    new = b"\xff\xc0" + (8 + 3 * len(ids)).to_bytes(2, "big") + header + bytes([len(ids)])
    return grey.replace(sof, new + components)


def jpeg_scanned_component_by_component(size: tuple[int, int], ids: tuple[int, ...]) -> bytes:
    """A valid multi-scan sequential JPEG: a frame of one component per entry of ``ids`` (each
    1 x 1, all on the grey quantisation table), then one scan per entry naming that id, each
    carrying a real grey baseline picture's own scan data (a scan of one 1 x 1 component has the
    grey picture's layout)."""
    grey = encode(size, "JPEG", "L", quality=70)
    sof = jpeg_segment(grey, 0xC0)
    table = sof[12:13]
    frame = (
        b"\xff\xc0"
        + (8 + 3 * len(ids)).to_bytes(2, "big")
        + sof[4:9]
        + bytes([len(ids)])
        + b"".join(bytes([cid, 0x11]) + table for cid in ids)
    )
    sos = jpeg_segment(grey, 0xDA)
    scan_start = grey.index(sos)
    scan_data = grey[scan_start + len(sos) : grey.rindex(b"\xff\xd9")]
    scans = b"".join(sos[:5] + bytes([cid]) + sos[6:] + scan_data for cid in ids)
    return grey[:scan_start].replace(sof, frame) + scans + b"\xff\xd9"


def _segment(marker: int, body: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(body) + 2) + body


def dc_only_jpeg(
    frame_ids: tuple[int, ...], scans: list[tuple[int, ...]], levels: list[list[int]]
) -> bytes:
    """A real 8 x 8 sequential JPEG: a frame of one 1 x 1 component per entry of ``frame_ids``
    (quantisation 1), then one scan per entry of ``scans`` naming those ids, whose block for the
    scan's ``j``-th id has only a DC value, decoding to ``128 + levels[scan][j]``. Which frame
    component libjpeg decoded each scan id into can then be read off the pixel (an Adobe marker
    keeps 3 and 4 components unconverted, RGB and CMYK)."""
    out = bytearray(b"\xff\xd8")
    out += _segment(0xDB, bytes([0]) + bytes([1] * 64))
    frame = struct.pack(">BHHB", 8, 8, 8, len(frame_ids))
    out += _segment(0xC0, frame + b"".join(bytes([cid, 0x11, 0]) for cid in frame_ids))
    out += _segment(0xC4, bytes([0x00, 0, 0, 0, 12] + [0] * 12) + bytes(range(12)))  # DC: 4 bits
    out += _segment(0xC4, bytes([0x10, 1] + [0] * 15) + b"\x00")  # AC: end of block is "0"
    if len(frame_ids) >= 3:
        out += _segment(0xEE, b"Adobe" + struct.pack(">HHHB", 100, 0, 0, 0))
    for ids, scan_levels in zip(scans, levels, strict=True):
        header = bytes([len(ids)]) + b"".join(bytes([cid, 0]) for cid in ids) + bytes([0, 63, 0])
        out += _segment(0xDA, header)
        bits = ""
        for level in scan_levels:
            value = 8 * level
            size = value.bit_length()
            bits += format(size, "04b") + (format(value, f"0{size}b") if size else "") + "0"
        bits += "1" * (-len(bits) % 8)
        for start in range(0, len(bits), 8):
            byte = int(bits[start : start + 8], 2)
            out += bytes([byte, 0]) if byte == 0xFF else bytes([byte])
    return bytes(out + b"\xff\xd9")


def jpeg_with_repeated_k_id(data: bytes) -> bytes:
    """A CMYK JPEG whose K component reuses the first component's id, in the frame header and in
    every scan, as some Adobe software wrote them (libjpeg-turbo decodes these exactly like the
    file with distinct ids, its ChangeLog 1.2.1)."""
    out = bytearray(data)
    first = last = -1
    for pos, marker in _jpeg_segments(data):
        if marker in (0xC0, 0xC1, 0xC2):
            count = out[pos + 9]
            first, last = out[pos + 10], out[pos + 10 + 3 * (count - 1)]
            out[pos + 10 + 3 * (count - 1)] = first
        elif marker == 0xDA:
            for index in range(out[pos + 4]):
                if out[pos + 5 + 2 * index] == last:
                    out[pos + 5 + 2 * index] = first
    return bytes(out)


def png_chunks(data: bytes) -> list[tuple[bytes, bytes]]:
    """``(type, body)`` of every chunk of a well-formed PNG, ``IEND`` included."""
    pos, chunks = 8, []
    while pos < len(data):
        length = int.from_bytes(data[pos : pos + 4], "big")
        chunks.append((data[pos + 4 : pos + 8], data[pos + 8 : pos + 8 + length]))
        pos += 12 + length
    return chunks


def png_chunk(kind: bytes, body: bytes) -> bytes:
    """One PNG chunk with its length and a correct CRC."""
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def png_with_chunks_after_header(data: bytes, extra: bytes) -> bytes:
    """``data`` (a PNG) with the whole chunks ``extra`` inserted right after ``IHDR``."""
    ihdr_end = 8 + 12 + int.from_bytes(data[8:12], "big")
    return data[:ihdr_end] + extra + data[ihdr_end:]


def icc_chunk(profile: bytes, name: bytes = b"icc") -> bytes:
    """One iCCP chunk: a profile name, the compression method (0) and the deflated profile."""
    return png_chunk(b"iCCP", name + b"\0\0" + zlib.compress(profile, 9))


def _s15(value: float) -> bytes:
    return struct.pack(">i", round(value * 65536))


def icc_profile(
    tags: list[tuple[bytes, bytes]],
    *,
    device_class: bytes = b"mntr",
    space: bytes = b"RGB ",
    pcs: bytes = b"XYZ ",
    version: int = 0x04300000,
) -> bytes:
    """An ICC profile: the 128-byte header, the tag table and each tag's data, in order."""
    start = 128 + 4 + 12 * len(tags)
    table = blob = b""
    for signature, data in tags:
        table += signature + struct.pack(">II", start + len(blob), len(data))
        blob += data + b"\0" * (-len(data) % 4)
    size = start + len(blob)
    header = struct.pack(">I", size) + b"lcms" + struct.pack(">I", version) + device_class
    header += space + pcs + b"\0" * 12 + b"acsp" + b"APPL" + b"\0" * 24
    header += _s15(0.9642) + _s15(1.0) + _s15(0.8249) + b"lcms" + b"\0" * 44
    assert len(header) == 128
    return header + struct.pack(">I", len(tags)) + table + blob


def _xyz(x: float, y: float, z: float) -> bytes:
    return b"XYZ \0\0\0\0" + _s15(x) + _s15(y) + _s15(z)


def display_p3_profile() -> bytes:
    """A v4 Display P3 profile laid out like the one iPhones embed: a matrix and three sRGB-like
    parametric curves, with Apple's published primaries, white point and adaptation matrix."""
    curve = b"para\0\0\0\0" + struct.pack(">HH", 3, 0)
    curve += b"".join(_s15(v) for v in (2.399994, 0.947861, 0.052139, 0.077393, 0.040451))
    chad = b"sf32\0\0\0\0" + b"".join(
        _s15(v)
        for v in (1.047882, 0.022919, -0.050201, 0.029587, 0.990479, -0.017059,
                  -0.009232, 0.015076, 0.751678)
    )  # fmt: skip
    return icc_profile(
        [
            (b"wtpt", _xyz(0.964203, 1.0, 0.824905)),
            (b"rXYZ", _xyz(0.515121, 0.241196, -0.001053)),
            (b"gXYZ", _xyz(0.291977, 0.692245, 0.041885)),
            (b"bXYZ", _xyz(0.157104, 0.066574, 0.784073)),
            (b"rTRC", curve),
            (b"gTRC", curve),
            (b"bTRC", curve),
            (b"chad", chad),
        ]
    )


def multi_process_profile(stages: int) -> bytes:
    """An RGB display profile whose D2B0 tag is a multiProcessElements pipeline of ``stages``
    stages, every one pointing at the same 60-byte identity matrix (round 4, 26 Dec 2026)."""
    matrix = b"matf\0\0\0\0" + struct.pack(">HH", 3, 3)
    matrix += struct.pack(">9f", 1, 0, 0, 0, 1, 0, 0, 0, 1) + struct.pack(">3f", 0, 0, 0)
    table_end = 16 + 8 * stages
    pipeline = b"mpet\0\0\0\0" + struct.pack(">HHI", 3, 3, stages)
    pipeline += struct.pack(">II", table_end, len(matrix)) * stages + matrix
    return icc_profile([(b"D2B0", pipeline), (b"wtpt", _xyz(0.9642, 1.0, 0.8249))])


def lookup_table_profile(grid: int, space: bytes = b"RGB ") -> bytes:
    """A version 2 profile whose A2B0 is a 16-bit lookup table (``mft2``) of ``grid`` points a
    side, Lab output: the kind print and scanner profiles carry, as big as ``grid`` makes it."""
    channels = 4 if space == b"CMYK" else 3
    entries = 256
    ramp = struct.pack(f">{entries}H", *(round(i * 65535 / (entries - 1)) for i in range(entries)))
    table = b"mft2\0\0\0\0" + bytes([channels, 3, grid, 0])
    table += b"".join(_s15(v) for v in (1, 0, 0, 0, 1, 0, 0, 0, 1))
    table += struct.pack(">HH", entries, entries) + ramp * channels
    table += struct.pack(">HHH", 32768, 32768, 32768) * grid**channels + ramp * 3
    return icc_profile(
        [(b"A2B0", table), (b"wtpt", _xyz(0.9642, 1.0, 0.8249))],
        device_class=b"prtr" if space == b"CMYK" else b"scnr",
        space=space,
        pcs=b"Lab ",
        version=0x02100000,
    )


def lut_a_to_b_profile(
    grid: int, space: bytes = b"CMYK", *, declared: int | None = None, precision: int = 2
) -> bytes:
    """A version 4 profile whose A2B0 is a ``lutAtoBType`` (``mAB ``): identity curves around a
    lookup table of ``grid`` points a side, Lab output, as v4 print profiles carry one. With
    ``declared`` the table's header claims that many points a side while the data stays ``grid``
    sized (round 5: littlecms allocates what the header claims before it reads)."""
    channels = 4 if space == b"CMYK" else 3
    points = declared if declared is not None else grid
    identity = b"curv\0\0\0\0\0\0\0\0"  # a curve of no entries: identity
    clut = bytes([points] * channels + [0] * (16 - channels)) + bytes([precision, 0, 0, 0])
    grey = struct.pack(">HHH", 0x8080, 0x8080, 0x8080) if precision == 2 else b"\x80\x80\x80"
    clut += grey * grid**channels  # every colour to mid grey (v4 Lab: a and b 0 at 0x8080)
    clut += b"\0" * (-len(clut) % 4)
    b_curves, a_curves = identity * 3, identity * channels
    clut_at = 32 + len(b_curves)
    offsets = (32, 0, 0, clut_at, clut_at + len(clut))  # B curves, matrix, M curves, CLUT, A curves
    table = b"mAB \0\0\0\0" + bytes([channels, 3, 0, 0]) + struct.pack(">IIIII", *offsets)
    table += b_curves + clut + a_curves
    return icc_profile(
        [(b"A2B0", table), (b"wtpt", _xyz(0.9642, 1.0, 0.8249))],
        device_class=b"prtr" if space == b"CMYK" else b"scnr",
        space=space,
        pcs=b"Lab ",
    )


def with_bad_signature(profile: bytes) -> bytes:
    """``profile`` with its ``acsp`` file signature spoiled: littlecms will not open it."""
    return profile[:36] + b"xxxx" + profile[40:]


def png_with_empty_chunks(
    data: bytes, kind: bytes, count: int, *, before_pixels: bool = True
) -> bytes:
    """``data`` with ``count`` empty ``kind`` chunks (12 bytes each, correct CRCs) inserted before
    its first ``IDAT`` (or just before ``IEND``): Pillow reads every one in Python."""
    chunks = png_chunks(data)
    kinds = [found for found, _ in chunks]
    at = kinds.index(b"IDAT") if before_pixels else kinds.index(b"IEND")
    head = b"".join(png_chunk(found, body) for found, body in chunks[:at])
    tail = b"".join(png_chunk(found, body) for found, body in chunks[at:])
    return data[:8] + head + png_chunk(kind, b"") * count + tail


def png_with_idat_chunks_of(data: bytes, size: int) -> bytes:
    """``data`` with its pixel data rewritten as ``IDAT`` chunks of ``size`` bytes (a PNG's
    encoder chooses the size: libpng 8 KiB, Pillow 64 KiB)."""
    chunks = png_chunks(data)
    pixels = b"".join(body for kind, body in chunks if kind == b"IDAT")
    others = [(kind, body) for kind, body in chunks if kind not in (b"IDAT", b"IEND")]
    parts = [pixels[i : i + size] for i in range(0, len(pixels), size)]
    return (
        data[:8]
        + b"".join(png_chunk(kind, body) for kind, body in others)
        + b"".join(png_chunk(b"IDAT", part) for part in parts)
        + png_chunk(b"IEND", b"")
    )


def noisy_png(size: tuple[int, int], seed: str = "noise") -> bytes:
    """A real RGB PNG of random pixels: barely compressible, so about 3 bytes a pixel."""
    rng = random.Random(seed)  # noqa: S311 - test data
    image = Image.frombytes("RGB", size, rng.randbytes(size[0] * size[1] * 3))
    out = io.BytesIO()
    image.save(out, format="PNG", compress_level=1)
    return out.getvalue()


def _boxes(data: bytes, start: int, end: int) -> list[tuple[int, int, bytes]]:
    """``(offset, size, type)`` of the ISO-BMFF boxes from ``start`` to ``end`` (32-bit sizes)."""
    boxes, pos = [], start
    while pos + 8 <= end:
        size = int.from_bytes(data[pos : pos + 4], "big")
        boxes.append((pos, size, data[pos + 4 : pos + 8]))
        pos += size
    return boxes


def heic_with_boxes_before_meta(count: int, size: tuple[int, int] = (800, 600)) -> bytes:
    """A real HEIC with ``count`` empty ``free`` boxes (8 bytes each) between ``ftyp`` and
    ``meta``, its item locations (``iloc``) moved on by the same amount, so it still decodes."""
    data = bytearray(heic(size))
    top = _boxes(bytes(data), 0, len(data))
    assert [kind for _, _, kind in top][:2] == [b"ftyp", b"meta"], top
    shift = 8 * count
    meta_at, meta_size, _ = top[1]
    # meta is a full box: 4 bytes of version and flags before its children
    [iloc] = [
        at
        for at, _, kind in _boxes(bytes(data), meta_at + 12, meta_at + meta_size)
        if kind == b"iloc"
    ]
    pos = iloc + 8
    version = data[pos]
    pos += 4
    offset_size, length_size = data[pos] >> 4, data[pos] & 0x0F
    base_offset_size, index_size = data[pos + 1] >> 4, data[pos + 1] & 0x0F
    pos += 2
    id_size = 2 if version < 2 else 4
    items = int.from_bytes(data[pos : pos + id_size], "big")
    pos += id_size

    def move(at: int, width: int) -> None:
        value = int.from_bytes(data[at : at + width], "big")
        data[at : at + width] = (value + shift).to_bytes(width, "big")

    for _ in range(items):
        pos += id_size
        method = 0
        if version in (1, 2):
            method = int.from_bytes(data[pos : pos + 2], "big") & 0x0F
            pos += 2
        pos += 2  # data reference index
        moved = method == 0 and base_offset_size > 0
        if moved:
            move(pos, base_offset_size)
        pos += base_offset_size
        extents = int.from_bytes(data[pos : pos + 2], "big")
        pos += 2
        for _ in range(extents):
            if version in (1, 2) and index_size:
                pos += index_size
            if method == 0 and not moved:
                assert offset_size, "an extent at an implicit offset cannot be moved"
                move(pos, offset_size)
            pos += offset_size + length_size
    ftyp_size = top[0][1]
    padding = (struct.pack(">I", 8) + b"free") * count
    return bytes(data[:ftyp_size]) + padding + bytes(data[ftyp_size:])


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
