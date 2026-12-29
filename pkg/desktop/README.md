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

**Import…** expands `~/` for local paths, including **Upload File** in server mode. **Server Folder** sends the path as entered, so use a path the server can read. Folder imports include subdirectories. The status strip shows the result. Blood 0.0.25 does not expose file drops to the window.

## Controls

| Action | Shortcut |
| --- | --- |
| Open Loupe or return to Grid | Enter, E, D or double click / G, Escape |
| Move selection or pan at 1:1 | Arrow keys |
| Switch between fit and 1:1 | Z |
| Pan in device pixels | Drag the 1:1 image |
| Compare two photos / leave Compare | Shift + C |
| Toggle Auto-Advance | A |
| Toggle photo information | I |
| Sample white balance / cancel | W / Escape |
| Toggle clipping warnings | J |
| Toggle black and white | V |
| Auto Tone | Shift + A |
| Compare before and after | Backslash |
| Split comparison, drag the divider | Shift + backslash |
| Show or hide the filmstrip | F |
| Crop in Fit, apply, cancel | C, Enter, Escape |
| Open or close Spots / Masks | Q / M |
| Toggle the active mask’s ruby overlay | O |
| Hide or show on-photo pins and guides | H |
| Decrease or increase spot or brush radius | [ / ] |
| Paint a subtracting brush stroke | Hold Option while painting |
| Remove the selected spot in Spots | Delete or Backspace |
| Leave Spots or Masks and stay in Loupe | Escape |
| Undo / redo for the active photo | Cmd or Ctrl + Z / Cmd or Ctrl + Shift + Z, Ctrl + Y |
| Copy / paste the recipe | Cmd or Ctrl + Shift + C / V |
| Range / toggle selection | Shift-click / Cmd-click or Ctrl-click |
| Select the loaded grid page / clear extra selections | Cmd or Ctrl + A / Escape |
| Trash or restore selected photos | Delete or Backspace |
| Pick, reject or unflag | P, X, U |
| Clear or set stars | 0–5 |
| Red, yellow, green or blue | 6–9 |

**Compare** opens the two marked photos or the current photo and its neighbor. Click either pane to target it with the keyboard. The coral border follows the focused photo when you swap sides. Use **Z** for Fit or 1:1. Drag either pane to move both or unlock pan to inspect different areas. Each pane has its own flags and stars. Auto-Advance moves after a flag or rating in single-photo culling.

The grid filters Picks, four stars and up, edited photos and virtual copies. **Auto-Stack** groups unstacked exposures from the same camera model up to two seconds apart. Use **Stack Selected** to group manually. **Collapse Stacks** shows the covers. **Unstack** on a collapsed stack removes all members. Click the count to expand the stack and choose individual members to remove or **Make Cover**.

Use **Save Search** to name a smart album. Expand a year in **Dates** to filter by month, or click the year itself. **Info** edits the active title and caption, tags and albums. Title and caption changes save when you switch photos or quit. Time shifts apply to all marked grid photos. Hours and minutes have separate signs, so enter `-1` and `-30` to subtract 90 minutes. **Virtual Copy** creates an independent edit using the same original.

Search uses the catalog grammar, for example `lens:600mm iso:>=3200 stars:>=4 flag:pick`. Click a tag or album in the library to filter. Use **Info** to add a name to every selected photo. Click a chip to remove it from the active photo. Flags, ratings, color labels, paste, and Trash or Restore also apply to the grid selection. A paste that needs offline records waits for the connection to recover. Keep the window open until the paste completes.

## Develop

Click the white balance preset name to cycle through seven camera-relative settings. **Eyedropper** samples a neutral patch of the loaded preview or 1:1 tile. **Clip J** marks blown channels red and pure black blue without changing the recipe. **Mixer** switches between HSL and the eight B&W channels. Grade stays active for split toning. Basic includes Texture and Film Grain. **Optics** controls lens correction, chromatic aberration, purple and green defringing, distortion and perspective. Lens correction and CA switches affect 1:1 RAW and full export.

**Auto** in Tone meters the framed photo and sets exposure, contrast, highlights, shadows, whites, blacks and vibrance. It resets saturation to zero. **Auto WB** estimates temperature and tint from near-neutral areas. Each action can be undone separately.

Click a slider value to reset that adjustment. In **Curves**, choose a channel, then click to add a point or drag an existing one. Double-click a point to remove it, or select it and press Delete, Backspace or **Delete point**. Use **Reset channel** to clear the curve. HSL edits one of eight bands at a time. In **Grade**, drag from the center of the wheel to increase saturation. The angle sets hue.

In **Crop**, choose an aspect ratio and drag a side, a corner, or the inside of the box. Straighten and transforms preview the whole frame. The crop stays inside the rotated image to keep streaks off the edges. Apply commits one history entry. Cancel discards the draft. The split comparison uses the same geometry on both sides.

The six built-in looks and custom presets preserve the destination photo’s crop, LUT strength, spots and masks. Saving a custom preset excludes the crop, spots and masks. The desktop stores presets in `presets.json` under `--cache`. Copy Recipe and Paste Recipe transfer the entire recipe. The **Paste…** tab lets you choose modules for one photo or a grid selection. Crop, Spots and Masks start unchecked so selective paste preserves those destination edits. Undo and redo are kept in memory for the session.

