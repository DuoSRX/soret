<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-dark.svg" width="240" height="80" alt="Soret">
  </picture>
</p>

<h3 align="center">Native RAW darkroom and photo library for macOS, Linux, and Windows.</h3>

<p align="center">
  Non-destructive RAW editing and local catalog storage in a 9 MB native app.<br>
  Runs completely offline, with optional self-hosted browser sync. Written in <a href="https://github.com/anomalyco/blood">Blood</a>.
</p>

<p align="center">
  <a href="#download-and-run"><b>Download</b></a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#camera-raw-support">RAW support</a> ·
  <a href="#agent-and-cli-automation">MCP &amp; CLI</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <img src="assets/screenshots/darkroom-dark.jpg" alt="Soret's darkroom developing a 61 MP Sony ARW sunset, with a live histogram and collapsible Light, Color, Curve, and Color Grading cards" width="100%">
</p>
<p align="center"><sub>Developing a 61 MP Sony A7R IV RAW in Soret Desktop (<kbd>⌘</kbd><kbd>⇧</kbd><kbd>L</kbd> toggles dark and light themes).</sub></p>

Soret is a fast, local alternative to Lightroom built around a single catalog format and the [Heme](https://github.com/DuoSRX/heme) linear Display P3 imaging engine:

- **Desktop app:** GPU-rendered interface for culling, RAW development, local masking, and retouching.
- **Self-hosted web editor:** A lightweight server and 1.6 MB WebAssembly client for editing the same library in a browser, with live sync across machines.
- **CLI and MCP server:** Terminal commands and up to 37 MCP tools that work against a catalog on disk, a remote server, or an open desktop window.

Soret leaves your source files untouched, recording edits in an append-only log (`sync.ndjson`) shared by the desktop app, server exports, and browser client.

## Screenshots

<table>
  <tr>
    <td width="50%"><a href="assets/screenshots/library.jpg"><img src="assets/screenshots/library.jpg" alt="Justified library grid with flags, star ratings, color labels, stacks, virtual copies, albums, and a timeline bar"></a></td>
    <td width="50%"><a href="assets/screenshots/masks.jpg"><img src="assets/screenshots/masks.jpg" alt="A mask on a Shiba Inu built from brush, radial, and luminance range components, with a ruby overlay and black-and-white matte previews"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Library</b><br><sub>Native-aspect justified grid, flags and ratings, stacks, and a draggable timeline bar for filtering by date.</sub></td>
    <td valign="top"><b>Masks</b><br><sub>Brush, gradient, luminance, and color range masks with boolean operations and per-component matte previews.</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshots/test-strip.jpg"><img src="assets/screenshots/test-strip.jpg" alt="Test strip comparing a Shiba Inu edit against Golden Hour, Cine Teal, Sakura Pop, and Tri-X B&amp;W looks, with slider diffs below each strip"></a></td>
    <td width="50%"><a href="assets/screenshots/presets.jpg"><img src="assets/screenshots/presets.jpg" alt="Presets drawer with eight built-in looks rendered as thumbnails of the current photo"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Test strip</b> <kbd>T</kbd><br><sub>Side-by-side sheet comparing your edit to four distinct looks or virtual copies, showing the exact slider diffs below each strip.</sub></td>
    <td valign="top"><b>Presets</b> <kbd>⇧</kbd><kbd>P</kbd><br><sub>Built-in looks and custom presets rendered directly on thumbnails of the open photo.</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshots/spots.jpg"><img src="assets/screenshots/spots.jpg" alt="Spot removal in Heal and Clone mode removing boats from a sunset harbor, showing target and source pins alongside radius, feather, and opacity controls"></a></td>
    <td width="50%"><a href="assets/screenshots/compare.jpg"><img src="assets/screenshots/compare.jpg" alt="Compare view with two edits of the same owl photo side by side, each with its own flag and rating"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Spot removal</b> <kbd>Q</kbd><br><sub>Non-destructive Heal and Clone pins with automatic source matching, adjustable feathering, and draggable patch handles.</sub></td>
    <td valign="top"><b>Compare</b> <kbd>⇧</kbd><kbd>C</kbd><br><sub>Inspect two photos or virtual copies together using synchronized pan and independent ratings.</sub></td>
  </tr>
</table>

## Performance

Benchmarked on Apple Silicon with 61 MP Sony A7R IV `.ARW` files (9504 × 6336) and a mixed 1,000-photo catalog.

| Measurement | Result |
| --- | --- |
| Desktop app (`soret-desktop`) | 9.0 MB native executable |
| Browser editor (`web/soret.wasm`) | 1.6 MB WebAssembly module, zero host imports |
| Search and filter 1,000 photos | 0.26–0.43 ms median |
| Import 1,000 photos with thumbnails, previews, and hashes | 41.4 s (about 24 photos/s) |
| Drag a develop slider, desktop at 1800 px | about 28 ms per frame |
| Drag a develop slider, browser | 21 ms median frame interval, no server round trips |
| Pan a 61 MP RAW at 1:1 | under 0.7 ms on warmed tiles |
| Export a full-resolution 61 MP RAW to JPEG | about 3.0–3.5 s |

On macOS, Soret uses Metal for desktop development and native exports. The render-time readout shows `Metal` for GPU-rendered frames. Loupe and settled 1:1 views can display IOSurfaces directly. Enabling clipping warnings with **J** requests pixels for the red and blue overlay. Large exports use tiles with a 384 MiB GPU buffer budget per request.

Set `SORET_GPU=0` before starting the app or server to use CPU development and export. Soret also uses the CPU on other platforms and retries failed GPU work on the CPU. The browser editor always uses WebAssembly.

## Features

### Local AI tools

In **Masks**, choose **Subject**, **Background**, **Sky**, or **Object**. For Object, click the photo to pick one instance. On macOS 14.4 or later, Apple Vision handles Subject, Background, and Object without a download. Each selection saves a grayscale PNG in the recipe. Refine Edges, Feather, and mask combinations work across Desktop, server, and the WebAssembly editor without running inference again.

Open **Settings → AI Models** (⌘, or Ctrl+,) and click **Download** for AI Denoise (RAW), Sky Selection, or Subject & Object Selection. You can keep editing while the download finishes. The first download includes the local AI engine if needed. No separate installation or restart is required. On systems without Vision, Object selects the connected foreground under your click. For remote catalogs, manage models on the server host.

The CLI uses the same installer. Downloads start only on request and are verified against pinned SHA-256 hashes. Set `SORET_MODELS_DIR` to an absolute models directory to keep the engine in its sibling `runtime` folder, `SORET_ORT_PATH` to an existing absolute library path, or `SORET_AI=0` to disable inference.

```sh
./soret-cli ai status
./soret-cli ai download subject-u2netp
./soret-cli ai download sky-skyseg
./soret-cli ai download denoise-rawnind-bayer
./soret-cli --data DIR ai mask ID object --x 0.5 --y 0.5 --refine 50
./soret-cli --data DIR ai denoise ID --strength 70
```

RawNIND Bayer weights are an optional, separately licensed GPL-3.0 download. For RGB or other sensors, supply a trusted `model_rgb.onnx` in the models directory with linear RGB float32 input and output shaped `[1,3,512,512]`. Denoise stores a preview and a full-resolution derivative in the catalog. Bayer derivatives retain sensor samples so exports and 1:1 views can apply the current lens and chromatic aberration settings. Virtual copies share these files. Adjusting strength blends from the original without inference. If the derivative is missing, Soret uses the original. MCP exposes `ai_status`, `select_mask`, and `ai_denoise`.

Run AI Denoise again to replace an older Bayer cache that stored rendered RGB. If you explicitly choose an RGB model for a Bayer RAW, disabling either optics correction makes 1:1 and export fall back to the original. Choose the Bayer model to retain denoising with either correction disabled.

Desktop previews and full-resolution exports on Desktop and Server apply AI Denoise when its cached derivative is available. The browser’s WebAssembly editor shows the standard smart preview. Export through the server to see the denoised result.

### Workspace and controls

- Inspect detail at 100–800% with the Optical Loupe. Drag the Tethered Focus Box to sample a new spot, park the preview panel independently, and use **Split** to compare Before and After inside the lens.
- Dark and light themes with an optional dark mat around the photo in light mode, red or neutral edit indicators, a toggleable histogram, and an optional millisecond render-time readout.
- Eight reorderable tool cards (Light, Color, Curve, Color Grading, HSL Mixer, Detail, Optics, and Frame) whose custom order persists across your catalog.
- Collapsible cards with hover reset and per-card bypass switches for quick A/B checks, plus an **All** / **Edited** filter to hide untouched panels.
- Command bar (<kbd>⌘</kbd><kbd>K</kbd>) for finding photos, running actions, and setting values from the keyboard: type `shadows 30` to adjust a slider directly, or `export avif 80 2048` to prefill export options before confirming.

On Windows and Linux, use <kbd>Ctrl</kbd> in place of <kbd>⌘</kbd>.

### Library and culling

- Justified thumbnail grid with adjustable row height and a monthly capture-count timeline bar.
- Keyboard-driven culling with star ratings, Pick and Reject flags, color labels, tags, albums, titles, captions, and Auto-Advance.
- Virtual copies for branching alternate edits from one original, alongside manual or capture-time burst stacks.
- Structured search across EXIF, edit state, and visual similarity (`stars:>=4`, `raw:true`, `flag:pick`, `camera:sony`, `lens:50mm`, `iso:>=1600`, `date:2024-05`, `edited:true`, `similar:<id>`), with saved smart albums.
- Content-addressed storage in `~/Pictures/Soret Library` by default, skipping duplicates automatically on import and keeping deleted photos in a restorable Trash.

### Darkroom

- Floating-point linear Display P3 pipeline with four stops of highlight headroom in smart previews and full-sensor RCD demosaicing at 1:1 zoom.
- White balance with neutral eyedropper, Auto WB, tone sliders, and Auto Tone, paired with master/RGB curves, an 8-band HSL mixer, 3-way color grading wheels, and an 8-channel B&W mix.
- The **Film** card offers eight negative, slide and monochrome stocks, seven processes, and formats from 16mm to 4×5. Compare four stocks against your edit, adjust halation, bloom and grain, or import a `.cube` LUT up to 16 MiB.
- Texture, Clarity, Dehaze, luminance and chroma denoise, edge-masked sharpening, vignette, and film grain.
- Crop, straighten, flip, and keystone geometry controls, plus lens distortion, chromatic aberration, and fringe correction.
- Eight built-in looks and custom presets with a 0–200% Amount slider, plus a Test Strip view (<kbd>T</kbd>) that previews four candidates beside your current edit.
- **History** keeps the latest 200 edit steps visible for each photo and virtual copy across restarts. Hover to preview, click to restore as a new edit, or save up to 64 named snapshots.
- Live RGB histogram, clipping warnings (<kbd>J</kbd>), before/after (<kbd>&#92;</kbd>) and split view (<kbd>⇧</kbd><kbd>&#92;</kbd>), selective recipe copy and paste, and an Undo history that spans across photos.

### Masks and retouching

- Linear, Radial, Brush, Luma Range, and Color Range masks that combine via Add, Subtract, or Intersect operations and drive up to 15 local adjustments.
- **Ruby**, **Matte**, and **Off** coverage modes, with live black-and-white matte thumbnails for both the composite mask and each component.
- Heal and Clone spot tools with automatic source-patch selection and draggable target/source handles.

### Export and sync

- Full-resolution export to JPEG, PNG, WebP, AVIF, JPEG XL, and 16-bit TIFF, with size limits, saved presets, and options to strip GPS coordinates or all metadata.
- Self-hosted multi-client mode via `soret-server`: edit from any browser on your network, download batch exports as a ZIP, or connect several desktop apps to one shared library. Changes sync live, and browser edits made offline queue locally until you reconnect.

## Download and run

Download the release archive for your platform from [GitHub Releases](https://github.com/DuoSRX/soret/releases) (macOS arm64, Linux x86_64, Windows x86_64).

- **macOS:** open `Soret.app`. It is ad-hoc signed without Apple notarization; if Gatekeeper blocks first launch, check the checksum and allow it in System Settings → Privacy & Security → Open Anyway (or `xattr -dr com.apple.quarantine Soret.app`).
- **Windows:** run `soret-desktop.exe`.
- **Linux:** run `./soret-desktop` (keep the bundled `lib/` directory beside the executable).

Choose **Add Folder (In Place)…** to leave originals on disk or **Copy Photos to Library…** to store them in the library. In-place photos keep local previews for browsing and Fit edits when a drive is offline. Reconnect it for full-resolution work and export. Use the **Folders** menu to rescan, relocate, or remove a root. Removing a root leaves its files untouched.

Opening a folder directly creates a separate in-place catalog in the desktop cache.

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

`soret-mcp` exposes 30 Model Context Protocol tools plus 7 desktop controls for searching, culling, developing, masking, and exporting, while `soret-cli` provides scriptable commands for terminal workflows. Both can attach directly to a running Soret Desktop session: changes render live in the open window and push onto the native <kbd>⌘</kbd><kbd>Z</kbd> Undo stack.

In Desktop, open **Settings → Integrations** (⌘,) to enable live control and copy the MCP config.

For one session, start Desktop with the `--control` flag.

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

With Desktop and the server closed, manage a local library from the terminal. Use the registered path shown by `folders` as the old path after moving a folder.

```sh
./soret-cli --data "$HOME/Pictures/Soret Library" add-folder "/Volumes/Photos/Iceland"
./soret-cli --data "$HOME/Pictures/Soret Library" folders
./soret-cli --data "$HOME/Pictures/Soret Library" rescan
./soret-cli --data "$HOME/Pictures/Soret Library" relocate "/Volumes/Photos/Iceland" "/Volumes/Archive/Iceland"
./soret-cli --data "$HOME/Pictures/Soret Library" query 'folder:"/Volumes/Archive/Iceland/Day 1"'
```

Pass a registered path to `rescan` to limit it to one folder. Rescan leaves trashed photos in Trash. Use `remove-folder PATH` to unregister a folder and send its linked entries to Trash while leaving the files on disk. MCP `query_photos` accepts the same recursive `folder:` filter. `get_photo` reports `linked` or `managed` storage and omits local file paths.

Use `photo_history` in MCP or `GET /api/photos/{id}/history` over HTTP to read edits in commit order. MCP also provides `list_snapshots`, `save_snapshot`, `apply_snapshot`, `rename_snapshot`, and `delete_snapshot`. Refer to a snapshot by ID or unique name.

With Desktop running, use `soret-cli` to control the window.

```sh
./soret-cli --control auto ui inspect
./soret-cli --control auto query 'raw:true stars:>=4' --limit 20
./soret-cli --control auto render <ID> -o draft.jpg --set tone.exposure_ev=0.5
./soret-cli --control auto history <ID> --json
./soret-cli --control auto snapshot <ID> save "Before color"
./soret-cli --control auto develop <ID> --set tone.exposure_ev=0.5 --set color.vibrance=16
./soret-cli --control auto snapshot <ID> list
./soret-cli --control auto snapshot <ID> apply "Before color"
./soret-cli --control auto snapshot <ID> rename "Before color" "Neutral"
./soret-cli --control auto snapshot <ID> delete "Neutral"
./soret-cli --control auto contact --ids <ID1>,<ID2> -o sheet.jpg
./soret-cli --control auto ui screenshot -o window.png
./soret-cli --control auto ui undo
```

Both tools also work against a running server (`--server http://127.0.0.1:8090`) or offline against a closed catalog (`--data DIR`, adding `--init` to create a new catalog).

Security defaults:
- Live desktop control is off by default. On Unix it binds a private `0600` socket; on Windows it binds loopback TCP with a 256-bit token and file-owner verification. Live control in local mode also exposes the unauthenticated catalog HTTP API on an ephemeral loopback port, so only enable it on a trusted machine.
- Filesystem import and export are disabled by default and confined to explicit `--allow-import` and `--allow-export` roots.
- Recipe writes are compare-and-set (`expected_recipe_rev` + catalog epoch). Active user gestures return `BUSY`, concurrent edits return `CONFLICT`, and every committed edit records a native Undo entry in Desktop.

MCP clients can also read `soret://catalog`, `soret://controls`, `soret://photo/{id}`, and `soret://photo/{id}/recipe`.

## Build from source

Requires [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28). Run `blood pkg fetch` once in the repo root.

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
make test-ai-shim                               # offline loader and disabled AI checks
make test-libraw-shim                           # macOS/Linux LibRaw loader & bounds checks
SORET_RAWS_DIR=/path/to/raws make stress        # 1,000-photo import, search, HTTP & GPU render
```

Set `SORET_TEST_ORT_PATH` to an installed ONNX Runtime library when running `make test-mcp` to exercise remote denoise with a synthetic model. With `DSC07311.ARW` and `DSC05610.ARW` available, run `SORET_AI_FIXTURES=/path/to/raws BLOOD_NO_VERDICT_CACHE=1 blood test pkg/ai --release --show-output` to check Vision selections and the full Bayer identity round trip.

On a Mac with Metal, run the display stress test and compare warm slider timings and full-resolution export with a local Sony RAW file.

```sh
SORET_GPU_STRESS=1 MTL_DEBUG_LAYER=1 BLOOD_NO_VERDICT_CACHE=1 blood test pkg/desktop --release -k "Metal desktop" --show-output
for gpu in 0 1; do
  SORET_GPU=$gpu SORET_GPU_BENCH=/path/to/DSC07311.ARW BLOOD_NO_VERDICT_CACHE=1 \
    blood test pkg/desktop pkg/libraw --release -k "DSC07311" --show-output
done
```

To test LibRaw end-to-end against real RAWs locally, run `SORET_REQUIRE_LIBRAW=1 blood test pkg/libraw --release` (optionally with `SORET_RAWS_DIR`) or `SORET_LIBRAW_SAMPLE=/path/to/photo.RAF blood test pkg/desktop --release -k "optional LibRaw"`.

To assemble portable release archives locally on macOS or Linux, run `make build CPU=generic && scripts/package-release.sh`. Tagging `v*` triggers [.github/workflows/release.yml](.github/workflows/release.yml), which runs full 3-platform CI, packages and smoke-tests all three archives, and publishes the GitHub release with `SHA256SUMS.txt`.

</details>

## Documentation

- [Desktop shortcuts and local catalog guide](pkg/desktop/README.md)
- [Server API, smart previews, and export guide](pkg/server/README.md)
- [Agent automation architecture](AGENT-AUTOMATION-PLAN.md)
- [GPU pipeline plan](GPU-PIPELINE-PLAN.md)
- [Roadmap](ROADMAP.md)

## License

[MIT](LICENSE)
