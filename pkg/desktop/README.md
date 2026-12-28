# Soret Desktop

Build on macOS with Blood 0.0.25 from the workspace root.

```sh
export PATH="$HOME/.blood/bin:$PATH"
BLOOD_CPU=native blood build soret.desktop.main --opt 3 --lto thin -o ./soret-desktop
./soret-desktop --server http://127.0.0.1:8090
```

Use the [server guide](../server/README.md) to start a shared catalog. Keep the unauthenticated HTTP endpoint on a trusted network. Each connected desktop subscribes to events and reconciles the visible page and selected record from the sync log. A catalog epoch change invalidates the local view. Unacknowledged edits retry with their original operation IDs while the app is open. On quit, in-flight downloads are cancelled and the desktop gives outstanding edits one final two-second send. Unacknowledged edits are held in memory only. Check for a save error before quitting if the server is unreachable.

The default download cache is `~/.cache/soret-desktop`. Use `--cache DIR` to move it. The client prunes the oldest entries by write time before each atomic insertion. If caching fails, it logs a warning and uses the downloaded bytes directly. The limits are 128 MiB or 1,024 thumbnails, 512 MiB or 128 smart previews, and 2 GiB or 32 originals. Content IDs identify originals. Derivative keys also include the server and catalog epoch, smart preview availability and, for thumbnails, the recipe revision.

## Standalone use

```sh
./soret-desktop --data "$HOME/Pictures/Soret" --import /path/to/photos
./soret-desktop --data "$HOME/Pictures/Soret"
./soret-desktop /path/to/photos
./soret-desktop /path/to/image.ARW --view loupe1to1
```

An explicit data directory holds the log, originals and derivatives. The desktop takes the same exclusive catalog lock as the server. Use server mode to share an open catalog. Explicit imports restore previously trashed photos.

A positional file or directory gets a separate catalog under `~/.cache/soret-desktop/catalogs`, keyed by its resolved path. Reopening scans for new files and preserves Trash. These catalogs contain original copies and the edit history, so the download limits do not apply to them. Use `--data` for a permanent library and back it up.

## Controls

| Action | Shortcut |
| --- | --- |
| Open Loupe or return to Grid | Enter, E, D or double click / G, Escape |
| Move selection or pan at 1:1 | Arrow keys |
| Switch between fit and 1:1 | Z |
| Pan in device pixels | Drag the 1:1 image |
| Compare before and after | Backslash |
| Pick, reject or unflag | P, X, U |
| Clear or set stars | 0–5 |
| Red, yellow, green or blue | 6–9 |

Search uses the catalog grammar, for example `lens:600mm iso:>=3200 stars:>=4 flag:pick`. Click a slider value to reset that adjustment. Export JPEG develops the original at full resolution and saves a quality-92 JPEG in the working directory. Export retains source EXIF, including any location metadata.

Fit uses the HDR smart preview when available, with a JPEG fallback. The 1:1 view measures the Sony RCD rectangle render separately from sensor decoding, development and upload. When the sensor tile is cached, the timing shows development time. The viewport uses backing pixels, so its dimensions vary with display scale. The developer runs on that tile. **Dehaze is disabled in 1:1** because estimating airlight from a small tile would change the result while panning. Fit and full-resolution Export apply the saved Dehaze setting to the full frame. Spatial effects such as vignette and small-angle straightening use the tile as their frame of reference. Use fit or export to judge whole-frame effects. DNG zoom uses its embedded JPEG.

## Verification

```sh
export PATH="$HOME/.blood/bin:$PATH"
blood check
blood test pkg/catalog pkg/ingest pkg/server pkg/wasm pkg/desktop
blood lint pkg/catalog pkg/ingest pkg/server pkg/wasm pkg/desktop
BLOOD_CPU=native blood test pkg/desktop --release --show-output
./soret-desktop /path/to/photos --view grid --headless-render /tmp/soret-desktop-grid.png
./soret-desktop /path/to/photos --view loupe1to1 --headless-render /tmp/soret-desktop-loupe1to1.png
```

The loopback test uses the workspace server binary or builds a temporary one. The RAW test measures five 1600 × 1000 pans on each Sony fixture when present in `/Users/xavier/Desktop/raws`. A synthetic portrait checks exact pixel values without those fixtures. Headless mode uses the same scene and image uploads as the visible window and checks texture availability and frame contrast before writing PNG.