### Spots and local masks

Open **Spots** or **Masks** from the inspector or keyboard. Wider windows also show both buttons in the Loupe strip. From Grid, either tool opens the current photo in Fit. Press **Z** to switch between Fit and 1:1. Use the arrow keys to pan at 1:1 while a tool is active. **Escape** closes the tool. A second **Escape** returns to Grid.

**Spots** removes a blemish with **Heal** or copies pixels with **Clone**. Click to place a target. A gold ring marks the target while the desktop chooses a source. At 1:1, the desktop uses the full preview if the RAW tile is too small for the search. Drag the white target or gold source, or use **Auto Source** to choose again. Size is the radius as a percentage of the shorter image edge. Size, feather, opacity and mode apply to the selected spot and carry over to the next one. A placement or drag takes one Undo. Each photo supports 128 spots.

In **Masks**, choose a shape under **Add Mask**. Click a mask name to select it. Edit the **Name** field and press Enter or leave the field to save the rename as one Undo step. Switch a mask off with **Enabled**. Choose **+ Add**, **− Subtract** or **∩ Intersect** and then a shape under **Components** to combine areas. Each component can be inverted or removed. Mask inversion and opacity apply to the combined area. Press **O** to check the ruby coverage or hide it while judging adjustments.

- Drag either end of a linear gradient to change its direction and falloff. Drag the middle to move it.
- Drag the center of a radial gradient to move it, a white handle to resize it, or the outer gold handle to rotate it.
- Choose **Brush**, then paint on the image. Each stroke creates one component. Hold **Option** to subtract. Size, feather and flow control the brush.
- Set the low and high limits of **Luma Range**. A high value of 1.00 includes HDR highlights.
- Adding **Color Range** activates **Pick Color**. Click the photo to sample once. To sample again, click **Pick Color** first. Sampling accounts for spots and earlier masks, before this mask’s adjustments.

Scroll down for local Tone, Color and Detail sliders. **Reset Mask Sliders** leaves the shape and mask settings intact. A recipe holds up to 16 masks, 64 components per mask, 512 points per stroke and 4096 brush points in total. Mask names are limited to 80 UTF-8 bytes.

## Export

Click **Export…** for JPEG, PNG, WebP, AVIF, JXL or 16-bit TIFF. Defaults are full-size JPEG at quality 92 with source EXIF. Choose **Strip GPS** or **Strip All Metadata** for privacy. The Web, Archive and Print presets and your own saved presets set format, quality, maximum edge and privacy. Custom settings live in `export-presets.json` under `--cache`.

Choose the output folder in the panel or with `--export-dir DIR`. The default is `$HOME/Pictures/Soret Exports`. **Export** processes the marked grid photos in the background, numbering duplicate filenames. **Cancel Export** lets the current file finish and stops the remaining batch. Keep the window open until the status strip reports completion.

**Edit In…** develops the active photo as a full-resolution 16-bit TIFF in `~/.cache/soret-desktop/edit-in/` (or the chosen cache) and opens it with Preview. Enter another application name in the panel or pass `--external-editor "Affinity Photo 2"`. The cache keeps up to eight TIFFs. Save a copy elsewhere to keep your edits permanently.

Fit uses the HDR smart preview when available, with a JPEG fallback. The 1:1 view measures the Sony RCD rectangle render separately from sensor decoding, development and upload. When the sensor tile is cached, the timing shows development time. The viewport uses backing pixels, so its dimensions vary with display scale. The developer runs on that tile. **Dehaze is disabled in 1:1** because estimating airlight from a small tile would change the result while panning. Fit and full-resolution Export apply the saved Dehaze setting to the full frame. Straightening follows the full crop while panning. Vignetting and perspective corrections use the tile as their frame of reference. Use Fit or Export to judge whole-frame effects. DNG zoom uses its embedded JPEG.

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
./soret-desktop /path/to/photos --view spots --headless-render /tmp/soret-desktop-spots.png
./soret-desktop /path/to/photos --view masks --headless-render /tmp/soret-desktop-masks.png
./soret-desktop /path/to/photos --view radial --headless-render /tmp/soret-desktop-radial.png
```

The headless `spots` and `masks` views add a temporary example if the photo has none. Use `linear` or `radial` for a specific gradient, or `spots1to1`, `masks1to1` and `radial1to1` to inspect a full-resolution tile. These examples leave the saved recipe unchanged.

Additional headless views include `compare`, `compare1to1`, `bw`, `clipping` and `info`. The B&W preview runs only in headless mode and leaves the saved recipe unchanged.

The loopback test uses the workspace server binary or builds a temporary one. The RAW test measures five 1600 × 1000 pans on each Sony fixture when present in `/Users/xavier/Desktop/raws`. A synthetic portrait checks exact pixel values without those fixtures. Headless mode uses the same scene and image uploads as the visible window and checks texture availability and frame contrast before writing PNG.
