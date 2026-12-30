#!/usr/bin/env python3
"""Exercise a fresh local Soret catalog. Requires built binaries and Python 3.9+."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import ctypes
import http.client
import json
import math
import os
from pathlib import Path
import random
import shutil
import signal
import socket
import statistics
import struct
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlencode
import zlib

ROOT = Path(__file__).resolve().parents[1]
SUFFIX = ".exe" if os.name == "nt" else ""
SERVER = ROOT / ("soret-server" + SUFFIX)
DESKTOP = ROOT / ("soret-desktop" + SUFFIX)
MIB = 1024 ** 2
PNG = b"\x89PNG\r\n\x1a\n"


def check(value, message):
    if not value:
        raise RuntimeError(message)


def rss_reader(process):
    """Return a lightweight resident-size probe for the child, in MiB."""
    if sys.platform == "darwin":
        proc_pidinfo = ctypes.CDLL("/usr/lib/libproc.dylib").proc_pidinfo
        # PROC_PIDTASKINFO starts with virtual size, resident size (both uint64).
        info = (ctypes.c_uint64 * 12)()

        def read():
            n = proc_pidinfo(process.pid, 4, 0, ctypes.byref(info), ctypes.sizeof(info))
            return info[1] / MIB if n >= 16 else 0
    elif os.name == "nt":
        class Counters(ctypes.Structure):
            _fields_ = [("size", ctypes.c_uint32), ("faults", ctypes.c_uint32),
                        ("peak", ctypes.c_size_t), ("resident", ctypes.c_size_t),
                        ("other", ctypes.c_size_t * 6)]

        info = Counters()
        info.size = ctypes.sizeof(info)
        handle = ctypes.c_void_p(int(process._handle))
        memory_info = ctypes.windll.psapi.GetProcessMemoryInfo

        def read():
            ok = memory_info(handle, ctypes.byref(info), info.size)
            return info.resident / MIB if ok else 0
    else:
        statm = Path(f"/proc/{process.pid}/statm")
        page = os.sysconf("SC_PAGE_SIZE")

        def read():
            try:
                return int(statm.read_text().split()[1]) * page / MIB
            except (FileNotFoundError, ProcessLookupError):
                return 0
    return read


@contextmanager
def measure(process):
    read = rss_reader(process)
    stop = threading.Event()
    stats = {"peak": 0}

    def sample():
        while not stop.is_set():
            stats["peak"] = max(stats["peak"], read())
            stop.wait(0.01)

    thread = threading.Thread(target=sample, daemon=True)
    thread.start()
    start = time.perf_counter()
    try:
        yield stats
    finally:
        stats["seconds"] = time.perf_counter() - start
        stop.set()
        thread.join()
    check(stats["peak"] > 0, "RSS sampling failed")


class Client:
    def __init__(self, port):
        self.port = port

    def request(self, path, body=None, timeout=120):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            headers = {}
            if isinstance(body, bytes):
                headers["X-Soret-Client"] = "1"
            elif body is not None:
                body = json.dumps(body).encode()
                headers["Content-Type"] = "application/json"
            conn.request("GET" if body is None else "POST", path, body, headers)
            res = conn.getresponse()
            data = res.read()
            if res.status != 200:
                raise RuntimeError(f"{path} returned HTTP {res.status} {data[:500]!r}")
            return data
        finally:
            conn.close()

    def page(self, **params):
        return json.loads(self.request("/api/photos?" + urlencode(params)))


@contextmanager
def server(data, binary=SERVER, web=None):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    client = Client(port)
    command = [binary, "--data", data, "--port", str(port)]
    if web:
        command.extend(["--web", web])
    process = subprocess.Popen(command, cwd=binary.parent)
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            check(process.poll() is None, "Soret server exited during startup")
            try:
                client.request("/health", timeout=2)
                break
            except ConnectionRefusedError:
                time.sleep(0.05)
        else:
            raise TimeoutError("Server startup")
        yield client, process
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def make_png(index):
    """Deterministic textured panoramas and portraits at photographic resolutions."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rng = random.Random(index)
    w, h = rng.choice([(1600, 1066), (1080, 1920), (2048, 1366), (1536, 1024)])
    # Vary both colour and geometry. Reuse scanline sections to keep setup cheap.
    ramp = bytes((i * (index % 9 + 1) // 32 + index) % 256 for i in range(w * 3))
    colors = rng.randbytes(3 * w)
    horizon = rng.randint(h // 4, h * 3 // 4)
    rows = bytearray()
    for y in range(h):
        offset = int(w * (1 + math.sin(y / 83 + index)) / 3) * 3
        width = int(w * (1 + math.cos(y / 97 + index)) / 7) * 3
        band = colors if y > horizon else ramp
        rows.extend(b"\0" + ramp[offset:] + ramp[:offset])
        if width:
            rows[-width:] = band[:width]
    header = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return PNG + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows, 1)) + chunk(b"IEND", b"")


def fixtures(root, count, raws_dir, raw_count):
    sources = sorted(raws_dir.iterdir()) if raws_dir else []
    raws = [p for p in sources if p.is_file() and p.suffix.lower() == ".arw"]
    photos = [p for p in sources if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg")] + raws
    check(not raws_dir or raws, f"No Sony ARW files in {raws_dir}")
    nraw = raw_count
    if nraw is None:
        nraw = min(count, max(1, count // 40, min(len(raws), count // 3))) if raws else 0
    njpeg = (count - nraw) // 2
    print(f"Preparing {nraw} ARWs from {min(nraw, len(raws))} sources, {njpeg} JPEGs, "
          f"{count - njpeg - nraw} PNGs", flush=True)
    folder = root / "input"
    folder.mkdir()
    for i in range(nraw):
        copy = folder / f"sony-{i:06}.ARW"
        shutil.copyfile(raws[i % len(raws)], copy)
        # TIFF offsets and sensor data stay intact. Only touch the disposable copy.
        with copy.open("ab") as f:
            f.write(f"Soret stress {i:06}".encode())
    if njpeg:
        # Use Soret's own JPEG codec in an isolated catalog, outside all measurements.
        # Develop different sizes and exposures from real photos when available.
        with server(root / "seeds") as (client, _):
            seeds = []
            for i in range(min(njpeg, 8)):
                source = photos[i].read_bytes() if i < len(photos) else make_png(count + i)
                name = photos[i].suffix if i < len(photos) else ".png"
                item = json.loads(client.request(f"/api/upload?filename=seed{i}{name}", source))
                seeds.append(item["meta"]["id"])
            for i in range(njpeg):
                photo = seeds[i % len(seeds)]
                body = {"max_edge": 1280 + i * 71 % 769,
                        "recipe": {"tone": {"exposure_ev": ((i * 17 % 41) - 20) / 15}}}
                data = client.request(f"/api/photos/{photo}/develop", body)
                check_jpeg(data)
                # Include a unique JPEG comment even for clipped or identical seeds.
                marker = struct.pack(">HHQ", 0xfffe, 10, i)
                (folder / f"photo-{i:06}.jpg").write_bytes(data[:2] + marker + data[2:])
    for i in range(count - nraw - njpeg):
        (folder / f"scene-{i:06}.png").write_bytes(make_png(i))
    return folder, nraw


def check_jpeg(data):
    check(data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9") and len(data) > 512,
          f"Invalid JPEG ({len(data)} bytes)")


def check_blobs(data, photos):
    for item in photos:
        photo = item["id"]
        shard = Path(photo[:2]) / photo[2:4]
        for bucket in ("thumbs", "previews"):
            check_jpeg((data / bucket / shard / (photo + ".jpg")).read_bytes())
        if item["is_raw"]:
            smart = (data / "smart" / shard / (photo + ".hsp1")).read_bytes()
            check(item["has_smart_preview"] and smart.startswith(b"HSP1") and len(smart) > 18 and
                  zlib.crc32(smart[16:], zlib.crc32(smart[:12])) == int.from_bytes(smart[12:16], "little"),
                  f"Invalid smart preview for {photo}")


def seed_edits(client, ids, hero):
    # Ensure stars/date searches have hits, and make the intended RAW the first
    # photo in the desktop's default date-descending page.
    operations = []
    for i, photo in enumerate(ids):
        for kind, value in (("SetRating", 5 if i % 5 == 0 else 2),
                            ("SetCapturedAt", "2030-01-01T00:00:00" if photo == hero else
                             f"2024-{i % 12 + 1:02}-{i % 28 + 1:02}T10:00:00")):
            operations.append({"op_id": f"stress-{len(operations)}", "client_id": "stress",
                               "timestamp_ms": 1, "photo_id": photo, "kind": {kind: {"0": value}}})
    for i in range(0, len(operations), 250):
        batch = operations[i:i + 250]
        reply = json.loads(client.request("/api/ops", {"ops": batch}))
        check(len(reply["applied"]) == len(batch), "Could not seed ratings and dates")


def latency(label, times):
    p95 = sorted(times)[math.ceil(0.95 * len(times)) - 1]
    print(f"{label:24} median {statistics.median(times):7.2f} ms  p95 {p95:7.2f} ms  n={len(times)}")
    return p95


def develop(client, photo):
    # Change one slider on the same photo, as a sequence of interactive previews.
    samples, frames = [], set()
    for step in range(-10, 11):
        body = {"max_edge": 1024, "recipe": {"tone": {"exposure_ev": step / 10}}}
        start = time.perf_counter()
        data = client.request(f"/api/photos/{photo}/develop", body, timeout=15)
        samples.append((time.perf_counter() - start) * 1000)
        check_jpeg(data)
        frames.add(zlib.crc32(data))
    check(len(frames) > 1, "Exposure changes did not affect the preview")
    check(latency("Develop exposure", samples) < 2000, "Develop p95 exceeded 2 seconds")


def browse(client, ids, nraw, hero):
    count = len(ids)
    cases = [("all", {"q": ""}, count), ("raw:true", {"q": "raw:true"}, nraw),
             ("stars:>=4", {"q": "stars:>=4"}, math.ceil(count / 5)),
             ("date:2024", {"q": "date:2024"}, count - 1),
             ("similar", {"q": "similar:" + hero}, None),
             ("name_asc", {"sort": "name_asc"}, count),
             ("rating_desc", {"sort": "rating_desc"}, count), ("facets", {}, count)]
    for label, params, expected in cases:
        samples = []
        for _ in range(20):
            start = time.perf_counter()
            result = (json.loads(client.request("/api/facets")) if label == "facets"
                      else client.page(limit=60, **params))
            samples.append((time.perf_counter() - start) * 1000)
            if expected is not None:
                check(result["total"] == expected, f"Wrong count for {label}, got {result['total']}")
            if "sort" in params:
                field = "rating" if label == "rating_desc" else "filename"
                values = [item[field] for item in result["items"]]
                check(values == sorted(values, reverse=field == "rating"), f"Incorrect {label} order")
            if label == "similar":
                check(result["total"] >= 1, "No similarity match for reference")
            if label == "facets":
                check(sum(result["ratings"]) == count, "Incomplete rating facets")
        latency(label, samples)
    def tile(item):
        check_jpeg(client.request(f"/api/photos/{item['id']}/thumb"))

    pages, ordered = [], []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for offset in range(0, count, 24):
            start = time.perf_counter()
            page = client.page(offset=offset, limit=24)
            check(len(page["items"]) == min(24, count - offset), "Incomplete grid page")
            list(pool.map(tile, page["items"]))
            pages.append((time.perf_counter() - start) * 1000)
            ordered.extend(page["items"])
    check(len(ordered) == count and {p["id"] for p in ordered} == set(ids), "Pagination lost photos")
    check(ordered[0]["id"] == hero and sum(p["is_raw"] for p in ordered) == nraw, "Unexpected RAW selection")
    latency("Grid scroll + thumbnails", pages)
    return ordered


def burst(client, process, photos):
    def fetch(i):
        start = time.perf_counter()
        if i % 4 == 0:
            page = client.page(offset=i * 17 % len(photos), limit=50)
            check(page["total"] == len(photos) and page["items"], "Invalid grid page")
        else:
            photo = photos[(i // 4) * 37 % len(photos)]["id"]
            kind = ("", "thumb", "preview", "develop")[i % 4]
            body = {"recipe": {"tone": {"exposure_ev": 0.5}}, "max_edge": 512} if kind == "develop" else None
            check_jpeg(client.request(f"/api/photos/{photo}/{kind}", body))
        return (time.perf_counter() - start) * 1000

    samples, settled = [], []
    read = rss_reader(process)
    with measure(process) as stats, ThreadPoolExecutor(max_workers=12) as pool:
        for _ in range(4):
            samples.extend(pool.map(fetch, range(160)))
            time.sleep(0.2)
            settled.append(round(read(), 1))
    latency("HTTP burst (12 workers)", samples)
    print(f"Burst peak {stats['peak']:.1f} MiB, RSS after each round {settled} MiB", flush=True)
    check(stats["peak"] < 4096 and min(settled) > 0 and settled[-1] < settled[0] + 512,
          "RSS exceeded 4 GiB or grew by 512 MiB after warmup")


def render(root, data, view, expected):
    out = root / (view + ".png")
    command = [DESKTOP, "--data", data, "--view", view, "--headless-render", out]
    with subprocess.Popen(command, stderr=subprocess.PIPE) as process:
        with measure(process) as stats:
            try:
                log = process.communicate(timeout=180)[1].decode(errors="replace")
            except BaseException:
                process.kill()
                process.wait()
                raise
    # Soret rejects missing textures and blank GPU readbacks before encoding.
    check(process.returncode == 0 and "deviation" in log and expected in log, f"{view} failed\n{log}")
    check(stats["peak"] <= 768, f"{view} RSS exceeded 768 MiB ({stats['peak']:.1f} MiB)")
    frame = out.read_bytes()
    check(frame.startswith(PNG) and len(frame) > 16384 and b"IEND" in frame[-12:], f"Invalid {view} PNG")
    print(f"{view:12} {stats['seconds'] * 1000:.1f} ms  peak {stats['peak']:.1f} MiB  {log.strip()}", flush=True)


def run(root, count, raws_dir, raw_count):
    folder, nraw = fixtures(root, count, raws_dir, raw_count)
    data = root / "catalog"
    with server(data) as (client, process):
        print("Importing folder…", flush=True)
        with measure(process) as stats:
            report = json.loads(client.request("/api/import/folder", {"path": str(folder), "recursive": True},
                                               timeout=max(1800, nraw * 10)))
        ids = report["photo_ids"]
        check(report["added"] == count == len(ids) == len(set(ids)) and
              not any(report[k] for k in ("failed", "skipped", "ignored", "storage_errors")),
              f"Import incomplete, added {report['added']}, errors {report['errors'][:5]}")
        print(f"Imported {count} distinct photos in {stats['seconds']:.2f} s "
              f"({count / stats['seconds']:.2f} photos/s), peak {stats['peak']:.1f} MiB", flush=True)
        check(stats["peak"] <= 1536, "Import RSS exceeded 1536 MiB")
        hero = client.page(q="raw:true" if nraw else "", limit=1)["items"][0]["id"]
        seed_edits(client, ids, hero)
        photos = browse(client, ids, nraw, hero)
        check_blobs(data, photos)
        print(f"Verified {count} thumbnails, {count} previews and {nraw} HSP1 files", flush=True)
        develop(client, hero)
        burst(client, process, photos)
    render(root, data, "grid", "")
    render(root, data, "loupe", "HSP1" if nraw else "JPEG")
    render(root, data, "loupe1to1", "1:1 RAW" if nraw else "1:1 RGB")
    if count >= 2:
        render(root, data, "compare", "HSP1" if nraw else "JPEG")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=1000)
    parser.add_argument("--raw-count", type=int, help="number of ARW copies within --count")
    parser.add_argument("--raws-dir", type=Path, default=os.environ.get("SORET_RAWS_DIR") or None)
    parser.add_argument("--keep-dir", action="store_true", help="keep inputs, catalogs and screenshots")
    args = parser.parse_args()
    if args.count < 1:
        parser.error("--count must be positive")
    if args.raw_count is not None and not 0 <= args.raw_count <= args.count:
        parser.error("--raw-count must be between zero and --count")
    if args.raw_count and not args.raws_dir:
        parser.error("--raw-count requires --raws-dir or SORET_RAWS_DIR")
    check(SERVER.is_file() and DESKTOP.is_file(), "Build soret-server and soret-desktop first")
    if not args.raws_dir:
        print("No --raws-dir or SORET_RAWS_DIR supplied. Testing raster 1:1 without RAW coverage.")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    root = Path(tempfile.mkdtemp(prefix="soret-stress-")).resolve()
    try:
        run(root, args.count, args.raws_dir, args.raw_count)
    finally:
        if args.keep_dir:
            print(f"Retained {root}")
        else:
            shutil.rmtree(root)


if __name__ == "__main__":
    main()
