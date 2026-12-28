# Soret Desktop

Build on macOS with Blood 0.0.25 from the workspace root.

```sh
export PATH="$HOME/.blood/bin:$PATH"
BLOOD_CPU=native blood build soret.desktop.main --opt 3 --lto thin -o ./soret-desktop
./soret-desktop --server http://127.0.0.1:8090
```

Use the [server guide](../server/README.md) to start a shared catalog. Keep the unauthenticated HTTP endpoint on a trusted network. Each connected desktop subscribes to events and reconciles the visible page and selected record from the sync log. A catalog epoch change invalidates the local view. The desktop saves unacknowledged server edits atomically in `outbox-<server URL hash>.json` under `--cache`. On quit it cancels downloads and attempts a final sync with a two-second timeout per request. On restart or reconnect it checks the catalog epoch before resending the original operation IDs. If the catalog changed, it preserves the old outbox with a `.stale-<timestamp>` suffix and displays a notice. Damaged files are moved aside with a `.corrupt` suffix. Keep the cache until edits have synced. An error saving the outbox means the latest edits might only be in memory.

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
| Auto Tone | Shift + A |
| Compare before and after | Backslash |
| Split comparison, drag the divider | Shift + backslash |
| Show or hide the filmstrip | F |
| Crop in Fit, apply, cancel | C, Enter, Escape |
| Undo / redo for the active photo | Cmd or Ctrl + Z / Cmd or Ctrl + Shift + Z, Ctrl + Y |
| Copy / paste the recipe | Cmd or Ctrl + Shift + C / V |
| Range / toggle selection | Shift-click / Cmd-click or Ctrl-click |
| Select the loaded grid page / clear extra selections | Cmd or Ctrl + A / Escape |
| Trash or restore selected photos | Delete or Backspace |
| Pick, reject or unflag | P, X, U |
| Clear or set stars | 0–5 |
| Red, yellow, green or blue | 6–9 |

Search uses the catalog grammar, for example `lens:600mm iso:>=3200 stars:>=4 flag:pick`. Click a tag or album in the library to filter. Use **Tags & Albums** to add a name to every selected photo. Click a chip to remove it from the active photo. Flags, ratings, color labels, paste, and Trash or Restore also apply to the grid selection. A paste that needs offline records waits for the connection to recover. Keep the window open until the paste completes.

## Develop

**Auto** in Tone meters the framed photo and sets exposure, contrast, highlights, shadows, whites, blacks and vibrance. It resets saturation to zero. **Auto WB** estimates temperature and tint from near-neutral areas. Each action can be undone separately.

Click a slider value to reset that adjustment. In **Curves**, choose a channel, then click to add a point or drag an existing one. Double-click a point to remove it, or select it and press Delete, Backspace or **Delete point**. Use **Reset channel** to clear the curve. **HSL** edits one of eight bands at a time. In **Grade**, drag from the center of the wheel to increase saturation. The angle sets hue.

In **Crop**, choose an aspect ratio and drag a side, a corner, or the inside of the box. Straighten and transforms preview the whole frame. The crop stays inside the rotated image to keep streaks off the edges. Apply commits one history entry. Cancel discards the draft. The split comparison uses the same geometry on both sides.

The six built-in looks and custom presets preserve the destination crop and LUT strength. Custom presets are saved in `presets.json` under `--cache`. Copy and paste transfer the entire recipe. Undo and redo are kept in memory for the session.

## Export

Click **Export…** to choose JPEG, PNG, WebP, AVIF, or JXL. The initial settings are JPEG, quality 92, and full resolution. Enter a maximum edge in pixels to downsize. Choose the output folder in the panel or with `--export-dir DIR`. The default is `$HOME/Pictures/Soret Exports`. A leading `~/` expands to your home folder. Soret uses the original filename stem, adding a number when the file already exists. Export retains source EXIF, including any location metadata.

Fit uses the HDR smart preview when available, with a JPEG fallback. The 1:1 view measures the Sony RCD rectangle render separately from sensor decoding, development and upload. When the sensor tile is cached, the timing shows development time. The viewport uses backing pixels, so its dimensions vary with display scale. The developer runs on that tile. **Dehaze is disabled in 1:1** because estimating airlight from a small tile would change the result while panning. Fit and full-resolution Export apply the saved Dehaze setting to the full frame. Straightening follows the full crop while panning. Vignetting uses the tile as its frame of reference. Use Fit or Export to judge whole-frame effects. DNG zoom uses its embedded JPEG.

## Verification

```sh
export PATH="$HOME/.blood/bin:$PATH"
blood check
blood test pkg/catalog pkg/ingest pkg/server pkg/wasm pkg/desktop
blood lint pkg/catalog pkg/ingest pkg/server pkg/wasm pkg/desktop
BLOOD_CPU=native blood test pkg/desktop --release --show-output
./soret-desktop /path/to/photos --view grid --headless-render /tmp/soret-desktop-grid.png
./soret-desktop /path/to/photos --view loupe --headless-render /tmp/soret-desktop-loupe.png
./soret-desktop /path/to/photos --view crop --headless-render /tmp/soret-desktop-crop.png
./soret-desktop /path/to/photos --view split --headless-render /tmp/soret-desktop-split.png
./soret-desktop /path/to/photos --view loupe1to1 --headless-render /tmp/soret-desktop-loupe1to1.png
```

The loopback test uses the workspace server binary or builds a temporary one. The RAW test measures five 1600 × 1000 pans on each Sony fixture when present in `/Users/xavier/Desktop/raws`. A synthetic portrait checks exact pixel values without those fixtures. Headless mode uses the same scene and image uploads as the visible window and checks texture availability and frame contrast before writing PNG.
