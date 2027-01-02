# Soret Desktop

See the [platform build instructions](../../README.md#build-from-source) for Blood 0.0.30 and the native dependencies. From the workspace root, use `make desktop` on macOS or Linux and `.\scripts\build.ps1` on Windows. On macOS, `make app` also creates the ad-hoc signed `dist/Soret.app`.

Launch **Soret.app**, **soret-desktop.exe** or **soret-desktop** without arguments to create or reopen the local catalog at `Pictures/Soret Library` under your home folder. Choose **Add Folder (In Place)…** or **Copy Photos to Library…** to start. You can also run the desktop from a shell.

```sh
./soret-desktop
./soret-desktop --server http://127.0.0.1:8090
```

```powershell
.\soret-desktop.exe --data "$env:USERPROFILE\Pictures\Soret Library" --import "D:\Photos"
```

Use the [server guide](../server/README.md) to start a shared catalog. Keep the unauthenticated HTTP endpoint on a trusted network. Each connected desktop subscribes to events and reconciles the visible results and selected record from the sync log. A catalog epoch change invalidates the local view. The desktop saves unacknowledged server edits atomically in `outbox-<server URL hash>.json` under `--cache`. On quit it cancels downloads and attempts a final sync with a two-second timeout per request. On restart or reconnect it checks the catalog epoch before resending the original operation IDs. If the catalog changed, it preserves the old outbox with a `.stale-<timestamp>` suffix and displays a notice. Damaged files are moved aside with a `.corrupt` suffix. Keep the cache until edits have synced. An error saving the outbox means the latest edits might only be in memory.

Use `--cache DIR` to move the download cache. The default depends on the operating system.

| System | Cache location |
| --- | --- |
| macOS | `~/.cache/soret-desktop` |
| Linux | `$XDG_CACHE_HOME/soret-desktop` when `XDG_CACHE_HOME` is absolute, otherwise `~/.cache/soret-desktop` |
| Windows | `%LOCALAPPDATA%\soret-desktop` or `%USERPROFILE%\AppData\Local\soret-desktop` |

The client prunes the oldest entries by write time before each atomic insertion. If caching fails, it logs a warning and uses the downloaded bytes directly. The limits are 128 MiB or 1,024 thumbnails, 512 MiB or 128 smart previews, and 2 GiB or 32 originals. Content IDs identify originals. Derivative keys also include the server and catalog epoch, smart preview availability and, for thumbnails, the recipe revision.

## Live control

Open **Settings → Integrations** (⌘, on macOS) and turn on **Allow external AI assistants (MCP)**. The change takes effect immediately and is saved for future launches. To enable live control for one launch, start Desktop with `--control auto`.

A local window keeps the exclusive catalog lock and serves the shared HTTP router on `127.0.0.1` at an automatically assigned port. A window opened with `--server URL` advertises that server instead. The HTTP API has no authentication, so other processes on this computer can access the catalog. Folder import through the embedded server is disabled unless you pass `--allow-import ROOT` on Desktop. Configure the same allowed directory on the MCP client. Exports still require a permitted destination on the client.

Desktop publishes `agent-control.json` and `agent-control-<pid>.json` in its cache and removes its own entries on clean exit. With `--control auto`, clients check the per-process files newest first, skip missing or refused endpoints and then try `agent-control.json`. Pass a specific discovery file to select one window by PID. On macOS and Linux an explicit `--control PATH` can also name a Unix socket. Use an absolute path shorter than 100 bytes under a private directory owned by your account with mode `0700`. The socket and discovery files use mode `0600`. Both ends check the peer UID. On Windows the path names a discovery file. The loopback TCP connection requires the file's random 256-bit token within two seconds. Keep the cache and token private.

The seven live tools work alongside the [catalog tools](../../README.md#catalog-automation).

- `ui_inspect` reads the active photo, recipe revision, query, panes, flags, zoom and Undo/Redo depths.
- `ui_navigate` sets the view (`grid`, `loupe`, `pixels`, `compare`), selection, comparison photo, panel, tool, query, stack collapse, panes and overlays. Use `tool: "none"` to leave a tool. An open crop draft returns `BUSY` until the user applies or cancels it. Set `wait_settled: false` to return before presentation.
- `ui_apply_recipe` accepts a full `recipe` or a global `patch` and an optional `expected_recipe_rev`. A saved change adds one native Undo step. A successful response with `presented: false` confirms the edit even if a filter changed the selection before presentation. Catalog patch, reset, spot, mask and applied auto edits to the active photo take the same path. During a gesture or navigation a mutation can return `BUSY`. Wait for the user to finish and inspect again.
- `ui_undo` and `ui_redo` accept `steps` from 1 to 1024.
- `ui_screenshot` captures the presented window as PNG or JPEG with an optional `max_edge`. Request lines are limited to 2 MiB and replies to 16 MiB including base64. Reduce the edge or choose JPEG for large displays. The CLI infers JPEG from `.jpg` and `.jpeg` unless you pass `--format`.
- `ui_trigger` accepts `auto_tone`, `auto_wb`, `reset_recipe`, `toggle_pick`, `toggle_reject`, `clear_flag`, `copy_recipe`, `paste_recipe`, `toggle_rail`, `toggle_inspector`, `toggle_panes`, `toggle_clipping`, `toggle_before`, `toggle_split` and `toggle_bw`. Flag and paste actions follow the current Desktop selection.

## Standalone use

```sh
./soret-desktop --import /path/to/photos  # default library
./soret-desktop --data "$HOME/Pictures/Soret" --import /path/to/photos
./soret-desktop --data "$HOME/Pictures/Soret"
./soret-desktop /path/to/photos
./soret-desktop /path/to/image.ARW --view loupe1to1
```

An explicit data directory holds the log, managed originals and previews. `--import` copies photos into the library. The desktop takes the same exclusive catalog lock as the server. Use server mode to share an open catalog. Explicit imports restore previously trashed photos.

A positional file or directory gets a separate catalog under `catalogs` in the cache directory, keyed by its resolved path. Reopening scans for new files and preserves Trash. Positional folders link originals in place. A positional file is copied. The catalog and edits stay in the cache, outside the download limits. Use `--data` for a permanent library and back it up.

### Folders

Use **+** beside **Folders** or **Import… → Add Folder (In Place)…** to register a folder. Choose **Copy Folder to Library…** or **Copy File to Library…** for managed storage. **Enter Path…** lets you switch modes. Register separate, non-overlapping roots. Identical files share a catalog entry.

Expand a folder and select a row to see its photos and all descendants. The equivalent search is `folder:"/Volumes/Photos/Day 1"`. The menu on each root offers **Rescan**, **Relocate…**, and **Remove**. Rescan skips unchanged files by size and modification time, adds new files and refreshes changed photos. Rescan follows moves within the folder and leaves trashed photos in Trash. Copy Photos to Library converts linked photos to managed originals while preserving edits and virtual copies. Removing a folder sends its entries to Trash and leaves the files alone. Both **Add Folder (In Place)…** and **Rescan Folders** are available in the command bar (⌘K or Ctrl+K).

Grid and Fit use cached previews while a drive is disconnected. The Info panel shows storage and offline status. Reconnect the drive or choose **Relocate Folder…** and select the moved root to restore 1:1, Optical Loupe, AI Denoise, external editing and export. Keep a separate backup of linked originals. To render the expanded tree for inspection, pass `--view folders --headless-render folders.png`.

### Import progress

On macOS and Windows the picker uses the native dialog. Linux uses Zenity when available. Local imports include subdirectories. Photos appear in Grid as they import. An empty library shows import progress until the first photos arrive. The status strip then shows progress and **Cancel** stops after the current file. Already imported photos stay in the catalog.

With a shared catalog, **Import…** chooses a single local file to upload. **Server Folder** submits one request for a path on the server. The server handles this request without per-file cancellation or progress.

The path field expands `~` and `~/` (also `~\` on Windows) for local paths, including **Upload File** in server mode. **Server Folder** sends the path as entered, so use a path the server can read. Blood 0.0.26 does not expose file drops to the window.

## Controls

Use ⌘ on macOS and Ctrl on Windows and Linux.

| Action | Shortcut |
| --- | --- |
| Open selected photo | Enter, E, D or double-click |
| Return to Grid | G or Escape |
| Move between photos at any zoom | Left or Right |
| Move one row in Grid | Up or Down |
| Toggle Library | ⌘[ |
| Toggle Inspector | ⌘] |
| Hide or restore both panes | ⌘ + backslash, or Tab in Grid |
| Toggle the Darkroom console | Tab in Darkroom |
| Maximize or restore the window | Double-click the empty header on macOS or the native title bar on Windows and Linux |
| Switch between Fit and the last zoom level | Z or click the photo |
| Zoom in one step, up to 800% | ⌘+ or ⌘= |
| Zoom out one step | ⌘- |
| Fit the photo to the window | ⌘0 |
| View at 100% | ⌘1 |
| View at 200% | ⌘2 |
| View at 400% | ⌘4 |
| Zoom around the pointer | Ctrl + scroll, ⌘ + scroll or pinch on a Mac trackpad |
| Toggle zoom around the pointer | Two-finger double-tap on a Mac trackpad |
| Pan while zoomed in | Drag, scroll or Shift + arrow keys |
| Toggle the Optical Loupe | L |
| Dismiss the Optical Loupe | Escape |
| Toggle Compare | Shift + C |
| Step the candidate in Compare | Left or Right |
| Toggle Auto-Advance | A |
| Toggle photo information | I |
| Sample white balance | W, then click a neutral patch |
| Cancel the white balance picker | Escape |
| Toggle clipping warnings | J |
| Toggle black and white | V |
| Auto Tone | Shift + A |
| Compare before and after | Backslash |
| Toggle split comparison | Shift + backslash, then drag the divider |
| Show or hide the filmstrip | F |
| Crop in Fit | C, then Enter to apply or Escape to cancel |
| Toggle Spots | Q |
| Toggle Masks | M |
| Toggle the active mask’s ruby overlay | O |
| Hide or show on-photo pins and guides | H |
| Decrease spot or brush radius | [ |
| Increase spot or brush radius | ] |
| Paint a subtracting brush stroke | Hold Option while painting |
| Remove the selected spot in Spots | Delete or Backspace |
| Leave Spots or Masks and stay in Darkroom | Escape |
| Focus Search | ⌘F |
| Open the command bar | ⌘K |
| Open Export | ⌘E |
| Open Info | ⌘I |
| Import | ⌘ + Shift + I |
| Undo across the library | ⌘Z |
| Redo across the library | ⌘ + Shift + Z or Ctrl + Y |
| Copy develop settings | ⌘C, with or without Shift |
| Paste develop settings | ⌘V, with or without Shift |
| Select a range | Shift-click |
| Toggle one photo in the selection | ⌘-click or Ctrl-click |
| Select all matching photos | ⌘A |
| Clear extra selections in Grid | Escape |
| Trash or restore selected photos | Delete or Backspace |
| Pick, reject or unflag | P, X, U |
| Clear or set stars | 0–5 |
| Red, yellow, green or blue | 6–9 |

**History** shows the latest 200 recipe changes for the current photo or virtual copy, newest first. The dot marks the active step. Hover over a step or snapshot to preview it. Click to restore it as a new edit that you can undo. Later steps stay in the catalog, even after a restart.

Choose **+ Save** to name a snapshot or **Rename** to change its name. Enter confirms and Escape cancels. Use **×** to delete a snapshot. Each photo holds up to 64 snapshots with names of 1–80 characters. The Command Bar (⌘K) also offers **History & Snapshots** and **Save Snapshot…**.

Text fields handle their own copy, paste, select all and undo shortcuts. In Search, Escape clears the query and a second Escape leaves the field. In Title or Caption, Escape discards the draft. Outside a field, **Undo** and **Redo** follow the last action across photos and return to its first affected photo, even after Auto-Advance. Each batch takes one step. The Undo stack includes develop settings, flags, stars, labels, Trash and Restore, tags, albums, metadata, stacks and their covers, virtual copies, preset changes and smart album changes. Undo cancels a queued batch before stepping back through completed actions. Undoing a virtual copy moves it to Trash. Redo restores it. Undo and Redo last for the current session. Click **Undo** in the message at the bottom of the window to reverse the latest action.

The desktop remembers the window dimensions, pane visibility, thumbnail size, sort order and inspector panel in `preferences.json` under `--cache`. The header buttons toggle each pane independently. **Shortcuts** at the bottom of the Library expands a quick reference. In Info and Export fields, Tab advances to the next field and Shift+Tab moves back. Pane shortcuts yield to text fields. Crop, Spots, Masks and Export reopen a hidden Inspector. On macOS, header double-clicks use the available display area and have no effect in native full screen. Moving or resizing a maximized window makes its new frame the next restore position.

Grid and the Filmstrip scroll across all results without changing the active photo. Drag the Grid scrollbar to jump through a large catalog. Use the slider above the Grid to choose a thumbnail size from 120 to 320 points. **Select All** follows the current query and stack filter. The status shows **Selecting…** while the desktop collects matching IDs.

**Compare** opens the two marked photos or the current photo and its neighbor. Left and Right or **Prev** and **Next** change the candidate, keeping the first photo fixed. Delete moves the focused photo to Trash. Click **Undo** in the confirmation to bring it back. Click either pane to target it with the keyboard. The coral border follows the focused photo when you swap sides. Use **Z** for Fit or the last pixel zoom level. Drag either pane to move both or unlock pan to inspect different areas. Each pane has its own flags and stars. Auto-Advance moves after a flag or rating in single-photo culling.

The Grid chips toggle Picks, four stars and up, edited photos, virtual copies and RAW files. Each chip adds a condition to your current search. Click it again to remove that condition. Use the header’s sort menu to choose date, rating, ISO or filename order. **Auto-Stack** groups unstacked exposures from the same camera model up to two seconds apart. Use **Stack Selected** to group manually. **Collapse Stacks** shows the covers. **Unstack** on a collapsed stack removes all members. Click the count to expand the stack and choose individual members to remove or **Make Cover**.

Enter a search and click **Save** beside it to name a smart album. Expand a year in **Dates** to filter by month, or click the year itself. **Info** edits the active title and caption, tags and albums. Title and caption changes save when you leave the field, switch photos or quit. Time shifts apply to all selected photos. Hours and minutes have separate signs, so enter `-1` and `-30` to subtract 90 minutes. **Virtual Copy** creates an independent edit using the same original.

Search uses the catalog grammar, for example `lens:600mm iso:>=3200 stars:>=4 flag:pick`. Click a tag or album in the library to filter. Use **Info** to add a name to every selected photo. Click the × on a tag or album to remove it from the active photo. Hover over a smart album or saved preset to reveal its delete button. You can undo the deletion from the message at the bottom of the window. In Grid and Loupe, the brighter border marks the active photo. Sliders edit this photo. Flags, ratings, color labels, paste, Trash, Restore and Export apply to the whole selection. A paste that needs offline records waits for the connection to recover. Keep the window open until the paste completes.

## Develop

Open the white balance menu to choose from seven camera-relative settings. Dismiss it without choosing to preserve custom values. **Eyedropper** samples a neutral patch of the loaded preview or 1:1 tile. Press **J** or click either histogram warning dot to mark pixels with a blown channel red and pure black pixels blue. These warnings leave the recipe unchanged. **Mixer** switches between HSL and the eight B&W channels. Grade stays active for split toning. Basic includes Texture and Film Grain. **Optics** controls lens correction, chromatic aberration, purple and green defringing, distortion and perspective. Lens correction and CA switches affect 1:1 RAW and full export.

**Auto** in Tone meters the framed photo and sets exposure, contrast, highlights, shadows, whites, blacks and vibrance. It resets saturation to zero. **Auto WB** estimates temperature and tint from near-neutral areas. Each action can be undone separately.

Choose **Edit** to open the nine adjustment cards. Drag a card by its handle to change the order, or press Tab to open the two-column console. Drag the numeric value horizontally to adjust it, or click to type an exact setting with a decimal point or comma. Enter or leaving the field applies it. Escape cancels. Hold Option (Alt on Windows and Linux) while dragging the slider for finer control. Left and Right adjust a focused slider by one step, or ten with Shift. Double-click the label, track or knob to reset the slider, or press Backspace when it has focus.

In **Curves**, choose a channel, then click to add a point or drag an existing one. Double-click a point to remove it, or select it and press Delete, Backspace or **Delete point**. Use **Reset channel** to clear the curve. HSL edits one of eight bands at a time. In **Grade**, drag from the center of the wheel to increase saturation. The angle sets hue.

In **Crop**, choose an aspect ratio and drag a side, a corner, or the inside of the box. Use **Swap orientation** for the reciprocal ratio. Straighten and transforms preview the whole frame. The crop stays inside the rotated image to keep streaks off the edges. Apply, switching photos, changing views or opening another tool saves a changed crop as one Undo step. Cancel or Escape discards the draft. The split comparison uses the same geometry on both sides.

The eight built-in looks and custom presets preserve the destination photo’s crop, spots, masks and LUT. Custom presets can include Film settings. They exclude catalog LUTs so you can use them across libraries. The desktop stores presets in `presets.json` under `--cache`. **Copy** captures the full recipe. **Paste** preserves each destination’s crop, spots and masks. Choose **Paste…** in the bottom dock to include any of those modules explicitly or to transfer only certain settings.

### Film and LUTs

Open **Film** and choose a stock. Each stock starts with its own process and grain settings. Select **Off** to remove the emulsion, or use the header switch to bypass the whole card temporarily. Editing a control wakes the card. Use **Push / Pull** for development and **Print Exp** for output exposure. The format changes the scale of the grain and light scatter. Open **Lab** for printer lights, paper grade, pre-flash, interlayer effects, glare, acutance, halation radius and threshold, grain color and toning.

**Compare Stocks** shows Portrait 400, Halation 800T, Vivid Slide 50 and Classic Mono 400 beside your current edit. Adjust Amount, then keep one result in a single Undo step or make a new look. Search the Command Bar for a stock name, **Toggle Film** or **Compare Film Stocks**.

**Import .cube…** accepts 1D and 3D LUTs up to 16 MiB. The catalog stores a validated copy under its content hash. Only the filename and catalog key travel with the recipe. Set **Strength** from 0 to 1 or click **×** to remove it. Selective paste groups LUTs with Color and gives Film its own checkbox. Keep the LUT blobs with your library when moving or backing it up. If a blob is missing, previews and exports skip that LUT and keep the rest of the recipe.

Use `soret-cli --data DIR controls film` to see the typed controls. For example, `soret-cli --data DIR develop ID --set film.enabled=true 'film.stock="Halation800T"' 'film.process="Theater23"' film.halation=65 film.grain=40` sets those values explicitly.

### Spots and local masks

Open **Spots** or **Masks** from the inspector or keyboard. When the Inspector is hidden, wide windows also show both buttons in the Loupe strip. From Grid, either tool opens the current photo in Fit. Press **Z** to switch between Fit and the last pixel zoom level. Zooming in centers on the selected spot or mask geometry. Use Shift + arrow keys to pan while a tool is active. **Escape** closes the tool. A second **Escape** returns to Grid.

**Spots** removes a blemish with **Heal** or copies pixels with **Clone**. Click to place a target. A gold ring marks the target while the desktop chooses a source. At 1:1, the desktop uses the full preview if the RAW tile is too small for the search. Drag the white target or gold source, or use **Auto Source** to choose again. Size is the radius as a percentage of the shorter image edge. Size, feather, opacity and mode apply to the selected spot and carry over to the next one. A placement or drag takes one Undo. Each photo supports 128 spots.

In **Masks**, open **+ New Mask** and choose a shape. If there are several masks, open the mask list beside the selected name to switch between them. Edit the selected name and press Enter or leave the field to save the rename as one Undo step. The eye toggles the mask. Expand **Components** to choose a shape from **+ Add**, **− Subtract** or **Intersect**. Each component can be inverted or removed. Mask inversion and opacity apply to the combined area. Press **O** to check the ruby coverage or hide it while judging adjustments.

- Drag either end of a linear gradient to change its direction and falloff. Drag the middle to move it.
- Drag the center of a radial gradient to move it, a white handle to resize it, or the outer gold handle to rotate it.
- Choose **Brush**, then paint on the image. Each stroke creates one component. Hold **Option** to subtract. Size, feather and flow control the brush.
- Set the low and high limits of **Luma Range**. A high value of 1.00 includes HDR highlights.
- Adding **Color Range** activates **Pick Color**. Click the photo to sample once. To sample again, click **Pick Color** first. Sampling accounts for spots and earlier masks, before this mask’s adjustments.

Choose **Tone**, **Color** or **Detail** below Components to adjust the mask. Collapse Components to keep the selected group in view. **Reset Mask Sliders** leaves the shape and mask settings intact. A recipe holds up to 16 masks, 64 components per mask, 512 points per stroke and 4096 brush points in total. Mask names are limited to 80 UTF-8 bytes.

## Export

Click **Export** for JPEG, PNG, WebP, AVIF, JXL or 16-bit TIFF. Defaults are full-size JPEG at quality 92 with source EXIF. Drag the Quality slider or click its value and type a number from 1 to 100. Choose **Strip GPS** or **Strip All Metadata** for privacy. The Web, Archive and Print presets and your own saved presets set format, quality, maximum edge and privacy. Custom settings live in `export-presets.json` under `--cache`.

Use **Choose…** in the Export panel, type a folder path or set it with `--export-dir DIR`. The default is `Pictures/Soret Exports` under your home folder. **Export** processes the selected photos in the background, numbering duplicate filenames. **Cancel Export** works for one or more photos. Encoding can take time to finish. Cancellation skips writes that have yet to start and preserves files already written. After export, use the completion message to reveal the last saved file in Finder or Explorer, or open its folder on Linux.

**Edit In…** develops a full-resolution 16-bit TIFF under `edit-in` in the cache. The cache keeps up to eight TIFFs. Save a copy elsewhere to keep your edits permanently.

- On macOS the default is Preview. Enter an application name such as `Affinity Photo 2` or clear the field for the system default. Entering `Default` also selects the system default.
- On Windows and Linux the field starts empty. Leave it empty or enter `Default` to use the system association. For a specific editor enter an executable name, such as `mspaint.exe` or `gimp`, or an absolute executable path. Windows paths must end in `.exe`.

The same choices work with `--external-editor APP`. Supply only the application name or executable. Soret passes the TIFF as a separate argument.

## Preview quality and timing

Click a point in Fit to inspect it at the last zoom level (initially 100%). Click again without dragging to return to Fit. The arrow beside the **1:1** or zoom percentage tab lists 100%, 200%, 400% and 800%. At 100%, one image pixel maps to one physical display pixel. Higher levels replicate pixels without smoothing. Left and Right preserve the same relative location across a burst, even if the image dimensions change.

Press **L** to open the Optical Loupe over Fit. Drag the **Tethered Focus Box** or click another point in the photo. The dot marks the sample, and the box shows the area in the lens with a minimum size so you can still grab it at 800%. The preview follows the box until you drag the panel to park it. Double-click the pixel coordinates or reopen the loupe to restore automatic placement.

Click the percentage to cycle through 100%, 200%, 400% and 800%. You can also use **⌘+** and **⌘-**, scroll over the panel, or pinch on macOS. Press **Escape** to close the loupe.

Click **Split** in the panel or choose **Toggle Optical Loupe Split** in the command bar. The left side shows Before and the right side follows live edits. Both use the same crop and orientation. Drag the divider to compare a detail or double-click it to recenter. **J** shows clipping on both sides. Press `\` to temporarily show Before across the whole photo and lens, then press it again to restore the split.

Fit uses the HDR smart preview when available, with a JPEG fallback. When sensor decoding succeeds, Grid uses the neutral sensor rendering and measures the selected RAW histogram at Fit resolution. Reimporting an older RAW refreshes its stored derivatives without resetting edits. The zoomed viewport uses backing pixels, so its dimensions vary with display scale.

At 100%, Darkroom and Compare render the visible viewport first. Slider edits reuse the linear tile and develop only the visible area. After 80 ms of idle time, a background task prepares up to 384 extra pixels per side for straight, unwarped crops, subject to a pixel budget. Small pans then copy the visible pixels from that cache. Vignette and grain use the exact viewport throughout a pan to keep their reference frame consistent. Before and Split request a neutral render only when needed.

During a drag, scroll or keyboard pan, the histogram holds its last measured bins while the clipping indicators follow the displayed slice. A RAW pan outside the cached tile uses a smaller bilinear draft. Releasing the drag, entering another tool or pausing for 120 ms after panning restores RCD quality and refreshes the visible histogram.

**Dehaze is disabled in pixel zoom and the Optical Loupe** because estimating airlight from a small tile would change the result while panning. Fit and full-resolution Export apply the saved Dehaze setting to the full frame. At pixel zoom, straightening follows the full crop while perspective and distortion corrections use the viewport. The Optical Loupe maps its target through the full photo’s corrections, then shows the underlying pixels without warping them again. Vignette is centered on the lens tile, just as it is centered on the viewport at 1:1. Use Fit or Export to judge whole-frame effects. Sony ARW and supported Bayer DNG use Heme sensor tiles. Other supported RAWs use a full-resolution linear Display P3 raster from the [optional LibRaw runtime](../../README.md#optional-camera-raw-support). DNG zoom can fall back to an embedded JPEG only for photos without a smart preview. A sensor import requires a working decoder at 1:1.

## Verification

```sh
export PATH="$HOME/.blood/bin:$PATH"
blood check
blood test pkg/catalog pkg/ingest pkg/server pkg/wasm pkg/desktop
blood lint pkg/catalog pkg/ingest pkg/server pkg/wasm pkg/desktop
BLOOD_CPU=native blood test pkg/desktop --release --show-output
BLOOD_CPU=native BLOOD_NO_VERDICT_CACHE=1 blood test --release pkg/desktop -k "61 MP Retina" --show-output
make desktop
./soret-desktop /path/to/photos --view film --headless-render /tmp/soret-film.png
./soret-desktop /path/to/photos --view film-strip --headless-render /tmp/soret-stocks.png
./soret-desktop /path/to/photos --view loupe --headless-size 1180x720 --headless-render /tmp/soret-desktop-narrow.png
./soret-desktop /path/to/photos --view grid --headless-render /tmp/soret-desktop-grid.png
./soret-desktop /path/to/photos --view loupe --headless-render /tmp/soret-desktop-loupe.png
./soret-desktop /path/to/photos --view crop --headless-render /tmp/soret-desktop-crop.png
./soret-desktop /path/to/photos --view split --headless-render /tmp/soret-desktop-split.png
./soret-desktop /path/to/photos --view loupe1to1 --headless-render /tmp/soret-desktop-loupe1to1.png
./soret-desktop /path/to/photos --view spots --headless-render /tmp/soret-desktop-spots.png
./soret-desktop /path/to/photos --view masks --headless-render /tmp/soret-desktop-masks.png
./soret-desktop /path/to/photos --view radial --headless-render /tmp/soret-desktop-radial.png
```

Headless rendering defaults to 1440 × 920 points at 2× scale. Use `--headless-size WIDTHxHEIGHT` to change the logical size. The headless `film` and `optical-split` views temporarily apply Halation 800T with Theater 23. Use `film-strip` for the four-stock Test Strip and `filmstrip` for the thumbnail rail. The headless `spots` and `masks` views add a temporary example if the photo has none. Use `linear` or `radial` for a specific gradient, or `spots1to1`, `masks1to1` and `radial1to1` to inspect a full-resolution tile. These examples leave the saved recipe unchanged.

Use `--view optical` for the Optical Loupe, `--view optical-split` for its Before/After split, or `--view zoom400` for 400% zoom. With `--headless-render`, pass `--headless-focus 0.6,0.35` to position the target in normalized photo coordinates measured from the top left.

Additional headless views include `compare`, `compare1to1`, `bw`, `clipping`, `info` (photo overlay), `metadata` (Info panel) and `export`. The headless B&W preview leaves the saved recipe unchanged.

The loopback test uses the workspace server binary or builds a temporary one. The RAW test measures five 1600 × 1000 pans on each Sony fixture when present in the directory selected by `SORET_RAWS_DIR`. The 61 MP Retina benchmark uses `DSC07311.ARW` and `DSC01459.ARW` from the same directory. For an 1800 × 1632 viewport, it reports median times for five RCD settles after draft pans, seven exposure slider ticks and nine 64-pixel pans inside the warmed cache. It runs a neutral recipe and a recipe with Clarity 25 and Sharpen 40. The foreground timings exclude decoding, background cache preparation and GPU upload. Synthetic images check exact pixel values without those fixtures. Headless mode uses the same scene and image uploads as the visible window and checks texture availability and frame contrast before writing PNG.
