<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-dark.svg" width="240" height="80" alt="Soret">
  </picture>
</p>

<h3 align="center">Native RAW darkroom and photo library for macOS, Linux, and Windows</h3>

<p align="center">
  Metal-accelerated RAW development, physical film simulation, and local AI masks in a 10.8 MB binary.<br>
  Built on <a href="https://github.com/DuoSRX/heme">Heme</a> and written in <a href="https://github.com/anomalyco/blood">Blood</a>.
</p>

<p align="center">
  <a href="#download-and-run"><b>Get Soret</b></a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#performance">Performance</a> ·
  <a href="#features">Features</a> ·
  <a href="#camera-raw-support">RAW support</a> ·
  <a href="#agent-and-cli-automation">MCP &amp; CLI</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <img src="assets/screenshots/darkroom-dark.jpg" alt="Soret's Darkroom in dark mode with a harbor sunset, a live histogram, and the Film card set to Halation 800T with the Theater 23 process" width="100%">
</p>
<p align="center"><sub>61 MP Sony A7R IV RAW developed with Halation 800T and the Theater 23 print process.</sub></p>

Soret indexes existing folder trees in place or manages a dedicated library, storing non-destructive edits and named snapshots in an append-only catalog log while leaving original files untouched. Cached smart previews stay editable when external drives are unplugged.

