# Changelog

All notable changes to Soret will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- Upgraded workspace toolchain and dependencies to Blood `0.0.30`.
- Pinned verified GitHub Release tarballs with SHA-256 checksums for Blood installation on Linux and macOS CI/release runners, replacing unverified `curl | sh`.
- Added repeatable `--allow-host HOST` CLI flag to `soret-server` for trusted reverse-proxy hostnames.
- Added Wasm build and zero-import verification to the Windows CI workflow (`verify-windows`).
- Added `session_wb_eyedropper`, `session_auto`, `session_suggest_spot_source`, `session_mask_overlay_rgba`, and `session_color_pick` exports to `soret.wasm` to avoid repeated linear preview re-decoding.

### Security
- Enforced `lstat` and no-follow descriptor opens across `LocalBlobStore` and LUT loading to prevent symlink escapes.
- Blocked client sync operations from using the reserved `folder-` server operation ID prefix.
- Capped `POST /api/ops` and `POST /api/sync` batches to 2,000 operations to prevent memory amplification and database mutex starvation.
- Bounded curve point counts (`<= 256`), `op_id`/`client_id`/tag/album lengths, and validated finite non-negative `f_number`/`focal_length_mm` metadata in catalog sync operations.
- Confined `POST /api/import/folder` `allowed_roots` against server `--root` directories with uniform `"outside allowed roots"` errors to eliminate host path oracles, enforced `recursive: false` and directory confinement on `selected_file`, and capped concurrent multipart uploads (`MAX_UPLOADS = 4`).

