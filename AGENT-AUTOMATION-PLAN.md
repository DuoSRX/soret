# Soret Agent Automation — Engineering Plan (Reviewed & Revised)

Implementation plan for exposing Soret to AI agents and scripts across three phases, incorporating architecture reviews from **Astra 6.3** and **Opus 5.6** verified against Soret, Heme, and Blood `0.0.26`:

1. **Phase 1 — Safe Catalog Writes + `pkg/automation` + `pkg/mcp` (`soret-mcp`) + Thin `soret-cli`**: Compare-and-set recipe commits, Desktop foreign-edit Undo snapshots, pure-Blood MCP server over `soret-server` or headless catalogs, and a thin CLI harness.
2. **Phase 2 — In-Process Local Server + Live Desktop Control Socket (`pkg/desktop/src/control.blood`)**: Ephemeral loopback HTTP server for local-mode Desktop (so all Phase 1 tools reach locked local catalogs) plus a `0600` Unix-socket UI control channel with asynchronous settlement and live `Window.read_pixels` screenshots.
3. **Phase 3 — Full Scriptable CLI & Extended MCP Surface**: MCP resources, `ui_trigger` action dispatch, and expanded batch/workflow commands.

---

## 1. Grounding in Current Codebase & Blood `0.0.26`

- **Multi-client catalog server** (`pkg/server/src/routes.blood`): 26 routes covering search, facets, smart albums, ops, sync, SSE sequence notifications (`events.blood:5-24`), develop, auto, wb-pick, spot-source, mask-overlay, color-pick, map-coords, single/batch export, auto-stack, folder import, and upload.
- **Catalog log** (`pkg/catalog/src/sync.blood`): append-only NDJSON (`${data}/sync.ndjson` exclusive lock) with per-field LWW timestamps (`MAX_SKEW_MS = 300000`), global `seen` op-ID set (never expires; does not compare payloads), and `epoch` validation inside `/api/ops` JSON body (`routes.blood:441-454`) and `/api/sync` query params.
- **Existing `Catalog` backend abstraction** (`pkg/desktop/src/backend.blood:24`): Desktop already implements `Local` and `Remote` layers over `soret.catalog` / HTTP. Extract and reuse this in `pkg/automation` instead of maintaining a second HTTP client.
- **Blood `0.0.26` verified APIs:**
  - First-party `mcp` (`[pure]`) and `mcp.stdio` (`[Stdio]`) packages already support base64 `ImageContent`, tool annotations (`readOnlyHint`, `idempotentHint`, `destructiveHint`), structured results, resource templates, and clean EOF/broken-pipe handling (`pkg.sig:8653-8746`). Use them natively (verify outbound image size against the 4 MiB framing limit and stdout purity in protocol tests).
  - Package layout: dependency packages must not wire root services; keep shared logic in non-entry library `pkg/automation`, with thin leaf entry binaries `pkg/mcp` (`./soret-mcp`, holding `.Stdio`) and `pkg/cli` (`./soret-cli`), all registered in `workspace.blood`.
  - Unix domain sockets with permissions and peer UID checks exist in stdlib: `unix_listen_with_mode` and `unix_peer` (`std.sig:3764`), plus `AtomicFile.create(path, mode)`.

---

## 2. Core Safety & Correctness Invariants