Its [Heme](https://github.com/DuoSRX/heme) imaging engine runs a linear Display P3 pipeline accelerated with Metal on macOS: RAW demosaicing, tone, curves, color grading, detail, eight physically modeled film stocks (halation, bloom, grain), `.cube` LUTs, 100–800% zoom, local AI masks, and Bayer RAW denoise. You can also serve a catalog over HTTP to Soret's WebAssembly browser client with live sync, or drive both the catalog and the open desktop window through `soret-cli` and `soret-mcp`.

## Screenshots

<table>
  <tr>
    <td width="50%"><a href="assets/screenshots/loupe-split.jpg"><img src="assets/screenshots/loupe-split.jpg" alt="Optical Loupe over a Shiba Inu portrait, with a red focus box on the eye tethered to a magnified panel split between Before and After"></a></td>
    <td width="50%"><a href="assets/screenshots/film-strip.jpg"><img src="assets/screenshots/film-strip.jpg" alt="Test Strip showing a Shiba Inu as the current edit, Portrait 400, Halation 800T, Vivid Slide 50, and Classic Mono 400"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Optical Loupe</b> <kbd>L</kbd><br><sub>Drag the focus box across the frame to inspect pixels at 100–800%, with a live before/after split inside the lens.</sub></td>
    <td valign="top"><b>Test Strip</b> <kbd>T</kbd><br><sub>Four film stocks rendered beside the current edit, with each card listing its parameter changes.</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshots/library.jpg"><img src="assets/screenshots/library.jpg" alt="Justified Library grid with an expanded folder tree, smart albums, flags, star ratings, color labels, stacks, virtual copies, and a date timeline"></a></td>
    <td width="50%"><a href="assets/screenshots/masks.jpg"><img src="assets/screenshots/masks.jpg" alt="AI Subject mask covering a Shiba Inu in ruby, with black-and-white matte previews and local tone sliders"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Library</b><br><sub>In-place folder tree, smart albums, flags and ratings, color labels, stacks, virtual copies, and a date timeline.</sub></td>
    <td valign="top"><b>AI masks</b> <kbd>M</kbd><br><sub>Apple Vision subject mask with ruby overlay, matte preview, and independent local adjustments.</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshots/history.jpg"><img src="assets/screenshots/history.jpg" alt="History tab beside a Barred Owl photo, listing three named snapshots above a timeline of edit steps"></a></td>
    <td width="50%"><a href="assets/screenshots/film-card.jpg"><img src="assets/screenshots/film-card.jpg" alt="Film card with Halation 800T on festival lights, showing a red glow around each bright lamp"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>History and snapshots</b><br><sub>Hover any edit step to preview it on canvas, click to restore, or save named snapshots.</sub></td>
    <td valign="top"><b>Film</b><br><sub>Stock, print process, and format controls, shown with Halation 800T on festival lights.</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshots/spots.jpg"><img src="assets/screenshots/spots.jpg" alt="Spot removal on a harbor sunset, with a white target ring linked to a gold source ring and Heal controls in the inspector"></a></td>
    <td width="50%"><a href="assets/screenshots/presets.jpg"><img src="assets/screenshots/presets.jpg" alt="Presets drawer with eight built-in looks rendered as thumbnails of the open Shiba Inu photo"></a></td>
  </tr>
  <tr>
    <td valign="top"><b>Spot removal</b> <kbd>Q</kbd><br><sub>Heal and Clone patches with automatic source matching; drag either ring to reposition.</sub></td>
    <td valign="top"><b>Presets</b> <kbd>⇧</kbd><kbd>P</kbd><br><sub>Built-in and custom presets rendered on the active photo, with a 0–200% Amount slider.</sub></td>
  </tr>
</table>

## Performance

Measured on an Apple M4 with 61 MP Sony A7R IV `.ARW` files (9504 × 6336). Slider timings are medians of 11 warm frames (shown as the range across repeated runs) and include the histogram and display handoff.

| Interactive editing | Metal | CPU |
| --- | --- | --- |
| Drag a slider at Fit (1066 × 1600) | 2.4–3.1 ms | 6.3–7.0 ms |
| Same edit with the full film stack (halation, bloom, grain) | 4.6–4.9 ms | 43–46 ms |
| Drag a slider at 1:1 (1800 × 1632, cached tile) | 3.6–4.0 ms | 10.6–10.7 ms |
| Same 1:1 edit with the full film stack | 29–31 ms | 81 ms |

| Full-resolution export | Metal | CPU |
| --- | --- | --- |
| Develop 61 MP with tone, clarity, dehaze, denoise, sharpening, and grain | 1.5 s | 1.9 s |
| Complete 61 MP RAW → JPEG export with the same edit | 3.0 s | 3.4 s |

| Library | Result |
| --- | --- |
| Import a mixed 1,000-photo folder with thumbnails, previews, and hashes | 41 s (24 photos/s) |
| Search or sort that catalog | 0.24–0.43 ms median |

| Size | Result |
| --- | --- |
| `soret-desktop` executable | 10.8 MB |
| `Soret.app` with the bundled MCP server | 18 MB |
| `web/soret.wasm` browser engine | 1.8 MB, no host imports |

Large exports are tiled to stay within a 384 MiB GPU buffer budget. Linux and Windows run development and export on the CPU; macOS uses Metal by default, falls back to the CPU if a GPU operation fails, and accepts `SORET_GPU=0` to force CPU execution. **Settings → Display** includes a toggle to show per-frame render times and the active engine.

## Features

### Darkroom

- Six inspector tabs (Edit, Spots, Masks, History, Info, Export), with nine reorderable, collapsible Edit cards (Light, Color, Curve, Color Grading, HSL Mixer, Detail, Optics, Frame, Film) that each have a bypass toggle.
- Eyedropper and Auto white balance, Auto Tone metered on the framed photo, master and RGB tone curves, an eight-band HSL / B&W mixer, and three-way color grading wheels.
- Texture, clarity, dehaze, sharpening, luminance and chroma denoise, vignette, and grain, alongside lens distortion, chromatic aberration, defringing, crop, straighten, and perspective controls.
- Fit to 800% zoom (with macOS trackpad pinch) and a movable Optical Loupe (<kbd>L</kbd>) with an in-lens before/after split; views at 100% and above demosaic directly from full sensor data.
- Full-frame before/after (<kbd>&#92;</kbd>), split view (<kbd>⇧</kbd><kbd>&#92;</kbd>), two-photo Compare (<kbd>⇧</kbd><kbd>C</kbd>), and a four-candidate Test Strip (<kbd>T</kbd>).
- Command bar (<kbd>⌘</kbd><kbd>K</kbd>) to jump to photos, run actions, or set values directly (`shadows 30`, `export avif 80 2048`).

On Windows and Linux, use <kbd>Ctrl</kbd> in place of <kbd>⌘</kbd>.

### Film simulation and LUTs

The Film card pairs a physical emulsion model with a print or scan process:

- Color negative: Portrait 400, Daylight 200, Cinema 500T, Halation 800T
- Slide: Vivid Slide 50, Neutral Slide 100
- Black and white: Classic Mono 400, Fine Mono 100

Seven output processes cover lab scans, color prints, Theater 23, silver gelatin, and direct slide. Selecting 16mm, 35mm, 120, or 4×5 scales grain and light scatter to the format, alongside push/pull development, print exposure, halation, bloom, and grain controls. The **Lab** panel adds printer lights, paper grade, pre-flash, and toning, while **Compare Stocks** previews four stocks in a Test Strip.

1D and 3D `.cube` LUTs up to 16 MiB can be imported and stored directly in the catalog.

### Masks, retouching, and local AI

- AI masks for subject, background, sky, and click-to-select objects; edge refinement and feathering stay adjustable without re-running inference.
- Linear and radial gradients, brush strokes, luminance ranges, and color ranges that combine via add, subtract, or intersect, driving up to 15 local adjustments with ruby overlay or black-and-white matte previews.
- Heal and Clone spot removal with automatic source matching.
- AI Denoise operates on Bayer RAW data before development, caching sensor-level output so strength can be adjusted afterward without another pass.

On macOS 14.4+, Apple Vision handles Subject, Background, and Object selections out of the box. Sky masks, AI Denoise, and selections on other platforms download in the background from **Settings → AI Models**, fetching the local runtime and weights with SHA-256 verification while you continue editing. Inference runs locally, or on the `soret-server` host for a shared catalog.

<details>
<summary>AI models, CLI commands, and environment variables</summary>

```sh
./soret-cli ai status
./soret-cli ai download subject-u2netp
./soret-cli ai download sky-skyseg
./soret-cli ai download denoise-rawnind-bayer
./soret-cli --data DIR ai mask ID object --x 0.5 --y 0.5 --refine 50
./soret-cli --data DIR ai denoise ID --strength 70
```

| Variable | Effect |
| --- | --- |
| `SORET_MODELS_DIR` | Absolute models directory. The engine goes in its sibling `runtime` folder. |
| `SORET_ORT_PATH` | Absolute path to an existing ONNX Runtime library |
| `SORET_AI=0` | Disables inference |

- The RawNIND Bayer weights are an optional download under GPL-3.0, separate from Soret's license.
- For RGB or other sensors, put a trusted `model_rgb.onnx` in the models directory. It needs linear RGB float32 input and output shaped `[1,3,512,512]`.
- Denoise stores a preview and a full-resolution derivative in the catalog, shared by virtual copies. Without the derivative, Soret uses the original.
- Bayer derivatives keep sensor samples, so 1:1 views and exports can apply the current lens corrections. If you use an RGB model on a Bayer RAW, disabling either optics correction makes 1:1 and export fall back to the original.
- Run AI Denoise again to replace an older Bayer cache that stored rendered RGB.
- The browser editor shows the standard smart preview. Export through the server to get the denoised result.

</details>

### Library and culling

- Reference existing folders in place or copy files into a managed library; filter by any level of the folder tree, rescan on demand, and relocate moved roots.
- Edit from cached smart previews in Grid and Fit while external drives are offline, then reconnect for 1:1 views and export.
- Keyboard-driven culling with pick/reject flags, star ratings, color labels, and Auto-Advance, plus tags, albums, stacks, and virtual copies.
- Query metadata and edit state (`stars:>=4 raw:true`, `camera:sony iso:>=1600`, `date:2024-05`, `similar:<id>`) and save any query as a smart album.
- Content-hash deduplication on import and a restorable Trash.

### History and snapshots

Every photo and virtual copy persists its edit log across restarts, with the latest 200 steps shown in the History tab and up to 64 named snapshots per photo. Restoring an earlier step appends a new entry rather than truncating later history. Session Undo and Redo span across photos.

### Export and browser editing

- Export JPEG, PNG, WebP, AVIF, JPEG XL, or 16-bit TIFF with quality and maximum-edge controls, saved presets, and GPS or full metadata stripping.
- Run `soret-server` to open the same library in a browser or connect multiple desktop clients with live sync; browser edits made offline queue locally until the connection returns.
- The browser client renders slider adjustments locally in WebAssembly and downloads batch exports as a ZIP archive.

## Download and run

Prebuilt archives for macOS arm64, Linux x86_64, and Windows x86_64 are not published on [GitHub Releases](https://github.com/DuoSRX/soret/releases) yet; [build from source](#build-from-source) for now.

| Platform | Start Soret |
| --- | --- |
| macOS 14.4+ | Open `Soret.app` |
| Windows | Run `soret-desktop.exe` |
| Linux | Run `./soret-desktop`. In a release archive, keep `lib/` beside the executable. |

macOS builds are ad-hoc signed without Apple notarization; if Gatekeeper blocks a downloaded copy, allow it under **System Settings → Privacy & Security → Open Anyway**.

Use **Add Folder (In Place)…** to index originals where they live, **Copy Photos to Library…** to store them in `~/Pictures/Soret Library`, or pass a folder path to open a separate in-place catalog in the desktop cache:

```sh
./soret-desktop ~/Pictures/Trip
```

Only one process can open a catalog directory directly. To edit in a browser or share a library across clients, close Desktop and start `soret-server`:

```sh
./soret-server --data ~/Pictures/"Soret Library" --web ./web
# Open http://127.0.0.1:8090, or connect Desktop:
./soret-desktop --server http://127.0.0.1:8090
```

`soret-server` has no built-in authentication; keep it bound to loopback or put it behind an authenticated proxy. See the [server guide](pkg/server/README.md) for network setup.

<a id="optional-camera-raw-support"></a>

## Camera RAW support

Sony `.ARW` and Bayer `.DNG` decode natively, alongside JPEG, PNG, WebP, AVIF, JPEG XL, TIFF, GIF, BMP, QOI, and HEIC. For other RAW formats, install [LibRaw](https://www.libraw.org/) 0.21 or 0.22 and restart Soret:

| Platform | Install LibRaw |
| --- | --- |
| macOS | `brew install libraw` |
| Ubuntu 24.04 | `sudo apt install libraw23t64` |
| Windows | Place 64-bit `raw_r.dll` or `raw.dll` and its dependencies beside each `.exe`, or set `SORET_LIBRAW_PATH` |

LibRaw adds Canon (CR2, CR3, CRW), Fujifilm (RAF, Bayer and X-Trans), Nikon (NEF, NRW), Olympus/OM (ORF), Panasonic (RW2), Leica (RWL), Pentax (PEF), Hasselblad (3FR, FFF), Samsung (SRW), Phase One (IIQ), Sigma (X3F), Apple ProRAW, and other non-Bayer DNG variants, depending on the codecs compiled into your LibRaw build.

<details>
<summary>LibRaw loading, color conversion, and limits</summary>

- Soret loads LibRaw dynamically at runtime rather than linking against it. Set `SORET_LIBRAW_PATH` to an absolute library path to override discovery, or `SORET_LIBRAW=0` to disable it. Check `capabilities.libraw_available` in `soret-cli info` or `/health`.
- The [runtime adapter](pkg/libraw/c/libraw_shim.c) checks for the verified 0.21 or 0.22 ABI. It disables auto-brightness and frame-dependent white-level adjustment (`libraw_set_adjust_maximum_thr(d, 0)`), uses as-shot white balance with a daylight `pre_mul` fallback, and rejects truncated CR3, ORF, RW2, and SubIFD sensor files.
- LibRaw outputs linear 16-bit ProPhoto RGB. Soret converts it to linear Display P3 `f32` via XYZ D50 and Bradford D65, with a mean absolute error of at most 0.00081 against the built-in decoder on Sony reference files:
  ```text
   1.632564476  -0.379768609  -0.252795867
  -0.153701875   1.166713086  -0.013011210
   0.010393259  -0.062807871   1.052414612
  ```
- Import, 1:1 view, and export share a 160 MP sensor limit. Sigma X3F requires a LibRaw build compiled with `USE_X3FTOOLS`.
- With a shared catalog, install LibRaw on the server for import and export, and on desktop clients for local 1:1 rendering.

</details>

<a id="catalog-automation"></a>

## Agent and CLI automation

`soret-mcp` exposes 30 catalog tools for searching, culling, developing, masking, and exporting, plus 7 live-window tools when Desktop is connected (37 total). `soret-cli` runs the same operations from a terminal.

To connect an MCP client (Claude Code, Claude Desktop, Codex, Cursor), enable **Allow external AI assistants (MCP)** in **Settings → Integrations** and click **Copy MCP config**. Tool calls update the open window live and push onto the <kbd>⌘</kbd><kbd>Z</kbd> undo stack.

The CLI can attach to the same live session:

```sh
./soret-cli --control auto query 'raw:true stars:>=4' --limit 20
./soret-cli --control auto develop <ID> --set tone.exposure_ev=0.5 --set color.vibrance=16
./soret-cli --control auto snapshot <ID> save "Before color"
./soret-cli --control auto ui screenshot -o window.png
```

Pass `--server http://127.0.0.1:8090` to target a running server, or `--data DIR` for an offline catalog (add `--init` to create a new one). Live control is disabled by default, and file imports or exports require explicit `--allow-import` or `--allow-export` directory flags.

<details>
<summary>Manual MCP configuration</summary>

Start Desktop with `--control auto` to enable live control for one session, then add `soret-mcp` to your client:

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

MCP clients can also read `soret://catalog`, `soret://controls`, `soret://photo/{id}`, and `soret://photo/{id}/recipe`.

</details>

<details>
<summary>CLI command reference</summary>

Pass one of `--control auto`, `--server URL`, or `--data DIR` to `./soret-cli`:

```text
info
query [QUERY] [--limit N --offset N --sort SORT]
get ID
controls [SECTION]
render ID -o OUT.jpg [--max-edge N --quality N] [--set path=JSON]...
contact --ids ID,ID... -o OUT.jpg [--cols N --tile-px N]
develop ID --set path=JSON... [--dry-run]
auto ID --mode wb|tone|both [--apply]
history ID
snapshot ID list | save NAME | apply NAME_OR_ID | rename OLD NEW | delete NAME_OR_ID
copy ID [--label TEXT]
cull --ids ID,... [--rating N --flag Pick|Reject|None --color-label COLOR --add-tags TAG,...]
stack [stack|unstack|auto_stack|set_cover] [--ids ID,... --stack-id ID --cover-id ID]
trash --ids ID,...
restore --ids ID,...
export --ids ID,ID... --out DIR [--format jpeg|png|webp|avif|jxl|tiff]
ai status | ai download MODEL
ai mask ID subject|sky|background|object [--x F --y F --refine N --feather N]
ai denoise ID [--strength N --model ID]
```

With Desktop running under `--control auto`:

```text
ui inspect
ui navigate [--mode grid|loupe|pixels|compare --photo-id ID --panel NAME --tool NAME]
ui undo | ui redo [--steps N]
ui trigger ACTION
ui screenshot -o OUT.png [--format png|jpeg --max-edge N]
```

Folder commands operate directly on `--data DIR` while Desktop and the server are closed:

```sh
./soret-cli --data "$HOME/Pictures/Soret Library" add-folder "/Volumes/Photos/Iceland"
./soret-cli --data "$HOME/Pictures/Soret Library" folders
./soret-cli --data "$HOME/Pictures/Soret Library" rescan
./soret-cli --data "$HOME/Pictures/Soret Library" relocate "/Volumes/Photos/Iceland" "/Volumes/Archive/Iceland"
./soret-cli --data "$HOME/Pictures/Soret Library" query 'folder:"/Volumes/Archive/Iceland/Day 1"'
```

Pass a registered path to `rescan` to scan a single root. `remove-folder PATH` unregisters a folder and moves its catalog entries to Trash without deleting files on disk.

</details>

<details>
<summary>Security and concurrent edits</summary>

- On macOS and Linux, live control uses a private `0600` socket. On Windows it uses loopback TCP with a 256-bit token and checks the file owner.
- Live control of a local library also exposes its unauthenticated HTTP API on a temporary loopback port. Enable it only on a computer you trust.
- Recipe writes compare the expected revision and catalog epoch. An edit during an active gesture returns `BUSY`, and a stale revision returns `CONFLICT`.
- `get_photo` reports whether an original is linked or managed and omits its local path.

</details>

## Build from source

Install [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28), then run `blood pkg fetch` once in the repository root.

### macOS

Requires Apple silicon, macOS 14.4 or later, Xcode Command Line Tools 16.3 or later, and LLD.

```sh
brew install lld
make build         # desktop, server, MCP, CLI, and WebAssembly
make app           # ad-hoc signed dist/Soret.app
```

### Linux

Requires x86_64 Ubuntu 24.04 or later, Clang 19 or later, LLD, and [wgpu-native v29.0.1.1](https://github.com/gfx-rs/wgpu-native/releases/tag/v29.0.1.1) under `/usr/local/{include/webgpu,lib}`. The [CI setup](.github/actions/setup-blood/action.yml) shows the exact steps.

```sh
sudo apt-get install make clang-23 lld-23 libwayland-dev libx11-dev libxcb1-dev \
  libxcb-randr0-dev libxkbcommon-dev libvulkan-dev mesa-vulkan-drivers \
  libdbus-1-dev libharfbuzz-dev libfreetype-dev libfontconfig-dev \
  fonts-dejavu-core fonts-liberation xdg-utils
BLOOD_CC=clang-23 BLOOD_WASM_LD=wasm-ld-23 make build
```

### Windows

Requires PowerShell 7 in a Visual Studio x64 developer shell, LLVM (`clang`, `lld-link`, `wasm-ld`), and the Windows 10 or 11 SDK.

```powershell
./scripts/build.ps1           # desktop, server, MCP, and CLI
./scripts/build.ps1 -Wasm     # include web/soret.wasm
./scripts/build.ps1 -Package  # create dist/soret-windows-x86_64.zip
```

<details>
<summary>Tests, benchmarks, and packaging</summary>

```sh
make check                                      # blood check + blood lint
BLOOD_TEST_TIMEOUT_MS=120000 blood test --release
make test-mcp                                   # MCP stdio, resources, CLI, live Desktop
make test-web                                   # Node 22.7+, headless Firefox, HTTP burst
make test-ai-shim                               # offline loader and disabled AI checks
make test-libraw-shim                           # macOS/Linux LibRaw loader and bounds checks
SORET_RAWS_DIR=/path/to/raws make stress        # 1,000-photo import, search, HTTP, and GPU render
```

Set `SORET_TEST_ORT_PATH` to an installed ONNX Runtime library when running `make test-mcp` to exercise remote denoise with a synthetic model. With `DSC07311.ARW` and `DSC05610.ARW` in a fixtures directory, run the Vision selection and Bayer round-trip suite:

```sh
SORET_AI_FIXTURES=/path/to/raws BLOOD_NO_VERDICT_CACHE=1 blood test pkg/ai --release --show-output
```

On a Mac with Metal, stress the display path and compare GPU and CPU timings with a local Sony RAW:

```sh
SORET_GPU_STRESS=1 MTL_DEBUG_LAYER=1 BLOOD_NO_VERDICT_CACHE=1 blood test pkg/desktop --release -k "Metal desktop" --show-output
for gpu in 0 1; do
  SORET_GPU=$gpu SORET_GPU_BENCH=/path/to/DSC07311.ARW BLOOD_NO_VERDICT_CACHE=1 \
    blood test pkg/desktop pkg/libraw --release -k "DSC07311" --show-output
done
```

To test LibRaw with real files, run `SORET_REQUIRE_LIBRAW=1 blood test pkg/libraw --release`, optionally with `SORET_RAWS_DIR`. To test one sample in Desktop, run `SORET_LIBRAW_SAMPLE=/path/to/photo.RAF blood test pkg/desktop --release -k "optional LibRaw"`.

Run `make build CPU=generic && scripts/package-release.sh` to assemble a portable macOS or Linux archive. Pushing a `v*` tag runs the [release workflow](.github/workflows/release.yml), which tests and packages all three platforms and publishes the archives with checksums.

</details>

## Documentation

- [Desktop guide and keyboard shortcuts](pkg/desktop/README.md)
- [Server setup and HTTP API](pkg/server/README.md)
- [Agent automation design](AGENT-AUTOMATION-PLAN.md)
- [GPU pipeline design](GPU-PIPELINE-PLAN.md)
- [Roadmap](ROADMAP.md)

## License

Soret is available under the [MIT License](LICENSE).