### Fixed
- **Catalog:** Preserved master `log.linked` entries when relocating folders with virtual copies and rejected no-op `RelocateFolder` operations.
- **Catalog:** Rejected redundant and trailing slashes in `valid_absolute`, sanitized `relocated_path` suffixes against path escape, and keyed `folder_tree` aggregation by canonical path key.
- **Catalog:** Validated blob byte lengths in `Database.ingest_checked`, avoided overwriting intact managed originals, and ensured rollback cleanup on early returns.
- **Catalog:** Framed multi-operation `sync.ndjson` commits on a single line for crash-atomic replay.
- **Catalog:** Rejected restoring linked photos whose root folder was removed, preserved managed `smart_preview_key` during repair, fixed `log.replacements` shared-hash removal and chained `content_id` rehashing, fixed `NaN` numeric range filtering and `deleted:false` `stack_count` calculation, and guarded `stack_unassigned` against `u64::MAX` overflow.
- **AI & Ingest:** Fixed top-row flood-fill jump to `(0, 0)` in `clicked_object`, enabled Bayer denoise cache reuse for linked and default managed RAWs, and clamped `map_coords` output in `pick_color_range`.
- **AI & LibRaw:** Normalized `/` to `\` and heap-allocated wide path buffers before Windows `LoadLibraryExW`, fixed thread-safety and teardown of `seg_cache` in `ort_shim.c`, guarded `soret_ai_probe` against NULL/overflow, verified host OS and CPU before runtime downloads, and cleaned up partial runtime binaries on install/load failure.
- **Ingest & Wasm:** Deduplicated EXIF IFD tags and bounds-checked strips in `tiff_with_exif`, added the 4th JXL TOC tier and dynamic strip rows for ultra-large/narrow images, and fast-failed invalid recipes on all `soret.wasm` exports.
- **Server, Automation & CLI:** Registered tracked requests (`FOLDER`, `BATCH_EXPORT`, `AI`) on the HTTP reactor thread so pre-worker client disconnects cancel cleanly, and wired per-request cancellation into unrestricted folder imports.
- **Server, Automation & CLI:** Marked remaining batch items `not_attempted` on cancellation, fixed `apply_spot_ops` `auto_source` conflict checks and probing, polled `Progress.cancelled()` in `control.blood` RPC framing, surfaced `CATALOG_CHANGED` in `LocalBackend`, sanitized leading/trailing dots and whitespace in `safe_stem`, and exited non-zero on `rescan` storage errors in `soret-cli`.
- **Web:** Handled HTTP `409 catalog_changed` in `Outbox.send` by resetting to the new epoch, pruned stale-epoch outbox keys on startup, and probed `/api/sync` on SSE reconnect even when `seq` matches the cursor.
- **Web:** Recovered cleanly from `wasm-worker.js` load errors, awaited `preparePromise`, preserved live Wasm workers on recoverable `n === -1` errors, and capped `#geometry` worker recreation at 3 attempts.
- **Web:** Fixed `needsBrushOperation` invert lock in `local-tools.js`, preserved marks on evicted Grid pages during Ctrl/Cmd-unselect, restricted document `drop` interception to `Files` when no other modal is open, restored `recipe_rev` on `endCrop(false)`, and kept `#loupe-compare` disabled in `cropUI` when `total < 2`.
- **Desktop:** Reported `settings_open` in `ui_inspect` and returned `BUSY` for mutating control calls while Settings is open.
- **Desktop:** Cleared pinned photo ID and active modal/tool state on remote catalog epoch changes.
- **Desktop:** Switched deadlines, debounces, and retry backoffs to the monotonic clock while keeping wall-clock timestamps for sync operations.
- **Desktop:** Preserved valid saved window dimensions so preferences still persist when the window is smaller than `1180×720`.
- **Desktop:** Allowed selective paste with only the `Film` module checked, and accepted parentheses in absolute Windows external editor paths (such as `Program Files (x86)`).
- **Desktop:** Moved the native OS file picker onto a background worker so opening dialogs no longer blocks the UI event loop or control IPC.
- **Desktop:** Classified `control_listener` accept errors and switched idle waits to `std.sys.Poll.wait`, fixed `tick_calls` redraw signaling, surfaced `ModelReply.status`, made headless rendering scale-aware, bounds-checked `deliver(.Preset)`, allowed `.Copy` in Compare Command Palette, fixed Compare `matched_view` for unloaded peers, re-centered and recalled look on Paste, fixed Film disabled controls and `CONTROL_COUNT`, guarded zero dimensions in `darkroom.blood`, added `LocalAction.CancelName` so Escape discards mask renames without leaving Masks, and kept the Presets drawer and `⌘[`/`⌘\` layout shortcuts consistent.

### Performance
- **Catalog:** Added a per-photo `history_ops` index, deferred `SearchIndex` construction until after `SyncLog.open` replay, split `SearchIndex` string interning into per-category tables, removed redundant recipe validation in `apply_recipe_if_rev`, moved `.cube` hashing/parsing outside the LUT mutex, and switched the LUT cache to true LRU eviction.
- **AI & Ingest:** Skipped `linear_proxy` when denoise input is already tightly packed linear F32 RGB, parallelized fractional Bayer blend in `derivative.blood`, and eliminated double raster matte decoding in `develop_shim.blood`.
- **Server & Automation:** Added a dedicated 256-slot `Cache.verified` LRU, tracked active `/develop` preview digests so concurrent leases cannot evict a Compare peer, reused `s.decoded` across AI derivatives, moved `GET /health` to `Workers`, avoided eager `BlobStore.lut` reads on `304`/cache hits, and cached `cas_recipe` probing in `HttpBackend`.
- **Web:** Deferred 300×300 Oklab color wheel rendering until Color Grading is visible with allocation-free pixel writes, and computed JPEG/Wasm histogram clipping in a single pass with zero canvas readback for Wasm previews.
- **Desktop:** Skipped redundant `/api/facets` requests in `Remote.page` unless facets are needed (`.Browse` and final `.Locate` page).
- **Desktop:** Maintained an O(1) `State.marked_set` alongside `State.marked` to eliminate per-frame linear scans across large selections.
- **Desktop:** Added negative caching for missing remote LUTs and AI derivatives, wired cancellation atomics into import scanning and batch/paste/shift/unstack/locate workers, indexed batch edits in O(N+E), freed GPU `look_tiles` and Grid Loupe textures via `needs_prune` and cleared `Slot.blend` on source swaps, pruned `look_amount` intervals, included `.Blending` in `look_params()`, cached `copy_counts_cache`, and unified `timeline_bar` into a single pass.

## [0.1.0] - 2027-01-01

Initial public release of Soret (`soret-desktop`, `soret-server`, `soret-mcp`, `soret-cli`, and `web/soret.wasm`).
