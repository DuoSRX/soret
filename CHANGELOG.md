# Changelog

All notable changes to Soret will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- Upgraded workspace toolchain and dependencies to Blood `0.0.30`.
- Pinned verified GitHub Release tarballs with SHA-256 checksums for Blood installation on Linux and macOS CI/release runners, replacing unverified `curl | sh`.

### Security
- Enforced `lstat` and no-follow descriptor opens across `LocalBlobStore` and LUT loading to prevent symlink escapes.
- Blocked client sync operations from using the reserved `folder-` server operation ID prefix.
- Capped `POST /api/ops` and `POST /api/sync` batches to 2,000 operations to prevent memory amplification and database mutex starvation.

### Fixed
- **Catalog:** Preserved master `log.linked` entries when relocating folders with virtual copies and rejected no-op `RelocateFolder` operations.
- **Catalog:** Rejected redundant and trailing slashes in `valid_absolute`, sanitized `relocated_path` suffixes against path escape, and keyed `folder_tree` aggregation by canonical path key.
- **Catalog:** Validated blob byte lengths in `Database.ingest_checked`, avoided overwriting intact managed originals, and ensured rollback cleanup on early returns.
- **Catalog:** Framed multi-operation `sync.ndjson` commits on a single line for crash-atomic replay.
- **AI & Ingest:** Fixed top-row flood-fill jump to `(0, 0)` in `clicked_object`, enabled Bayer denoise cache reuse for linked and default managed RAWs, and clamped `map_coords` output in `pick_color_range`.
- **Server:** Registered tracked requests (`FOLDER`, `BATCH_EXPORT`, `AI`) on the HTTP reactor thread so pre-worker client disconnects cancel cleanly, and wired per-request cancellation into unrestricted folder imports.
- **Web:** Handled HTTP `409 catalog_changed` in `Outbox.send` by resetting to the new epoch, and probed `/api/sync` on SSE reconnect even when `seq` matches the cursor.
- **Desktop:** Reported `settings_open` in `ui_inspect` and returned `BUSY` for mutating control calls while Settings is open.
- **Desktop:** Cleared pinned photo ID and active modal/tool state on remote catalog epoch changes.
- **Desktop:** Switched deadlines, debounces, and retry backoffs to the monotonic clock while keeping wall-clock timestamps for sync operations.
- **Desktop:** Preserved valid saved window dimensions so preferences still persist when the window is smaller than `1180×720`.
- **Desktop:** Allowed selective paste with only the `Film` module checked, and accepted parentheses in absolute Windows external editor paths (such as `Program Files (x86)`).
- **Desktop:** Moved the native OS file picker onto a background worker so opening dialogs no longer blocks the UI event loop or control IPC.

### Performance
- **Desktop:** Skipped redundant `/api/facets` requests in `Remote.page` unless facets are needed (`.Browse` and final `.Locate` page).
- **Desktop:** Maintained an O(1) `State.marked_set` alongside `State.marked` to eliminate per-frame linear scans across large selections.

## [0.1.0] - 2027-01-01

Initial public release of Soret (`soret-desktop`, `soret-server`, `soret-mcp`, `soret-cli`, and `web/soret.wasm`).
