"""Read real HTTP exports independently with Python's ZIP and TIFF primitives."""

from io import BytesIO
import json
import os
from pathlib import Path
import struct
import tempfile
import zipfile
import zlib

from http_burst import png, request, serve


def upload(port, name, data):
    status, body, _ = request(port, "POST", "/api/upload?filename=" + name, data, {"X-Soret-Client": "1"})
    assert status == 200, (status, body[:200])
    return json.loads(body)["meta"]["id"]


def export(port, path, **options):
    status, body, _ = request(port, "POST", path, json.dumps(options), {"Content-Type": "application/json"})
    assert status == 200, (status, body[:200])
    return body


def directory(tiff, start):
    count, = struct.unpack_from("<H", tiff, start)
    entries = {}
    for index in range(count):
        pos = start + 2 + 12 * index
        tag, kind, n, value = struct.unpack_from("<HHII", tiff, pos)
        size = n * {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1}.get(kind, 1)
        address = value if size > 4 else pos + 8
        assert tag not in entries and address + size <= len(tiff)
        entries[tag] = tiff[address:address + size]
    return entries


def inspect_tiff(tiff, gps=False, stripped=False):
    assert tiff[:4] == b"II*\0"
    tags = directory(tiff, struct.unpack_from("<I", tiff, 4)[0])
    assert struct.unpack("<HHH", tags[258]) == (16, 16, 16)
    assert struct.unpack("<H", tags[262])[0] == 2
    assert (0x8825 in tags) == gps
    width, height = (struct.unpack("<I", tags[tag])[0] for tag in (256, 257))
    strips = list(struct.iter_unpack("<I", tags[273]))
    sizes = list(struct.iter_unpack("<I", tags[279]))
    assert len(strips) == len(sizes) and sum(n for n, in sizes) == width * height * 6
    assert all(pos + n <= len(tiff) for (pos,), (n,) in zip(strips, sizes))
    if stripped:
        assert not {0x010F, 0x0110, 0x8769, 0x8825, 0x8773, 0x02BC}.intersection(tags)
        return
    exif = directory(tiff, struct.unpack("<I", tags[0x8769])[0])
    assert tags[0x010F].rstrip(b"\0") == b"SONY" and tags[0x0110].startswith(b"ILCE-7RM4")
    assert exif[0xA434].rstrip(b"\0") and struct.unpack("<H", exif[0x8827][:2])[0]
    assert 0x829A in exif and struct.unpack("<H", exif[0xA001]) == (1,)


def synthetic_exif():
    # Three IFDs, with make, model, lens, ISO, exposure and a GPS version.
    def ifd(entries):
        return (struct.pack("<H", len(entries)) +
                b"".join(struct.pack("<HHII", *entry) for entry in entries) + bytes(4))

    root = ifd([(271, 2, 5, 122), (272, 2, 10, 127), (0x8769, 4, 1, 62), (0x8825, 4, 1, 104)])
    photo = ifd([(0x829A, 5, 1, 145), (0x8827, 3, 1, 400), (0xA434, 2, 8, 137)])
    gps = ifd([(0, 1, 4, 0x0302)])
    data = (b"Exif\0\0II*\0\x08\0\0\0" + root + photo + gps +
            b"SONY\0ILCE-7RM4\0FE 50mm\0" + struct.pack("<II", 1, 125))
    return b"\xff\xe1" + struct.pack(">H", len(data) + 2) + data


def main():
    with tempfile.TemporaryDirectory() as root, serve(Path("./soret-server"), root) as port:
        plain = upload(port, "one.png", png(21))
        jpeg = export(port, f"/api/photos/{plain}/export", strip_metadata=True)
        photo = upload(port, "%C3%A9t%C3%A9%E2%80%AE.jpg", jpeg[:2] + synthetic_exif() + jpeg[2:])
        path = f"/api/photos/{photo}/export"
        inspect_tiff(export(port, path, format="tiff"), gps=True)
        inspect_tiff(export(port, path, format="tiff", strip_gps=True))
        inspect_tiff(export(port, path, format="tiff", strip_metadata=True), stripped=True)
        for fmt in ("jpeg", "png", "webp", "avif", "jxl", "tiff"):
            opts = dict(format=fmt, quality=92, max_edge=64, strip_gps=True)
            blob = export(port, "/api/export/batch", photo_ids=[photo, photo], **opts)
            with zipfile.ZipFile(BytesIO(blob)) as archive:
                assert archive.testzip() is None and len(set(archive.namelist())) == 2
                single = export(port, path, **opts)
                for entry in archive.infolist():
                    assert entry.compress_type == zipfile.ZIP_STORED and "été." in entry.filename
                    assert "\u202e" not in entry.filename
                    assert archive.read(entry) == single and entry.CRC == zlib.crc32(single)
            print("PASS", fmt, "ZIP names, payloads and CRC")
        # Shorten the last rational value while keeping the APP1 framing valid.
        app1 = synthetic_exif()[:-1]
        app1 = app1[:2] + struct.pack(">H", len(app1) - 2) + app1[4:]
        broken = upload(port, "broken.jpg", jpeg[:2] + app1 + jpeg[2:])
        for fmt in ("jpeg", "tiff"):
            blob = export(port, "/api/export/batch", photo_ids=[photo, broken], format=fmt, strip_gps=True)
            with zipfile.ZipFile(BytesIO(blob)) as archive:
                assert archive.testzip() is None and len(archive.namelist()) == 2
                clean = archive.read(archive.namelist()[1])
                if fmt == "tiff":
                    inspect_tiff(clean, stripped=True)
                else:
                    assert clean.startswith(b"\xff\xd8") and b"Exif\0\0" not in clean
        print("PASS malformed EXIF dropped in mixed JPEG and TIFF batches")
        if os.environ.get("SORET_RAWS_DIR"):
            raw = next(Path(os.environ["SORET_RAWS_DIR"]).glob("*.ARW"))
            photo = upload(port, raw.name, raw.read_bytes())
            tiff = export(port, f"/api/photos/{photo}/export", format="tiff", strip_gps=True, max_edge=1024)
            inspect_tiff(tiff)
            print("PASS", raw.name, "16-bit TIFF camera, lens, exposure, ISO, no GPS pointer")


if __name__ == "__main__":
    main()
