#!/usr/bin/env python3
"""Exercise the built desktop and server together, optionally from a release archive."""
import argparse
import os
from pathlib import Path
import plistlib
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

from stress_test import PNG, ROOT, SUFFIX, check, check_jpeg, server


def check_png(path):
    image = path.read_bytes()
    check(image.startswith(PNG), "Missing PNG signature")
    offset = len(PNG)
    pixels = bytearray()
    while offset < len(image):
        length, kind = struct.unpack_from(">I4s", image, offset)
        payload = image[offset + 8:offset + 8 + length]
        crc, = struct.unpack_from(">I", image, offset + 8 + length)
        check(zlib.crc32(kind + payload) == crc, f"Damaged {kind!r} chunk")
        if offset == len(PNG):
            check(kind == b"IHDR", "Missing PNG header")
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", payload)
            check(width and height and (depth, color, interlace) == (8, 2, 0), "Expected RGB8 PNG")
        if kind == b"IDAT":
            pixels.extend(payload)
        offset += length + 12
        if kind == b"IEND":
            check(not length and offset == len(image), "Invalid PNG end")
            check(len(zlib.decompress(pixels)) == (width * 3 + 1) * height, "Incomplete PNG scanlines")
            print(f"Verified {width} x {height} desktop PNG ({len(image)} bytes)")
            return
    raise RuntimeError("Missing PNG end")


def smoke(root, work, packaged):
    for tool in ("soret-mcp", "soret-cli"):
        help_text = subprocess.check_output([root / (tool + SUFFIX), "--help"], cwd=root,
                                            stderr=subprocess.STDOUT, timeout=15)
        check(tool.encode() in help_text and b"--server" in help_text and b"--data" in help_text and b"--control" in help_text,
              f"Missing {tool} usage")
    desktop = root / ("soret-desktop" + SUFFIX)
    if sys.platform == "darwin":
        app = (root if packaged else root / "dist") / "Soret.app"
        subprocess.run(["codesign", "--verify", "--strict", "--deep", app], check=True)
        desktop = app / "Contents/MacOS/soret-desktop"
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        commands = subprocess.check_output(["otool", "-l", desktop], text=True)
        minimum = re.search(r"^\s*minos\s+(\S+)", commands, re.MULTILINE)
        check(minimum and minimum[1] == info["LSMinimumSystemVersion"], "Wrong macOS deployment target")
        check("CFBundleDocumentTypes" not in info, "The app cannot handle Finder open-file events")
        if packaged and os.environ.get("SORET_VERSION"):
            version = re.split(r"[-+]", os.environ["SORET_VERSION"].lstrip("v"))[0]
            check(info["CFBundleShortVersionString"] == info["CFBundleVersion"] == version,
                  "Bundle version does not match the release tag")
    elif os.name == "nt":
        # The PE optional header's Subsystem must be IMAGE_SUBSYSTEM_WINDOWS_GUI.
        exe = desktop.read_bytes()
        pe, = struct.unpack_from("<I", exe, 0x3c)
        check(struct.unpack_from("<H", exe, pe + 24 + 68)[0] == 2, "Desktop has a console subsystem")
    elif packaged:
        libs = subprocess.check_output(["ldd", desktop], text=True)
        check(str(root / "lib/libwgpu_native.so") in libs, "Renderer was not loaded from the archive")

    # PowerShell may return immediately for GUI programs. Wait on the actual
    # child and supply redirected handles even when there is no parent console.
    data, out = work / "catalog", work / "grid.png"
    for args in (["--help"], ["--data", data, "--import", ROOT / "scripts/ci_fixture.png",
                              "--headless-render", out]):
        result = subprocess.run([desktop, *args], cwd=root, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
        print(result.stdout.decode(errors="replace"), end="")
        result.check_returncode()
        if args[0] == "--help":
            check(b"--headless-render" in result.stdout and b"--control" in result.stdout, "No help text on redirected output")
    check_png(out)
    web = root / "web" if packaged else None
    with server(data, root / ("soret-server" + SUFFIX), web) as (client, _):
        page = client.page(limit=1)
        check(page["total"] == 1, "Server did not reopen the imported photo")
        check_jpeg(client.request(f"/api/photos/{page['items'][0]['id']}/thumb"))
        if packaged:
            check(client.request("/soret.wasm").startswith(b"\0asm"), "Missing browser editor")
    print("Verified server and desktop in", root)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="soret-smoke-") as tmp:
        work = Path(tmp).resolve()
        root = ROOT
        if args.archive:
            unpacked = work / "extracted"
            shutil.unpack_archive(args.archive, unpacked)
            root, = unpacked.iterdir()
            check(root.is_dir() and root.name.startswith("soret-"), "Expected a single Soret folder")
        smoke(root, work, bool(args.archive))


if __name__ == "__main__":
    main()
