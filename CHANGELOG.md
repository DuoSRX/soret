# Changelog

All notable changes to Soret will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2027-01-02

### Added
- **Server:** Added repeatable `--allow-host HOST` CLI flag to `soret-server` for trusted reverse-proxy hostnames.
- **Wasm:** Added `session_wb_eyedropper`, `session_auto`, `session_suggest_spot_source`, `session_mask_overlay_rgba`, and `session_color_pick` exports to `soret.wasm` to avoid repeated linear preview re-decoding.
- **CI:** Added Wasm build, zero-import verification, and Node web test suites to CI across macOS, Linux, and Windows.

### Changed
- **Toolchain & CI:** Upgraded workspace toolchain and dependencies to Blood `0.0.30`, pinned verified GitHub Release tarballs with SHA-256 checksums for Unix Blood installs (replacing `curl | sh`), cached Blood package/build stores in `setup-blood`, and parallelized `verify` and `build` in the release workflow.
- **Automation & MCP:** Raised the Desktop control IPC request limit from 1 MiB to 2 MiB to match `BATCH_BYTES`, and added `color.lut_key` / `color.lut_name` to the MCP `recipe` schema and `modules()`.
- **Server:** Completed startup `--import` before binding TCP and added graceful `SIGINT`/`SIGTERM` shutdown.

### Security
- **Catalog:** Enforced `lstat` and no-follow descriptor opens across `LocalBlobStore` and LUT loading to prevent symlink escapes.
- **Catalog:** Blocked client sync operations from using the reserved `folder-` server operation ID prefix, capped curve point counts (`<= 256`), bounded `op_id`/`client_id`/tag/album text lengths, and validated finite non-negative `f_number`/`focal_length_mm` metadata.
- **Server:** Capped `POST /api/ops` and `POST /api/sync` batches to 2,000 operations and concurrent multipart uploads to 4 (`MAX_UPLOADS = 4`).
- **Server & Automation:** Confined `POST /api/import/folder` `allowed_roots` against server `--root` directories with uniform `"outside allowed roots"` errors to eliminate host path oracles, and enforced `recursive: false` and directory confinement on `selected_file`.
- **Packaging:** Hardened release and macOS app packaging scripts against multiline, `.`, and `..` version strings as well as symlinked `dist/` paths.

