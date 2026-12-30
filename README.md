<img src="assets/icon.svg" width="64" height="64" alt="">

# Soret

Soret is a local photo catalog, RAW developer and browser editor. Open **Soret.app** on macOS, **soret-desktop.exe** on Windows, or **soret-desktop** on Linux. Select **Import a folder…**, enter a path, then choose **Import**. The desktop keeps the library under `Pictures/Soret Library` in your home folder. Back up this directory to preserve originals and edits.

To share a catalog with the browser, run `./soret-server --data ./soret-data --web ./web` from the extracted release and open [Soret](http://127.0.0.1:8090). On Windows, use `.\soret-server.exe`. Connect the desktop with `--server http://127.0.0.1:8090`. Only one process can open the same data directory directly.

## Build from source

Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26). Run `blood pkg fetch` in the workspace root. Building the web editor also requires `wasm-ld`.

### macOS on Apple silicon

Install Xcode Command Line Tools 16.3 or newer and Homebrew LLD. The default build requires **macOS 14.4 or later**. Packaging reads the minimum system version from the compiled executable.

```sh
brew install lld
make build         # server, web/soret.wasm and desktop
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
./scripts/build.ps1           # server and desktop
./scripts/build.ps1 -Wasm     # include the browser editor
./scripts/build.ps1 -Package  # all three and dist/soret-windows-x86_64.zip
./soret-desktop.exe
```

## Verify and package

```sh
make check
BLOOD_TEST_TIMEOUT_MS=120000 blood test --release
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
