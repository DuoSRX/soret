<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-dark.svg" width="192" height="64" alt="Soret">
  </picture>
</p>

<p align="center">
  Local-first photo library, non-destructive RAW developer, and browser editor written in <a href="https://github.com/anomalyco/blood">Blood</a>.
</p>

<p align="center">
  <a href="#download-and-run">Download</a> ·
  <a href="#what-it-does">Features</a> ·
  <a href="#camera-raw-support">RAW Support</a> ·
  <a href="#agent-and-cli-automation">MCP &amp; CLI</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <img src="assets/screenshots/develop.jpg" alt="Soret Desktop showing split before/after RAW development of a 61 MP Sony ARW sunset" width="100%">
</p>

Soret is a fast, native alternative to Lightroom that runs completely offline on your own files. It comes as a GPU-rendered desktop app for macOS, Linux, and Windows, a self-hostable catalog server with a WebAssembly browser editor, and a native MCP server and CLI for AI-assisted culling and editing.

Originals are never modified. Every edit lives in an append-only sync log (`sync.ndjson`), and the same linear Display P3 imaging engine ([Heme](https://github.com/DuoSRX/heme)) runs natively on desktop, on the server, and inside the browser.

## Measured numbers

Measured on Apple Silicon against real 61 MP Sony A7R IV `.ARW` files (9504 × 6336) and a 1,000-photo mixed library:

| Metric | Measured |
| --- | --- |
| Desktop binary (`soret-desktop`) | 8.4 MB native executable, no Electron or runtime |
| Browser editor (`web/soret.wasm`) | 1.6 MB WebAssembly module, zero host imports |
| Catalog search and filter queries | 0.26–0.43 ms median across 1,000 photos |
| Folder import (thumbnails, previews, hashes) | 41.4 s for 1,000 photos (~24 photos/s) |
| Live develop sliders (HDR preview, Wasm) | 21 ms median frame interval, zero server round-trips |
| Live develop sliders (Desktop Loupe, 1800px) | ~28 ms per frame on 16-bit-headroom `HSP1` previews |
| 1:1 RAW panning (61 MP Sony ARW) | < 0.7 ms on warmed tiles |
| Full-resolution 61 MP RAW → JPEG export | ~3.0–3.5 s end-to-end |

## Screenshots

<table>
  <tr>
    <td><img src="assets/screenshots/grid.jpg" alt="Library Grid with RAW badges, ratings, flags, tags, and live inspector"></td>
    <td><img src="assets/screenshots/masks.jpg" alt="Local masking with composable radial gradient, ruby overlay, and local sliders"></td>
  </tr>
  <tr>
    <td align="center"><sub>Library grid, facets, quick filters, and live histogram</sub></td>
    <td align="center"><sub>Composable local masks with ruby overlay</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="assets/screenshots/compare.jpg" alt="Side-by-side Compare view with locked pan and independent culling"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Side-by-side Compare view with locked 1:1 pan and independent culling</sub></td>
  </tr>
</table>

## What it does

### Library and culling
- Content-addressed local library stored in `~/Pictures/Soret Library` by default, with automatic deduplication and trash/restore.
- Star ratings (0–5), Pick/Reject flags, color labels, titles, captions, tags, albums, capture-date shifting, and auto-advance culling.
- Virtual copies (independent non-destructive recipes sharing one original) and burst stacking (manual or timestamp auto-stack, stack cover selection, collapse/expand).
- Fast query language (`stars:>=4`, `raw:true`, `flag:pick`, `camera:sony`, `lens:50mm`, `iso:>=1600`, `date:2024-05`, `edited:true`, `similar:<id>`) and saved Smart Albums.
- Virtualized grid built for large libraries, date hierarchy browsing, Filmstrip, and 2-up Compare with locked pan/zoom.

### Non-destructive darkroom
- Linear Display P3 floating-point pipeline with 4-stop highlight headroom (`HSP1` smart previews for fast editing and full-sensor 1:1 RCD demosaicing on desktop).
- White balance (Temp, Tint, Auto WB, crop-aware WB eyedropper), Tone (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Auto Tone), and RGB + Master tone curves.
- 8-band HSL color mixer, 3-way Color Grading wheels (Shadows, Midtones, Highlights, Balance, Blending), B&W conversion with 8-channel mix, Vibrance, Saturation, and built-in/custom presets.
- Detail and optics: Texture, Clarity, Dehaze, Luminance and Chroma Denoise, Sharpening with edge masking, Vignette, Film Grain, Purple/Green Defringe, and camera lens distortion/CA correction.
- Geometry: free/aspect-locked crop, straighten, 90° turns, flips, vertical/horizontal keystone, and lens distortion slider.
- Live RGB histogram, shadow/highlight clipping overlay (`J`), before/after toggle (`\`), split-screen view (`|`), selective Copy/Paste settings, and per-photo Undo/Redo.

### Local masks and spot removal
- Heal and Clone spot removal with automatic patch source suggestion and draggable target/source pins.
- Five mask types — Linear Gradient, Radial Gradient, Brush, Luminance Range, and Color Range — with Add, Subtract, and Intersect composition, mask inversion, ruby overlay (`O`), and 15 local adjustments per mask.

### Export and multi-device editing
- Full-resolution export to JPEG, PNG, WebP, AVIF, JPEG XL, and 16-bit TIFF, plus batch ZIP download, saved export presets, resize limits, and optional GPS or full metadata stripping.
- Run `soret-server` to edit the same library from any browser on your LAN (real-time SSE sync, durable offline outbox, client-side WebAssembly rendering) or connect multiple desktop clients to one server.

### Agent and CLI automation
- Built-in pure-Blood MCP server (`soret-mcp`, 28 tools + MCP resources) and scriptable CLI (`soret-cli`).
- Works headless against a catalog folder, remotely against `soret-server`, or attached to a live `soret-desktop --control auto` window where edits land in real time with native `Cmd+Z` Undo and live GPU screenshots.

## Download and run

Grab the archive for your platform from [GitHub Releases](https://github.com/DuoSRX/soret/releases) (macOS arm64, Linux x86_64, Windows x86_64).

- **macOS:** open `Soret.app`. It is ad-hoc signed without Apple notarization; if Gatekeeper blocks first launch, check the checksum and allow it in System Settings → Privacy & Security → Open Anyway (or `xattr -dr com.apple.quarantine Soret.app`).
- **Windows:** run `soret-desktop.exe`.
- **Linux:** run `./soret-desktop` (keep the bundled `lib/` directory beside the executable).

On first launch, click **Import a folder…** or pass a folder on the command line:

```sh
./soret-desktop ~/Pictures/Trip
```

To serve the browser editor from the same library (only one process can open a data directory directly):

```sh
./soret-server --data ~/Pictures/"Soret Library" --web ./web
# Open http://127.0.0.1:8090 in a browser, or connect Desktop:
./soret-desktop --server http://127.0.0.1:8090
```

## Camera RAW support

Sony `.ARW` and Bayer `.DNG` files decode with Soret's built-in pure-Blood decoder (`heme.raw`), alongside JPEG, PNG, WebP, AVIF, JPEG XL, TIFF, GIF, BMP, QOI, and HEIC.

For other cameras — Canon (CR2, CR3, CRW), Fujifilm (RAF Bayer and X-Trans), Nikon (NEF, NRW), Olympus/OM (ORF), Panasonic (RW2), Leica (RWL), Pentax (PEF), Hasselblad (3FR, FFF), Samsung (SRW), Phase One (IIQ), Sigma (X3F), and Apple ProRAW / non-Bayer DNG — install [LibRaw](https://www.libraw.org/) 0.21 or 0.22 and restart Soret:

| Platform | Install LibRaw |
| --- | --- |
| macOS | `brew install libraw` |
| Ubuntu 24.04 | `sudo apt install libraw23t64` |
| Windows | Place 64-bit `raw_r.dll` or `raw.dll` (and its dependencies) next to each `.exe`, or set `SORET_LIBRAW_PATH` |

Soret loads LibRaw dynamically at runtime with no compile-time dependency or link-time coupling, so Soret remains MIT-licensed whether or not LibRaw is installed. Set `SORET_LIBRAW_PATH` to an absolute library path to override discovery, or `SORET_LIBRAW=0` to disable it. Check `capabilities.libraw_available` in `soret-cli info` or `/health` to confirm detection.

<details>
<summary>LibRaw color pipeline and format notes</summary>

- The [runtime adapter](pkg/libraw/c/libraw_shim.c) checks for the verified 0.21/0.22 ABI, disables auto-brightness and frame-dependent white-level adjustment (`libraw_set_adjust_maximum_thr(d, 0)`), uses as-shot camera white balance with daylight `pre_mul` fallback, and rejects truncated CR3, ORF, RW2, and SubIFD sensor files.
- LibRaw outputs linear 16-bit ProPhoto RGB, which Soret converts to linear Display P3 `f32` via ProPhoto → XYZ D50 → Bradford D65 → Display P3 (`≤ 0.00081` mean absolute error against `heme.raw` on Sony ARW reference fixtures):
  ```text
   1.632564476  -0.379768609  -0.252795867
  -0.153701875   1.166713086  -0.013011210
   0.010393259  -0.062807871   1.052414612
  ```
- Import, 1:1 view, and export share a 160 MP sensor pixel limit. Camera and compression support depends on the installed LibRaw build (for example, Sigma X3F requires a LibRaw build compiled with `USE_X3FTOOLS`).
- In client/server mode, install LibRaw on the server for import and export, and on desktop clients for local 1:1 rendering.

</details>

## Agent and CLI automation

Enable live control when starting Soret Desktop:

```sh
./soret-desktop --control auto
```

Then connect an MCP client (Claude Code, Claude Desktop, Codex, Cursor) to `soret-mcp`:

```json
{
  "mcpServers": {
    "soret": {
      "command": "/path/to/soret/soret-mcp",
      "args": [
        "--control", "auto",
        "--when-closed", "error",
        "--allow-export", "/Users/you/Pictures/Exports"
      ]
    }
  }
}
```

Or drive the same catalog from the terminal with `soret-cli`:

```sh
./soret-cli --control auto ui inspect
./soret-cli --control auto query 'raw:true stars:>=4' --limit 20
./soret-cli --control auto render <ID> -o draft.jpg --set tone.exposure_ev=0.5
./soret-cli --control auto develop <ID> --set tone.exposure_ev=0.5 --set color.vibrance=16
./soret-cli --control auto contact --ids <ID1>,<ID2> -o sheet.jpg
./soret-cli --control auto ui screenshot -o window.png
./soret-cli --control auto ui undo
```

Both tools also work against a running server (`--server http://127.0.0.1:8090`) or offline against a closed catalog (`--data DIR`, add `--init` for a brand-new folder).

Security defaults:
- Live desktop control is off unless `--control` is passed. On Unix it binds a private `0600` socket; on Windows it binds loopback TCP with a 256-bit token and file-owner verification. Local-mode `--control` also exposes the unauthenticated catalog HTTP API on an ephemeral loopback port, so only enable it on a trusted machine.
- Filesystem import and export are disabled by default and confined to explicit `--allow-import` and `--allow-export` roots.
- Recipe writes are compare-and-set (`expected_recipe_rev` + catalog epoch). Active user gestures return `BUSY`, concurrent edits return `CONFLICT`, and every committed edit records a native Undo entry in Desktop.

MCP clients can also read `soret://catalog`, `soret://controls`, `soret://photo/{id}`, and `soret://photo/{id}/recipe`.

## Build from source

Requires [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26). Run `blood pkg fetch` once in the repo root.

### macOS (Apple silicon, macOS 14.4+)

Requires Xcode Command Line Tools 16.3+ and Homebrew `lld` (for `web/soret.wasm`):

```sh
brew install lld
make build         # soret-server, web/soret.wasm, soret-desktop, soret-mcp, soret-cli
make app           # ad-hoc signed dist/Soret.app
```

### Linux (x86_64, Ubuntu 24.04+)

Requires Clang 19+, LLD, Vulkan + Wayland/X11 dev headers, and [wgpu-native v29.0.1.1](https://github.com/gfx-rs/wgpu-native/releases/tag/v29.0.1.1) installed under `/usr/local/{include/webgpu,lib}` (see [.github/actions/setup-blood/action.yml](.github/actions/setup-blood/action.yml) for exact setup):

```sh
sudo apt-get install make clang-23 lld-23 libwayland-dev libx11-dev libxcb1-dev \
  libxcb-randr0-dev libxkbcommon-dev libvulkan-dev mesa-vulkan-drivers \
  libdbus-1-dev libharfbuzz-dev libfreetype-dev libfontconfig-dev \
  fonts-dejavu-core fonts-liberation xdg-utils
BLOOD_CC=clang-23 BLOOD_WASM_LD=wasm-ld-23 make build
```

### Windows (x86_64)

From a Visual Studio x64 developer shell in PowerShell 7 with LLVM (`clang`, `lld-link`, `wasm-ld`) and the Windows 10/11 SDK:

```powershell
./scripts/build.ps1           # server, desktop, MCP, CLI
./scripts/build.ps1 -Wasm     # include web/soret.wasm
./scripts/build.ps1 -Package  # build dist/soret-windows-x86_64.zip
```

<details>
<summary>Verification, stress testing, and packaging</summary>

```sh
make check                                      # blood check + blood lint
BLOOD_TEST_TIMEOUT_MS=120000 blood test --release
make test-mcp                                   # MCP stdio, resources, CLI, live Desktop
make test-web                                   # Node 22.7+, headless Firefox, HTTP burst
make test-libraw-shim                           # macOS/Linux LibRaw loader & bounds checks
SORET_RAWS_DIR=/path/to/raws make stress        # 1,000-photo import, search, HTTP & GPU render
```

To test LibRaw end-to-end against real RAWs locally, run `SORET_REQUIRE_LIBRAW=1 blood test pkg/libraw --release` (optionally with `SORET_RAWS_DIR`) or `SORET_LIBRAW_SAMPLE=/path/to/photo.RAF blood test pkg/desktop --release -k "optional LibRaw"`.

To assemble portable release archives locally on macOS or Linux, run `make build CPU=generic && scripts/package-release.sh`. Tagging `v*` triggers [.github/workflows/release.yml](.github/workflows/release.yml), which runs full 3-platform CI, packages and smoke-tests all three archives, and publishes the GitHub release with `SHA256SUMS.txt`.

</details>

## More docs

- [Desktop shortcuts and local catalog guide](pkg/desktop/README.md)
- [Server API, smart previews, and export guide](pkg/server/README.md)
- [Agent automation architecture](AGENT-AUTOMATION-PLAN.md)
- [GPU pipeline plan](GPU-PIPELINE-PLAN.md)
- [Roadmap](ROADMAP.md)

## License

[MIT](LICENSE)