### Fixed
- **Catalog:** Preserved master `log.linked` entries when relocating folders with virtual copies, rejected no-op `RelocateFolder` operations, advanced `audit` winners on `RemoveFolder`, rejected redundant/trailing slashes in `valid_absolute`, sanitized `relocated_path` suffixes against path escape, and keyed `folder_tree` by canonical path.
- **Catalog:** Validated blob byte lengths in `Database.ingest_checked`, avoided overwriting intact managed originals, ensured rollback cleanup on early returns, and framed multi-operation `sync.ndjson` commits on a single line for crash-atomic replay.
- **Catalog:** Rejected restoring linked photos whose root folder was removed, preserved managed `smart_preview_key` on repair, fixed `log.replacements` shared-hash removal and chained `content_id` rehashing, fixed `NaN` numeric range filtering and `deleted:false` `stack_count`, validated same-batch `similar:` queries, and guarded `stack_unassigned` against `u64::MAX` overflow.
- **AI & LibRaw:** Fixed top-row flood-fill jump to `(0, 0)` in `clicked_object`, enabled Bayer denoise cache reuse for linked and default managed RAWs, normalized `/` to `\` and heap-allocated wide path buffers before Windows `LoadLibraryExW`, fixed thread-safety and teardown of `seg_cache` in `ort_shim.c`, guarded `soret_ai_probe` against NULL/overflow, verified host OS/CPU before runtime downloads, cleaned up partial runtime binaries on install/load failure, and preserved `UnsupportedFormat` (`LIBRAW_MISSING`) and `LimitExceeded` errors in `predict`.
- **Ingest & Wasm:** Clamped `map_coords` in `pick_color_range`, guarded `meter()` against `NaN` crops, deduplicated and bounds-checked EXIF IFD strips in `tiff_with_exif`, avoided double EXIF parsing in `export_exif`, skipped repeated JPEG `0xFF` fill bytes in `preview_exif`, added the 4th JXL TOC tier and dynamic strip rows for ultra-large/narrow images, bypassed unmodified-JPEG pass-through when a `CubeLut` is explicitly supplied, validated images before registering parent folder roots in `ingest_file_in_place`, applied custom ICC-to-sRGB transforms in `wasm.blood` `decode()`, rejected non-finite `SPRX` floats, and fast-failed invalid recipes across all `soret.wasm` exports.
- **Server, Automation, MCP & CLI:** Registered tracked requests (`FOLDER`, `BATCH_EXPORT`, `AI`) on the HTTP reactor thread so pre-worker client disconnects cancel cleanly, wired per-request cancellation into unrestricted folder imports, marked cancelled batch items `not_attempted`, validated `select_mask` parameters/limits before AI inference, fixed `apply_spot_ops` `auto_source` conflict checks and probing, polled `Progress.cancelled()` in control RPC framing, surfaced `CATALOG_CHANGED` in `LocalBackend`, sanitized leading/trailing dots and whitespace in `safe_stem`, fixed `-h`/`--help` flag-value interception across `soret-server`/`soret-mcp`/`soret-cli`, stopped `--ids` from swallowing subcommands, deduplicated repeated CLI JSON flags, and exited non-zero on `soret-cli rescan` storage errors.
- **Web:** Handled HTTP `409 catalog_changed` in `Outbox.send` by resetting to the new epoch, pruned stale-epoch `localStorage` keys on startup, and probed `/api/sync` on SSE reconnect even when `seq` matches the cursor.
- **Web:** Recovered cleanly from `wasm-worker.js` load errors, awaited `preparePromise`, preserved live Wasm workers on recoverable `n === -1` errors, and capped `#geometry` worker recreation at 3 attempts.
- **Web:** Fixed `needsBrushOperation` invert lock, preserved marks on evicted Grid pages during Ctrl/Cmd-unselect, restricted document `drop` interception to `Files` when no other modal is open, restored `recipe_rev` on `endCrop(false)`, kept `#loupe-compare` disabled in `cropUI` when `total < 2`, fixed Auto-Advance on `Shift+9`, normalized exact facet `aria-pressed` matching, suppressed `"Recipe pasted to 0"` toasts, clamped `grid.resize` dimensions, kept `#engine` in sync with active renderer, and increased export `revokeObjectURL` delay to 60 s.
- **Desktop:** Reported `settings_open` in `ui_inspect` and rejected mutating control calls with `BUSY` while Settings is open, cleared pinned photo ID and modal/tool state on remote catalog epoch changes, switched deadlines/debounces/backoffs to the monotonic clock, preserved valid saved window dimensions below `1180×720`, allowed selective paste with only `Film` checked, accepted parentheses in Windows external editor paths, and moved the native OS file picker onto a background worker.
- **Desktop:** Classified `control_listener` accept errors with `Poll.wait`, fixed `tick_calls` redraw signaling, handled `try_send`/`try_recv` channel errors without wedging `busy` or spinning `tick_models`, surfaced `ModelReply.status`, made headless rendering scale-aware and expanded `~` on `--headless-render`, made Windows custom discovery path comparison case-insensitive, bounds-checked `deliver(.Preset)`, allowed `.Copy` in Compare Command Palette, fixed Compare `matched_view` for unloaded peers, fixed 1:1 RAW "Before" optics comparison, retried transient `.Lens` failures, re-centered and recalled look on Paste, fixed Film disabled controls and `CONTROL_COUNT`, guarded zero dimensions and narrow-viewport clamps, added `LocalAction.CancelName` so Escape cancels mask renames without leaving Masks, unescaped quotes/backslashes in `scope_title`, preserved Redo on neutral grading wheel double-click, clamped upward `popup_menu` Y, honored `shown` in `sidebar_button`, added the missing `"History"` tooltip, and kept the Presets drawer and `⌘[`/`⌘\` layout shortcuts consistent.

### Performance
- **Catalog:** Added a per-photo `history_ops` index, deferred `SearchIndex` construction until after `SyncLog.open` replay, split `SearchIndex` string interning into per-category tables, removed redundant recipe validation in `apply_recipe_if_rev`, moved `.cube` hashing/parsing outside the LUT mutex, and switched LUT caching to true LRU eviction.
- **AI & Ingest:** Skipped `linear_proxy` when denoise input is already tightly packed linear F32 RGB, parallelized fractional Bayer blend in `derivative.blood`, and eliminated double raster matte decoding in `develop_shim.blood`.
- **Server & Automation:** Added a dedicated 256-slot `Cache.verified` LRU, tracked active `/develop` preview digests so concurrent leases cannot evict a Compare peer, reused `s.decoded` across AI derivatives, moved `GET /health` to `Workers`, avoided eager `BlobStore.lut` reads on `304`/cache hits, and cached `cas_recipe` probing in `HttpBackend`.
- **Web:** Deferred 300×300 Oklab color wheel rendering until Color Grading is visible with allocation-free pixel writes, computed histogram clipping in a single pass with zero canvas readback for Wasm previews, and eliminated layout thrashing during Compare `pointermove`.
- **Desktop:** Skipped redundant `/api/facets` calls in `Remote.page`, maintained an O(1) `State.marked_set`, added negative caching for missing remote LUTs and AI derivatives, refreshed mtime on remote disk cache hits for true LRU eviction, cached `film_proxy` across 1:1 frames, preserved `DevelopCache`/`before` across compatible `install_pan` updates, wired cancellation atomics into import/batch/paste/shift/unstack/locate workers, indexed batch edits in O(N+E), freed GPU `look_tiles` and Grid Loupe textures via `needs_prune`, cleared `Slot.blend` on source swaps, pruned `look_amount` intervals, included `.Blending` in `look_params()`, removed redundant `match_score` calls in Command Palette, cached `copy_counts_cache`, and unified `timeline_bar` into a single pass.

## [0.1.0] - 2027-01-01

Initial public release of Soret (`soret-desktop`, `soret-server`, `soret-mcp`, `soret-cli`, and `web/soret.wasm`).

[Unreleased]: https://github.com/DuoSRX/soret/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/DuoSRX/soret/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/DuoSRX/soret/releases/tag/v0.1.0
