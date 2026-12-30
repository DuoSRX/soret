"""Exercise the actual reactor and worker pool on loopback with a temporary catalog."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import threading
import time
import zlib

SERVER = Path("soret-server.exe" if os.name == "nt" else "soret-server")


def png(index):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    row = bytes([0]) + bytes([index * 5, 100, 70]) * 512
    return (b"\x89PNG\r\n\x1a\n" +
            chunk(b"IHDR", struct.pack(">IIBBBBB", 512, 384, 8, 2, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(row * 384)) + chunk(b"IEND", b""))


def request(port, method, path, body=None, headers=None, barrier=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
    try:
        conn.connect()
        if barrier:
            barrier.wait(timeout=15)
        conn.request(method, path, body=body, headers=headers or {})
        res = conn.getresponse()
        return res.status, res.read(), res.getheader("ETag")
    finally:
        conn.close()


@contextmanager
def serve(binary, root):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    proc = subprocess.Popen([str(binary.resolve()), "--data", root, "--port", str(port)])
    try:
        for _ in range(200):
            if proc.poll() is not None:
                raise RuntimeError(f"server exited with {proc.returncode}")
            try:
                if request(port, "GET", "/health")[0] == 200:
                    break
            except ConnectionRefusedError:
                time.sleep(0.05)
        else:
            raise TimeoutError("server startup")
        yield port
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def burst(port, ids, rev):
    barrier = threading.Barrier(len(ids))

    def tile(photo_id):
        path = f"/api/photos/{photo_id}/thumb?rev={rev}"
        status, data, tag = request(port, "GET", path, barrier=barrier)
        if status == 200:
            assert data.startswith(b"\xff\xd8") and tag == f'"{photo_id}-thumb-{rev}-heme-develop-v1"'
        return status

    with ThreadPoolExecutor(max_workers=len(ids)) as pool:
        statuses = Counter(pool.map(tile, ids))
    print(f"revision {rev}, simultaneous thumbnails {dict(statuses)}", flush=True)
    assert statuses == {200: len(ids)}


def slow_upload(port, path):
    size = path.stat().st_size
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
    try:
        conn.putrequest("POST", "/api/upload?filename=slow.ARW")
        conn.putheader("X-Soret-Client", "1")
        conn.putheader("Content-Length", str(size))
        conn.endheaders()
        start = time.monotonic()
        with path.open("rb") as raw:
            for i in range(66):
                time.sleep(max(0, start + i - time.monotonic()))
                conn.send(raw.read(size * (i + 1) // 66 - size * i // 66))
        response = conn.getresponse()
        data = response.read()
        print(f"paced RAW upload {size} bytes, {time.monotonic() - start:.1f}s, HTTP {response.status}", flush=True)
        assert response.status == 200 and json.loads(data)["meta"]["byte_size"] == size
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, default=SERVER)
    parser.add_argument("--slow-raw", type=Path, help="also upload this RAW over 65 seconds")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="soret-http-") as root:
        with serve(args.binary, root) as port:
            assert request(port, "GET", "/health", headers={"Host": f"evil.test:{port}"})[0] == 403
            assert request(port, "POST", "/api/upload", b"untrusted")[0] == 403
            ids = []
            for i in range(40):
                status, data, _ = request(port, "POST", f"/api/upload?filename={i}.png",
                                          png(i), {"X-Soret-Client": "1"})
                assert status == 200, (status, data[:200])
                ids.append(json.loads(data)["meta"]["id"])
            assert len(set(ids)) == 40
            burst(port, ids, 0)
            ops = [{"op_id": str(i), "client_id": "burst", "timestamp_ms": 1, "photo_id": photo_id,
                    "kind": {"SetRecipe": {"0": {"tone": {"exposure_ev": 1}}}}}
                   for i, photo_id in enumerate(ids)]
            status, data, _ = request(port, "POST", "/api/ops", json.dumps({"ops": ops}),
                                      {"Content-Type": "application/json"})
            assert status == 200 and len(json.loads(data)["applied"]) == 40
            burst(port, ids, 1)
            if args.slow_raw:
                slow_upload(port, args.slow_raw)
            before = json.loads(request(port, "GET", "/api/sync?limit=1")[1])
        with serve(args.binary, root) as port:
            after = json.loads(request(port, "GET", "/api/sync?limit=1")[1])
            assert before == after and not after["reset_required"]
            print(f"restart preserved epoch and sequence {after['seq']}", flush=True)


if __name__ == "__main__":
    main()