### 2.1 Compare-and-Set Recipe Writes (Prerequisite for All Write Tools)
Whole-recipe LWW (`sync.blood:211`) silently loses updates if an agent reads `recipe_rev = 5`, a user commits `rev = 6`, and the agent writes with a newer timestamp (returning `applied` while overwriting the user's edit). Furthermore, Desktop currently does not push an Undo snapshot when foreign edits arrive (`library.blood:142`), so `Cmd+Z` after an agent edit would drop both edits.

**Required changes before shipping write tools:**
1. **New conditional server route & library op:** `POST /api/photos/{id}/recipe` accepting `{ epoch, expected_recipe_rev, recipe, op_id, client_id }` (plus a matching `Library.apply_recipe_if_rev(...)` method for headless mode):
   - Executed under the **same catalog DB lock** as commit.
   - Deduplicates already-seen `op_id` *before* evaluating `expected_recipe_rev` (so transport retries of an already-applied request return `duplicate` instead of a spurious `412`).
   - Checks `epoch` (returns `409 Conflict` on mismatch) and `current.recipe_rev == expected_recipe_rev` (returns **`412 Precondition Failed`** with `{ current_recipe_rev, updated_at_ms }` — NOT `409`, because Desktop treats `409` as retryable at `backend.blood:179`).
   - Stamps the winning `SyncOp` **on the server** strictly above the current winning recipe timestamp (eliminating client-clock skew races against `MAX_SKEW_MS`).
   - Uses a dedicated route (with explicit capability flag in `catalog_info` / `/health`) so older servers cannot silently ignore the precondition.
   - **Never automatically rebase** index-based `edit_spots` or `edit_masks` operations on `412` — return a structured conflict so the agent re-reads and decides.
2. **Desktop foreign-edit Undo snapshot:** When `soret-desktop` receives an updated remote recipe for the active photo (`library.blood:142`), push the previous local recipe onto `past` so `Cmd+Z` cleanly undoes the agent's edit without losing the user's prior state. (Later, adopt the same `expected_recipe_rev` check for Desktop recipe pushes.)

### 2.2 Non-Atomic `/api/ops` Batches & Safe `op_id` Lifecycle
- **`/api/ops` is NOT atomic** (`sync.blood:491-541`, `routes.blood:448-495`): invalid ops are isolated while valid ops commit (HTTP 200 for partial success; HTTP 400 only when all ops reject; `Applied.applied` includes logged ops that lost LWW; rejected ops are NOT added to `seen`).
  - All batch tools (`batch_cull`, `copy_paste_recipe`, `manage_stacks`) MUST report **per-photo, per-field outcomes** (`applied` | `superseded` | `duplicate` | `rejected` + error) instead of claiming atomicity.
  - Split large batches (especially `copy_paste_recipe`, where 200 mask-heavy recipes can exceed the server's 8 MiB body limit) by encoded byte size at **2 MiB** (matching `worker.blood:397`) as well as photo count.
- **Never derive `op_id` from content:** Because `seen` never expires and doesn't compare payloads (`sync.blood:503`), content-derived IDs turn `patch → user undo → same patch` into a permanent `duplicate` no-op.
  - Generate a fresh random ID per logical request (`mcp-<client>-<rand>`), freeze the serialized payload + IDs before transmission, and reuse them **only** for transport retries of that exact logical request.
  - Never automatically retry against a replacement `epoch`.

### 2.3 Explicit `RecipeMask` & Complete Control Coverage
- `soret.catalog.RecipeMask` defaults **all** fields to `true` (`recipe.blood:374`) — decoding `{"wb":true}` directly into `RecipeMask` would overwrite Crop, Spots, Masks, and every other module!
  - Define a dedicated tool-side `PatchMask` struct where **every field defaults to `false`**:
    - Omitted `modules` on `copy_paste_recipe` → `RecipeMask.without_crop()` (explicitly `crop: false, spots: false, masks: false`).
    - Supplied `modules` → start all `false`, enable only explicitly requested modules; reject empty selection (`-32602`).
    - `reset_recipe` → require explicit `all: true` or non-empty `modules` list.
  - Include **`optics`** (`recipe.blood:242`) alongside `wb`, `tone`, `curves`, `color`, `denoise`, `detail`, `crop`, `spots`, `masks` in `list_controls`, `patch_recipe`, and `reset_recipe`.
  - Define the canonical `ControlSpec` table in `pkg/automation/src/controls.blood` **in Phase 1** covering both global controls (`pkg/desktop/src/controls.blood:56`) and local mask sliders (`pkg/desktop/src/local_sliders.blood:19`), verified by parity tests.

### 2.4 Security, Privacy & Non-Blocking Execution
- **Folder import disabled by default:** `routes.blood:496` currently passes arbitrary paths through with `restore_deleted: true` (`ingest/lib.blood:7`) and untrusted filenames/captions can trigger prompt injection.
  - Gate `import_folder` off by default in both server and headless modes. Require explicit `--allow-import ROOT` (one or more canonicalized roots enforced on the machine performing the import), safe directory confinement (no symlink escape on parent or child paths), bounded scanning, and `restore_deleted: false` by default (explicit opt-in to restore).
- **Safe exports:**
  - Require explicit `--allow-export ROOT` (or configured export root) in `soret-mcp` / `soret-cli`; reject paths outside allowed roots and reuse the server's filename sanitizer (`export.blood:33`).
  - Fix the `CreateNew` → close → `write_atomic` replacement race (`worker.blood:87`): write directly through the exclusively created file descriptor (or link/no-replace publish) so another writer cannot swap the reserved path.
  - In server mode, export serially via single-photo `POST /api/photos/{id}/export` (avoiding batch ZIP's 512 MiB cap, honoring `503 Retry-After: 2`, enforcing consistent deleted-photo policy, and reporting per-photo results).
- **Path privacy:** Strip `meta.source_path` in `local_backend` (matching `routes.blood:311`) so headless `get_photo` never leaks host absolute paths.
- **Trash separation:** Split `trash_photos` and `restore_photos` out of `batch_cull` with `destructiveHint: true` on `trash_photos` so MCP clients can auto-approve non-destructive culling while prompting before trashing.
- **Non-blocking stdio worker:** `mcp.stdio.Runner.next` is a pull loop; run long-running tools (`export_photos`, `import_folder`, multi-photo renders) on a background worker with per-photo progress notifications and cancellation checks so the stdio loop stays responsive.
- **Stdout purity:** `mcp.stdio` owns `stdout` exclusively; all diagnostics go to `stderr`.

---

## 3. Phase 1 — `pkg/automation` + `pkg/mcp` + Thin `soret-cli`

### 3.1 Package Layout

```
pkg/automation/          (pure/service library — no entry:)
  src/
    lib.blood            Shared Catalog/AutomationBackend service (extracted from desktop/backend.blood)
    controls.blood       Canonical ControlSpec table (global + optics + local mask sliders + bounds/steps/defaults)
    patch.blood          Strict JSON recipe patcher (encode → deep-merge → decode with deny_unknown_fields → validate)
    preview.blood        Preview rendering + pre-JPEG linear/sRGB histogram & clipping diagnostics + mask overlay composite
    contact.blood        Tiled contact-sheet JPEG composer (up to 16 tiles, JSON index map; optional labels)
    http_backend.blood   Remote soret-server adapter (Host/JSON headers, body epoch, 409/412/503 handling)
    local_backend.blood  Headless in-process adapter (${data}/sync.ndjson exclusive lock, source_path stripped)
    automation_tests.blood

pkg/mcp/                 (leaf entry: -> ./soret-mcp, caps: [.Stdio, ...])
  src/
    main.blood           CLI flags (--server | --data | --allow-import ROOT | --allow-export ROOT), stdio runner + worker
    tools.blood          MCP tool definitions, annotations, schemas, dispatch
    mcp_tests.blood      JSON-RPC protocol, stdout purity, outbound size, loopback + headless integration tests

pkg/cli/                 (leaf entry: -> ./soret-cli, thin Phase 1 test & scripting harness)
  src/
    main.blood           Subcommands: info, query, get, render, contact, develop, auto, copy, export (--json)
```

### 3.2 Additive Server Changes (`pkg/server`)
1. **`POST /api/photos/{id}/recipe`**: Conditional compare-and-set recipe commit (`expected_recipe_rev`, `epoch`, server-stamped timestamp, `412` on rev mismatch, `409` on epoch mismatch).
2. **`POST /api/photos/{id}/render`** (clean new route instead of overloading `/develop` headers, since `/develop` skips histogram and returns raw stored JPEG on defaults):
   - Accepts `{ recipe?, max_edge? (default 1024, cap 2048), quality? (default 85), include_histogram? (default false), mask_overlay_index?, clipping_overlay? (default false) }`.
   - Computes histogram and clipping stats on the **pre-JPEG, pre-overlay** developed raster, encodes JPEG at requested quality, and returns structured JSON (`width`, `height`, `source_kind`, `render_ms`, `clipped_shadows_pct`, `clipped_highlights_pct`, `luma_bins_16`, `histogram_256?`, `image_base64`).
   - *(Note: `local_backend` shares the exact same `pkg/automation/src/preview.blood` implementation.)*
3. **Optional `--allow-import ROOT` on `soret-server`** (and `restore_deleted: bool = false` option on `/api/import/folder`), plus document that `--host 0.0.0.0` requires an explicit allowed-host list if remote MCP over LAN/Tailscale is used (`routes.blood:41`).

### 3.3 Phase 1 MCP Tool Inventory

#### A. Library & Introspection (`readOnlyHint: true, idempotentHint: true`)
1. **`catalog_info`** — `{}` → `{ epoch, seq, total, facets, smart_albums, mode, capabilities: { cas_recipe, import_enabled, export_enabled, desktop_control } }`.
2. **`query_photos`** — `{ query?, sort?, offset?, limit? (default 50, cap 200), collapse_stacks? }` → `{ total, offset, items }`.
3. **`get_photo`** — `{ photo_id }` → full `PhotoRecord` (`source_path` always redacted).
4. **`list_controls`** — `{ section?: "all"|"wb"|"tone"|"curves"|"color"|"optics"|"denoise"|"detail"|"crop"|"spots"|"masks" }` → canonical `ControlSpec[]`.

#### B. Visual Feedback & Pixel Sampling (`readOnlyHint: true, idempotentHint: true`)
5. **`render_preview`** — `{ photo_id, recipe_patch?, recipe?, max_edge? (default 1024, cap 2048), quality? (default 85), include_histogram?, mask_overlay_index?, clipping_overlay? }` → MCP `ImageContent` (`image/jpeg`) + JSON diagnostics (pre-JPEG/pre-overlay clipping & 16-bin luma summary, optional 256-bin histogram).
6. **`render_contact_grid`** — `{ photo_ids (1..16), cols? (default 4), tile_px? (default 320) }` → single composite JPEG + ordered JSON table `[{ index, photo_id, filename, stars, flag, label, iso, focal_mm }]` (fetches records where `PhotoSummary` lacks `focal_mm`; simple corner borders/dots in Phase 1, optional bitmap text deferred).
7. **`sample_photo`** — `{ photo_id, kind: "wb"|"color_range"|"spot_source"|"map_coords", x, y, radius?, mask_index?, to_source?, recipe_patch? }`. Documents coordinate spaces explicitly: `wb`/`color_range`/`map_coords(to_source:true)` use view-relative UVs; `spot_source` uses oriented uncropped source UVs and runs on the same smart preview proxy in both modes.

#### C. Culling & Organization (`readOnlyHint: false`)
8. **`batch_cull`** — `{ photo_ids (1..200), rating?, flag?, color_label?, add_tags?, remove_tags?, add_albums?, remove_albums?, title?, caption?, captured_at? }` → per-photo, per-field status report (NO `deleted` field here).
9. **`trash_photos`** (`destructiveHint: true`) / **`restore_photos`** (`destructiveHint: false`) — `{ photo_ids (1..200) }` → per-photo status report.
10. **`manage_stacks`** — `{ action: "auto_stack"|"stack"|"unstack"|"set_cover", photo_ids?, cover_id?, stack_id?, unstack_all?: bool, threshold_secs? }`.
    - `auto_stack` maps cleanly to catalog-wide unassigned masters (`threshold_secs`, `client_id`).
    - `unstack` supports either selected members or full stack resolution via paginated `stack:<id> deleted:all`.
    - `set_cover` verifies membership and stamps above the max stack timestamp.
11. **`create_virtual_copy`** — `{ source_photo_id, copy_label? }` → pre-generates a 64-hex lowercase `photo_id` and `op_id` before sending so transport retries reconcile cleanly to the same copy; returns `{ photo_id, source_photo_id, copy_label }`.
12. **`manage_smart_albums`** — `{ action: "save"|"delete", name, query? }` (uses `CATALOG_OP_ID`, trims name, validates query syntax).
13. **`import_folder`** *(disabled unless `--allow-import ROOT` is configured)* — `{ path, recursive? (default false), restore_deleted? (default false) }` → full `IngestReport` preserving partial counts on storage errors.

#### D. Non-Destructive Develop & Local Edits (`readOnlyHint: false`, CAS-protected)
14. **`patch_recipe`** — `{ photo_id, expected_recipe_rev?, patch: { wb?, tone?, curves?, color?, optics?, denoise?, detail?, crop? }, dry_run? (default false) }`
    - Reads current record, encodes current recipe to JSON, deep-merges explicit patch fields (rejecting unknown keys, invalid nulls, non-finite floats; replacing curve arrays as units), decodes via `Recipe`'s `@std.Json(deny_unknown_fields)` and validates via `recipe.validate()`.
    - Commits via CAS `POST /api/photos/{id}/recipe` (returns structured `CONFLICT` with `current_recipe_rev` on `412`).
15. **`reset_recipe`** — `{ photo_id, expected_recipe_rev?, all?: bool, modules?: PatchMask }`.
16. **`auto_develop`** — `{ photo_id, mode: "tone"|"wb"|"both", apply? (default false), expected_recipe_rev? }`
    - For `"both"`, runs `wb` then `tone` sequentially (remember `auto_tone` also adjusts vibrance and resets saturation — `auto.blood:167-180`), returning the full diff and committing once via CAS only when `apply: true`.
17. **`edit_spots`** — `{ photo_id, expected_recipe_rev?, ops: [{ action: "add"|"update"|"remove"|"clear", index?, x?, y?, src_x?, src_y?, auto_source?, radius?, feather?, opacity?, mode?: "Heal"|"Clone" }] }`
    - Validates all sequential ops on a private clone (enforcing max 128 spots, radius `[0.001, 0.25]`, oriented source UVs) and commits once via CAS. Never auto-rebases on `412`.
18. **`edit_masks`** — `{ photo_id, expected_recipe_rev?, ops: [...] }`
    - Validates all sequential ops on a private clone (max 16 masks, 64 components/mask, 512 points/brush, 4,096 total brush points, 80-byte mask names; full variant replacement when changing `MaskShape`) and commits once via CAS. Never auto-rebases on `412`.
19. **`copy_paste_recipe`** — `{ source_photo_id, target_photo_ids (1..200), modules?: PatchMask }`
    - Fetches each target fresh, applies `PatchMask` (defaulting to `without_crop()` when omitted; all-false base when provided), commits per-target via CAS or 2 MiB-chunked ops with per-photo status reporting.

#### E. Export (`readOnlyHint: false, idempotentHint: false`)
20. **`export_photos`** *(disabled unless `--allow-export ROOT` is configured)* — `{ photo_ids (1..200), out_dir, format: "jpeg"|"png"|"webp"|"avif"|"jxl"|"tiff", quality? (default 92), max_edge? (default 0), strip_gps? (default false), strip_metadata? (default false) }` → per-photo `{ photo_id, path, bytes, status, error? }`, descriptor-safe exclusive creation (`name (2).ext` numbering).

---

## 4. Phase 2 — Local-Mode In-Process Server & Live Desktop Control (`pkg/desktop/src/control.blood`)

### 4.1 Making Local-Mode Desktop Reachable to All Phase 1 Tools
Because local-mode `soret-desktop` holds the exclusive `${data}/sync.ndjson` lock (`main.blood:242`), exposing only `ui_*` on the control socket would lock out every Phase 1 tool (`query_photos`, `render_preview`, `export_photos`, etc.).
- **Fix:** When `soret-desktop` runs in local mode with `--control <socket-path|auto>`, it also starts the existing `soret-server` HTTP router in-process on `127.0.0.1:0` (ephemeral loopback port sharing the same `soret.catalog.Library` + `BlobStore`) and advertises `http_url` in the control handshake/discovery file.
- Every Phase 1 read/preview/export tool routes to `http_url` (or `--server` when Desktop is already in server mode), while recipe edits intended to participate in Desktop Undo and all `ui_*` commands route over the control socket.

### 4.2 Transport & Security
- **Flag syntax:** `--control auto` or `--control /path/to/sock` (matches `main.blood:34`, where every CLI flag takes a value; no optional-value `--control [PORT]` parsing bug).
- **Unix domain socket (`0600`) on macOS/Linux (preferred over TCP):**
  - Created via `unix_listen_with_mode(path, 0o600)` inside a `0700` private cache directory (keeping path well under macOS's 103-byte `sun_path` limit, e.g. `/tmp/soret-<uid>/ctrl-<pid>.sock` or `$HOME/.cache/soret/c-<pid>.sock`).
  - Verify `unix_peer` UID == current process UID on every accepted connection — zero token transmission to an unverified port squatter!
  - Write discovery metadata atomically with `AtomicFile.create(path, 0o600)` containing `{ version, pid, socket_path, mode, http_url }` and clean up via `defer` on exit.
  - *(Future Windows port: named pipe with current-user DACL or loopback TCP with challenge-response and 2 s auth timeout.)*
- **Separate payload limits:** Keep control request frames capped at 1 MiB, and allow image responses (`ui_screenshot`) up to 8 MiB (or write to a `0600` temp file / stream) since base64-encoded 1440 px PNGs exceed 1 MiB.

### 4.3 Asynchronous Settlement & Event-Loop Integration (`pkg/desktop/src/main.blood`)
- **Never block inside `drive()`:** Waiting synchronously inside `drive()` deadlocks because `drive()` is the only place that drains `results` (`main.blood:127`) and returns to `Runner.next()` to present frames.
- **Parked request state machine:**
  - `control_listener` sends `ControlCall` onto bounded `ctrl_in` and wakes the UI loop via `Window.watch_fd` (or caps idle wait at `16 ms` whenever `--control` is enabled, avoiding the 60 s `DEFAULT_IDLE_WAIT_MS` cold-start stall at `main.blood:146`).
  - `drive()` drains `ctrl_in.try_recv()` and dispatches UI actions via `Runner.send` / `State.edit(.SetRecipe(...))`.
  - If Desktop is mid-drag (`s.dragging` / `s.pan_drag`), navigating (`s.navigating`), or record isn't loaded yet, return structured `BUSY` immediately rather than silently no-oping or merging into the user's gesture (`state.blood:389`).
  - Requests specifying `wait_settled: true` (or `ui_screenshot`) are parked as `{ req_id, expected_photo, target_gen, stage: Queued|Saved|Rendered|Presented, deadline, reply }` and resolved on subsequent ticks via non-blocking `try_send` ONLY after the matching frame has been presented.
  - On quit (`stop.cancel()`), fail and drop all parked calls **before** `Task.join_ok` (`main.blood:150`) so shutdown never hangs.

### 4.4 Live `ui_screenshot` via `Window.read_pixels`
- Verified from Blood `0.0.26`'s `mac/metal_mac.m:7607-7622`: `Window.read_pixels` on the **live** window replays the last valid presented frame into an offscreen Metal target (a second headless window would NOT have the live window's texture handles!).
- Contract:
  1. Wait until target state is rendered **and** presented by `Runner.next()`.
  2. Call `lw.sh.read_pixels(mut bgra)` on the UI thread (returns `0` on failure/invalidation → retry once after next present or return structured error; note up to ~2 s GPU-idle wait budget).
  3. Hand the raw BGRA buffer to a background worker thread for BGRA→RGB conversion + optional resize + PNG/JPEG encoding so encoding never stalls the UI thread.

### 4.5 Phase 2 Desktop-Only Tools & Unknown-Outcome Rule
- `ui_inspect` (`readOnlyHint: true`) — view mode, flags, active `photo_id`, `marked_ids`, active panel/tool, query/sort/collapse, panes, zoom rect, per-photo `undo_depth`/`redo_depth`, `busy`, `notice`.
- `ui_navigate` — switch mode/photo/compare/panel/tool/query/panes/overlays; returns `{ changed, state }`.
- `ui_apply_recipe` — merges/applies a validated recipe onto the active photo via `State.edit(.SetRecipe(...))` so it registers as a single Undo step in Desktop.
- `ui_undo` / `ui_redo` (`idempotentHint: false`) — step active photo Undo/Redo stack; returns `{ changed, undo_depth, redo_depth }`.
- `ui_screenshot` (`readOnlyHint: true`) — live-window `read_pixels` capture + off-thread encode.
- **Unknown-outcome guarantee:** If the Unix socket drops *after* writing any mutating control RPC and *before* reading the reply, `soret-mcp` returns `OUTCOME_UNKNOWN` (instructing the caller to run `ui_inspect`) and never auto-retries.

---

## 5. Phase 3 — Extended CLI, MCP Resources & Action Registry

- Expose read-only MCP resources (`soret://catalog`, `soret://controls`, `soret://photo/{id}`, `soret://photo/{id}/recipe`) once Phase 1 tool workflows are proven.
- Add `ui_trigger` named action registry and expand `soret-cli` with batch/cull/stack/mask scripting commands.
- Add `Makefile` targets: `make mcp`, `make cli`, `make test-mcp`.

---

## 6. Verification Plan

| Gate | Tests |
| --- | --- |
| **CAS & Concurrency** | Concurrent `POST /api/photos/{id}/recipe` race: stale `expected_recipe_rev` returns `412` without overwriting newer edit; same `op_id` retry returns `duplicate` (not `412`); Desktop Undo after foreign agent edit restores user's prior edit cleanly; content-identical re-apply after Undo succeeds (fresh random `op_id`). |
| **Masks, Patches & Batches** | Partial `PatchMask` (`{"wb":true}`) leaves crop/spots/masks untouched; empty mask rejected; unknown nested keys/nulls/NaNs rejected; `optics` patched & reset; mixed valid/invalid batch reports exact per-photo statuses; 200-photo copy/paste splits at 2 MiB cleanly. |
| **Security & Hygiene** | `import_folder` disabled by default; `--allow-import` rejects out-of-root & symlink escapes and defaults `restore_deleted: false`; `export_photos` rejects out-of-root, sanitizes filenames, and writes exclusively via open FD; headless `get_photo` strips `source_path`; `mcp.stdio` stdout has zero non-JSON bytes. |
| **Protocol & Integration** | Loopback `soret-server` + real Sony ARW/DNG: `query_photos` → `render_contact_grid` → `create_virtual_copy` → `auto_develop(both)` → `patch_recipe` → `edit_spots(auto_source)` → `edit_masks` → `render_preview(include_histogram)` → `export_photos`; verify ordered op recovery via paginated `/api/sync` after SSE wake. |
| **Phase 2 Desktop Control** | `0600` Unix socket + peer UID check; local-mode Desktop serves Phase 1 HTTP routes while holding catalog lock; async `wait_settled` does not deadlock or hang quit; mid-drag RPC returns `BUSY`; mid-flight disconnect returns `OUTCOME_UNKNOWN` without retry; live `ui_screenshot` returns valid non-blank image. |
| **Build & Lint** | `blood check`, `blood lint` (0 findings), `BLOOD_TEST_TIMEOUT_MS=120000 make test`, `make build`, `make mcp`, `make cli`. |
