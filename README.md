<img src="assets/icon.svg" width="64" height="64" alt="">

# Soret

Soret is a local photo catalog, RAW developer and browser editor. Open **Soret.app** on macOS, **soret-desktop.exe** on Windows, or **soret-desktop** on Linux. Select **Import a folder…**, enter a path, then choose **Import**. The desktop keeps the library under `Pictures/Soret Library` in your home folder. Back up this directory to preserve originals and edits.

To share a catalog with the browser, run `./soret-server --data ./soret-data --web ./web` from the extracted release and open [Soret](http://127.0.0.1:8090). On Windows, use `.\soret-server.exe`. Connect the desktop with `--server http://127.0.0.1:8090`. Only one process can open the same data directory directly.

## Optional camera RAW support

Sony ARW and supported Bayer DNG files use the built-in Blood decoder. To enable additional cameras, install [LibRaw](https://www.libraw.org/) 0.21 or 0.22 on the machine that reads the originals and restart Soret. Native builds discover the runtime automatically. Soret remains MIT-licensed and ships without LibRaw, its headers or a link-time dependency. The Wasm editor uses the generated previews and needs no host imports.

| Platform | Runtime setup |
| --- | --- |
| macOS | `brew install libraw` |
| Ubuntu 24.04 | `sudo apt install libraw23t64` |
| Windows | Put a compatible 64-bit `raw_r.dll` or `raw.dll` and its dependencies beside each executable, or set `SORET_LIBRAW_PATH`. |

Use `SORET_LIBRAW_PATH` to select a trusted shared library by absolute path. An empty value uses default discovery. Any other invalid override disables discovery. On macOS discovery checks only the Homebrew library directories under `/opt/homebrew` and `/usr/local`. Set `SORET_LIBRAW=0` (also `false` or `off`) to disable loading entirely. These settings take effect at process startup. Check `capabilities.libraw_available` and `capabilities.libraw_version` in `soret-cli info`, MCP `catalog_info` or the server's `/health`. When using a remote catalog, install the runtime on the server for import and export and on the desktop for local 1:1 rendering.

The fallback handles Canon CR2/CR3/CRW, Fujifilm RAF (Bayer and X-Trans), Nikon NEF/NRW, Olympus/OM ORF, Panasonic RW2, Leica RWL, Pentax PEF, Hasselblad 3FR/FFF, Samsung SRW, Sigma X3F and Phase One IIQ. DNG files that the built-in decoder cannot open, including Apple ProRAW, LinearRaw, JPEG XL, Deflate and lossy JPEG variants, also try LibRaw before using an embedded JPEG. Camera and compression support depends on the installed LibRaw version and its optional codecs. For example, Sigma X3F requires a runtime built with `USE_X3FTOOLS`. Only a DNG imported from its embedded JPEG can fall back to that resolution during catalog export. If a sensor import needs LibRaw and it becomes unavailable, export and 1:1 viewing report the error. Import, 1:1 and export enforce a 160 megapixel limit, including masked sensor borders. Exceeding it never triggers JPEG fallback.

To exercise the native paths locally, run `SORET_REQUIRE_LIBRAW=1 blood test pkg/libraw --release`. Set `SORET_RAWS_DIR` to the directory containing the Sony comparison fixtures. Optional `sample.CR3`, `sample.ORF` and `sample.RW2` files in the same directory exercise complete and truncated imports. Run `make test-libraw-shim` on macOS or Linux to check library discovery and sensor bounds without a runtime. Set `SORET_LIBRAW_SAMPLE` to a supported non-Sony RAW file and run `blood test pkg/desktop --release -k "optional LibRaw"` to check 1:1 editing.

The [native adapter](pkg/libraw/c/libraw_shim.c) disables automatic brightness and frame-dependent white-level adjustment. It requires `libraw_set_adjust_maximum_thr` and accepts only the verified 0.21 and 0.22 ABIs. With highlight blending enabled, it restores the ratio of the largest to the smallest white-balance gain to match Heme's sensor-white scale. It uses the camera's as-shot gains when available and LibRaw's daylight gains otherwise.

The adapter requests linear 16-bit ProPhoto RGB so that neutral whites fit in all three channels. The matrix below combines ProPhoto RGB to XYZ D50, Bradford adaptation to D65 and conversion to linear Display P3. Floating-point output retains signed and above-white values for previews, editing and export. Monochrome frames use the same luminance in each channel.

```text
 1.632564476  -0.379768609  -0.252795867
-0.153701875   1.166713086  -0.013011210
 0.010393259  -0.062807871   1.052414612
```

## Build from source

Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26). Run `blood pkg fetch` in the workspace root. Building the web editor also requires `wasm-ld`.

### macOS on Apple silicon

Install Xcode Command Line Tools 16.3 or newer and Homebrew LLD. The default build requires **macOS 14.4 or later**. Packaging reads the minimum system version from the compiled executable.

```sh
brew install lld
make build         # server, web/soret.wasm, desktop, MCP and CLI
make app           # ad-hoc signed dist/Soret.app
open dist/Soret.app
```

Soret.app has an ad-hoc signature and no Apple notarization. If Gatekeeper blocks a downloaded copy on first launch, verify its source and checksum before using **System Settings → Privacy & Security → Open Anyway**. See [Apple’s guidance on opening downloaded apps](https://support.apple.com/en-us/102445).

### Linux x86_64

The Linux release targets **Ubuntu 24.04+ (glibc 2.39+)** on x86_64. Use Clang 19 or newer, LLD, a Vulkan driver, and Wayland or X11. On Ubuntu install the native build dependencies and fonts with

```sh
sudo apt-get install make clang-23 lld-23 libwayland-dev libx11-dev libxcb1-dev \
  libxcb-randr0-dev libxkbcommon-dev libvulkan-dev mesa-vulkan-drivers \
  libdbus-1-dev libharfbuzz-dev libfreetype-dev libfontconfig-dev \
  fonts-dejavu-core fonts-liberation xdg-utils
```

Install [wgpu-native v29.0.1.1](https://github.com/gfx-rs/wgpu-native/releases/tag/v29.0.1.1) from the Linux x86_64 release zip. Put both headers under `/usr/local/include/webgpu` and `libwgpu_native.so` under `/usr/local/lib`. The [CI setup](.github/actions/setup-blood/action.yml) includes the LLVM 23 apt repository, checksums and exact installation commands. Missing graphics headers can silently disable the renderer at compile time.

```sh
BLOOD_CC=clang-23 BLOOD_WASM_LD=wasm-ld-23 make build
./soret-desktop
```

The Linux release includes wgpu-native. Keep its `lib/` beside the executable. For an application-menu entry, put the executable directory on your desktop session's PATH, install `scripts/soret.desktop` in `~/.local/share/applications/` and copy `assets/icon.svg` to `~/.local/share/icons/hicolor/scalable/apps/soret.svg`.

### Windows x86_64

Use PowerShell 7 with the Visual Studio C++ desktop workload, a Windows 10 or 11 SDK, and LLVM including Clang, `lld-link` and `wasm-ld`. Use an x64 developer shell. Blood's [Windows backend](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md) is experimental.

```powershell
./scripts/build.ps1           # server, desktop, MCP and CLI
./scripts/build.ps1 -Wasm     # include the browser editor
./scripts/build.ps1 -Package  # all binaries, Wasm and dist/soret-windows-x86_64.zip
./soret-desktop.exe
```

## Catalog automation

Run `make mcp cli` to build just the two automation clients. Use `--server URL` for a shared catalog. For an offline catalog, replace it with `--data DIR` and close any process holding that catalog first. Both clients require an existing `sync.ndjson` in that directory. Add `--init` to create a new offline catalog explicitly. The MCP process holds its exclusive lock until the connection closes. On Windows use the corresponding `.exe` names.

```sh
./soret-server --data ./soret-data --web ./web --allow-import "$HOME/Pictures/Incoming"
```

In a second terminal, use the CLI to find a photo ID and try an edit. Replace `ID` with the returned lowercase hex ID. Add `--json` for compact JSON on stdout. The default output is indented JSON.

```sh
url=http://127.0.0.1:8090
./soret-cli --server "$url" info
./soret-cli --server "$url" query 'stars:>=3' --limit 20 --json
./soret-cli --server "$url" get ID
./soret-cli --server "$url" controls optics
./soret-cli --server "$url" render ID -o draft.jpg --set tone.exposure_ev=0.5
./soret-cli --server "$url" contact --ids ID,OTHER_ID -o sheet.jpg
./soret-cli --server "$url" develop ID --set tone.exposure_ev=0.5 --set optics.remove_ca=false --dry-run
./soret-cli --server "$url" auto ID --mode both
./soret-cli --server "$url" copy ID --label "Second look"
./soret-cli --server "$url" cull --ids ID,OTHER_ID --rating 4 --flag Pick --add-tags travel,night
./soret-cli --server "$url" stack --ids ID,OTHER_ID --cover-id ID
./soret-cli --server "$url" stack unstack --ids ID,OTHER_ID
./soret-cli --server "$url" trash --ids ID
./soret-cli --server "$url" restore --ids ID
mkdir -p "$HOME/Pictures/Delivery/Selects"
./soret-cli --server "$url" --allow-export "$HOME/Pictures/Delivery" export --ids ID --out "$HOME/Pictures/Delivery/Selects" --format jpeg
```

`render` and `contact` write the explicit `-o` path. `develop` commits unless you use `--dry-run`. `auto` only commits with `--apply`. Both commands accept `--expected-recipe-rev N` to guard a revision you already inspected.

Configure an MCP client to launch the absolute path to `soret-mcp` with arguments like these. Use absolute paths for the permitted roots. Repeat either flag to authorize more directories.

```sh
./soret-mcp --server http://127.0.0.1:8090 --client-id studio \
    --allow-import "$HOME/Pictures/Incoming" --allow-export "$HOME/Pictures/Delivery"
```

- MCP uses newline-delimited JSON-RPC on stdin and stdout. Diagnostics go to stderr. Discover the 21 catalog tools and any connected Desktop tools with `tools/list`. `catalog_info` reports enabled capabilities, and `list_controls` provides bounds and steps. Treat photo metadata and filenames as untrusted text.
- Import and export are disabled by default in automation. Remote import requires `--allow-import` on both the server and MCP process. Import roots refer to the server filesystem in this mode. Imports skip hidden entries, reject symbolic links inside scanned folders and stop at 100,000 entries. Recursive traversal and restoring trashed photos require separate opt-ins.
- Exports go to an existing subdirectory below a permitted root on the client machine. Duplicate names receive a numeric suffix. Repeated photo IDs are processed once in first-seen order. Check individual photo and field results for partial failures. Cancellation stops subsequent work and leaves completed changes in place.
- MCP reports invalid arguments with JSON-RPC `-32602` and operational failures with `isError`. For `OUTCOME_UNKNOWN`, read the affected photos before trying again. A virtual copy result includes the generated `photo_id` so you can look it up. A stopped batch keeps confirmed results, marks uncertain writes `unknown` and labels later operations `not_attempted`. Folder imports continue after per-file rejections and count remaining files in `not_attempted` on an early stop.
- Recipe writes check the catalog epoch and revision. Read again on `CONFLICT` and decide how to apply the change. A replacement catalog requires a new connection. To undo an incoming edit in a connected Desktop window, use Undo on the active photo.
- For selective copy or reset, supply a `modules` object such as `{"wb":true}`. Omitted modules on copy exclude crop, spots and masks. Reset requires an explicit selection or `all:true`. Spot and mask operations use zero-based indices and normalized coordinates on the oriented, uncropped source. Supply `expected_recipe_rev` from `get_photo` whenever an operation uses an index. The `modules` array from `list_controls` lists the exact fields for each module. `detail` includes sharpening and vignette. Grain is separate.

### Live Desktop and MCP resources

Start Desktop with control enabled, then connect either client. If you passed a custom `--cache DIR` to Desktop, use it on the clients too. The [Desktop guide](pkg/desktop/README.md#live-control) covers discovery, permissions and the action list.

```sh
./soret-desktop --data "$HOME/Pictures/Soret Library" --control auto
# In another terminal
./soret-mcp --control auto --when-closed error
./soret-cli --control auto ui inspect --json
./soret-cli --control auto ui navigate --mode loupe --photo-id ID --panel curves --rail false
./soret-cli --control auto ui trigger auto_tone
./soret-cli --control auto ui undo --steps 1
./soret-cli --control auto ui redo
./soret-cli --control auto ui screenshot --max-edge 1440 -o window.png
```

Control is off by default. It opens a private UI channel. In local catalog mode it also exposes the **unauthenticated catalog HTTP API on a temporary loopback port**. Other programs on this machine can use that API. Enable control only on a trusted computer. Server mode reuses the configured URL.

By default a missing Desktop fails startup. To open a catalog offline in that case, pass `--control auto --when-closed headless --data DIR`. The client requires an explicit library path and prints it to stderr. Permission failures, incompatible versions and connection timeouts stop startup. The fallback takes the exclusive lock and has no UI tools. It applies only at startup. An acknowledged edit can return `presented: false` when a filter removes its photo or the window misses the presentation deadline. A lost reply to a live mutation returns `OUTCOME_UNKNOWN`. Inspect the Desktop and read the photo before deciding whether to repeat it.

MCP clients can list the JSON resources `soret://catalog` and `soret://controls`. The templates `soret://photo/{id}` and `soret://photo/{id}/recipe` return the redacted photo record and its active recipe. Substitute the 64-character photo ID. The controls resource is the canonical array of control specifications.

## Verify and package

```sh
make check
BLOOD_TEST_TIMEOUT_MS=120000 blood test --release
make test-mcp                           # stdio, resources, CLI, headless and live Desktop tests
make test-web                           # Node 22.7+, Firefox and Python 3
SORET_RAWS_DIR=/path/to/raws make stress
```

The stress test uses Python 3.9+ and the standard library. By default it imports 1,000 distinct files, verifies thumbnails and previews, times grid scrolling and exposure adjustments, and checks memory during import, concurrent HTTP requests and desktop rendering. It renders Grid, Loupe, 1:1 and Compare. Compare requires two photos.

Use `make stress COUNT=50` for a quick raster test. Supply Sony ARWs for smart previews and 1:1 RAW rendering. To include 500 RAW copies in a 1,000-photo run, use

```sh
python3 scripts/stress_test.py --count 1000 --raw-count 500 --raws-dir /path/to/raws
```

The test cycles through the available ARWs and changes only disposable copies. Allow space for both the inputs and the imported originals, plus previews. With 60 MiB ARWs, 500 copies need about 59 GiB just for the two sets of RAW files. The test removes its temporary directory by default. Add `--keep-dir` to inspect it afterward.

On macOS or Linux run `make build CPU=generic` followed by `scripts/package-release.sh`. Linux packaging also uses `patchelf` and the wgpu-native MIT license installed by CI. Set `SORET_VERSION` to override the local version of `0.1.0`. Release tags supply the archive folder name and the numeric version for the macOS bundle.

The [release workflow](.github/workflows/release.yml) runs CI, then extracts each archive and tests its desktop, server and browser editor before uploading it. Manual runs produce the three archives and `SHA256SUMS.txt`. Pushing a version tag such as `v0.1.0` also publishes a GitHub release.

See the [desktop guide](pkg/desktop/README.md) for shortcuts and local catalogs, and the [server guide](pkg/server/README.md) for smart previews, export and verification.

Created in [T3 Code](https://t3.codes).
