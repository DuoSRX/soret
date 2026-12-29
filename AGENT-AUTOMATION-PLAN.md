# Soret Agent Automation Plan

Design plan for exposing Soret to AI agents and scripts through a typed command layer, a Model Context Protocol (MCP) server (`soret-mcp`), and optional live desktop UI control.

## Why Soret Has a Head Start

Unlike single-process local catalog apps (which must proxy everything through a desktop control socket because only one process can hold the catalog lock), Soret already has:

1. **A live multi-client server (`soret-server`)** with typed HTTP endpoints (`/api/photos`, `/api/facets`, `/api/ops`, `/api/photos/{id}/develop`, `/api/photos/{id}/auto`, `/api/photos/{id}/export`, `/api/photos/{id}/thumb`, `/api/photos/{id}/preview`, `/api/import/folder`, `/api/upload`) and real-time **SSE sync** (`/api/events` + `/api/sync`).
2. **Field-level conflict resolution** in `pkg/catalog` (`OpKind` log with LWW timestamps, op-ID deduplication, and catalog epoch checks). Any edit an agent submits to `soret-server` appears live in every open `soret-desktop` and browser window automatically.
3. **16-bit HDR Smart Previews (`HSP1`)** and fast `heme.develop` rendering, so an agent can develop and inspect previews visually in milliseconds without touching originals.
4. **First-party `mcp` and `mcp.stdio` packages in Blood `0.0.26`**, keeping the implementation 100% pure Blood with zero external SDKs.
5. **Existing deterministic headless renderer** in `pkg/desktop/src/headless.blood`, which already renders full desktop scenes (Grid, Loupe, 1:1, Compare, Split, Spots, Masks) to PNG.

---

## Core Design Principles

- **Closed-loop visual feedback:** Agents must be able to *see* the photos they cull and edit. Preview tools return actual JPEG/PNG image blocks (base64 MCP image content) plus structured metadata (histogram, clipping stats, EXIF, dimensions, current recipe), without mutating selection or writing temporary files.
- **Non-destructive & undoable by default:** Every edit flows through the same `OpKind` log (and desktop Undo stack when driving a live window). Originals are never touched.
- **Safe retry semantics:** Mutating calls carry explicit operation IDs (`op_id`) so `soret-server` deduplicates retries automatically. If a live desktop control socket drops *after* sending a mutating command and before receiving a reply, the MCP server reports *"outcome unknown"* instead of resending blindly (preventing double Undo or duplicate Export).
- **Explicit MCP tool hints & schemas:** Every tool sets accurate `readOnlyHint`, `idempotentHint`, and `destructiveHint` annotations (e.g., `render_preview` and `query_photos` are read-only; `export_photos` and `set_deleted` are non-idempotent/destructive).
- **Introspectable controls:** Expose slider ranges, defaults, and current values dynamically (`list_controls` / `soret://controls`) so agents never guess parameter bounds or enum variants.
- **Stdout hygiene:** In `stdio` MCP mode, `stdout` carries strictly JSON-RPC frames; all logs go to `stderr`.

---

## Phased Rollout

### Phase 1 — `soret-mcp` over `soret-server` & Headless Catalog (Highest ROI)

Create a new workspace package `pkg/mcp` building `./soret-mcp` (using Blood's `mcp` + `mcp.stdio` packages).

#### Operating Modes
| Mode | Invocation | How It Works |
| --- | --- | --- |
| **Server mode (recommended)** | `soret-mcp --server http://127.0.0.1:8090` | Talks to a running `soret-server`. Edits propagate live via SSE to any connected `soret-desktop` or browser tab. Supports multiple concurrent agent clients with no catalog lock contention. |
| **Headless standalone mode** | `soret-mcp --data ~/Pictures/Soret` (or `--import DIR`) | Opens a local catalog directly in-process via `pkg/catalog` + `pkg/ingest` (respecting the exclusive catalog lock and returning a clear diagnostic if already locked). Ideal for batch scripts, CI, or servers without a UI. |

#### Phase 1 MCP Tools

**Library & Inspection (Read-Only)**
- `catalog_info` — Catalog epoch, total photo count, cameras, lenses, albums, tags, flags, and rating breakdown (from `/api/facets`).
- `query_photos` — Runs Soret's full catalog search grammar (`raw:true`, `stars:>=4`, `flag:pick`, `iso:>=3200`, `lens:600mm`, `date:2026-05`, `similar:<id>[:dist]`, `deleted:only`, sorting, pagination). Returns compact photo summaries.
- `get_photo` — Full EXIF metadata, dimensions, smart-preview availability, tags, albums, stack membership, virtual copy info, and current `heme.develop.Recipe` JSON.
- `list_controls` — Machine-readable catalog of every supported develop control, spot field, and mask adjustment with min/max/default values.

**Visual Feedback (Read-Only)**
- `render_preview` — Renders a photo (by `photo_id`, optional temporary `recipe` override without saving, `max_edge` default `1024`, optional `include_histogram: true`, optional `mask_overlay_index`) and returns an MCP **image block** + structured JSON (`width`, `height`, `clipped_shadows`, `clipped_highlights`, `render_ms`).
- `render_contact_grid` — Renders a compact tiled contact sheet image of up to N photo IDs (labeled with short index/ID/stars/flag) in a single image block so an agent can visually cull a burst of 9–16 shots in one turn instead of making 16 separate calls.

**Culling & Organization (Write — via `/api/ops`)**
- `batch_cull` — Apply ratings (`0–5`), flags (`None`/`Pick`/`Reject`), color labels, tags (`add`/`remove`), albums (`add`/`remove`), title/caption, or soft-delete/restore across one or many `photo_id`s in a single atomic op batch.
- `manage_stacks` — `auto_stack` (by camera + timestamp threshold), `stack_selected`, `unstack`, or `set_cover`.
- `create_virtual_copy` — Create an independent recipe fork sharing the same original (useful for letting an agent propose 2–3 alternate grades without overwriting your edit!).
- `import_folder` — Trigger recursive folder ingest (with dry-run/summary counts).

**Non-Destructive Develop & Local Edits (Write)**
- `patch_recipe` — Deep-merge partial updates onto a photo's existing `heme.develop.Recipe` (validating via `edits.validate()` before committing) so an agent can tweak `tone.exposure_ev` or `color.vibrance` without wiping curves, spots, or masks.
- `reset_recipe` — Reset a photo's recipe (full reset or specific modules).
- `auto_develop` — Run Heme's `auto_tone` and/or `auto_wb` meter (optionally preview-only or committed).
- `edit_spots` — Add (with optional `auto_source: true` calling `heme.develop.suggest_spot_source`), update, or remove Heal/Clone spots in normalized source coordinates.
- `edit_masks` — Add, update, toggle, rename, or remove Local Masks and components (Linear, Radial, Brush, Luma Range, Color Range with Add/Subtract/Intersect) and their 15 local adjustment sliders.
- `copy_paste_recipe` — Selective module copy/paste from one source photo to a list of target photo IDs (matching Soret's selective paste semantics where Crop, Spots, and Masks default unchecked).

**Export (Write / Destructive Hint)**
- `export_photos` — Full-resolution export (`jpeg`, `png`, `webp`, `avif`, `jxl`, `tiff`) with quality, `max_edge`, metadata privacy policy (`keep`, `strip_gps`, `strip_all`), and destination directory (safe conflict numbering by default; no silent overwrite unless explicitly requested).

#### Phase 1 MCP Resources
Read-only JSON snapshots via `resources/list` and `resources/read`:
- `soret://catalog` — Epoch, counts, facets, smart albums.
- `soret://controls` — Full develop/spot/mask parameter schema and bounds.
- `soret://photo/{id}` — Metadata, tags, albums, and active recipe for a photo.
- `soret://photo/{id}/recipe` — Raw `heme.develop.Recipe` JSON.

---

### Phase 2 — Live Desktop Control Socket & Auto-Discovery (`soret-desktop`)

Add an opt-in loopback JSON-lines control channel to `soret-desktop` so an agent can also drive standalone desktop sessions and inspect/interact with the live window.

#### Transport & Security
- **Opt-in only:** Enabled via `--control [PORT]` flag (default `127.0.0.1:0` when enabled in a future Settings toggle, never bound to `0.0.0.0`).
- **Per-session bearer token:** On startup with control enabled, `soret-desktop` writes a `0600`-permission discovery file (`~/.cache/soret-desktop/agent-control.json` containing `{ pid, port, token, catalog_mode, server_url }`) and removes it on clean exit.
- **Auto-discovery in `soret-mcp`:** Running plain `soret-mcp` checks for a live `agent-control.json` (verifying PID + token handshake) and connects to the open window automatically; otherwise falls back to `--server` or `--data` according to `--when-closed error|headless`.

#### Desktop Control Protocol & Unified Command Dispatch
- Introduce a lightweight `pkg/desktop/src/control.blood` module that receives newline-delimited JSON-RPC commands on a background listener thread and dispatches typed requests onto the main UI loop via `ui.Cmds` / existing `Msg` variants (followed by `w.invalidate()`).
- **Session & UI tools added when connected to a live desktop window:**
  - `ui_inspect` — Current view (`Grid`/`Loupe`/`1:1`/`Compare`), active `photo_id`, multi-selection IDs, active tool (`Crop`/`Spots`/`Masks`), collapsed panes, zoom/pan rect, search query, and Undo/Redo stack depth.
  - `ui_navigate` — Switch view (`grid`, `loupe`, `loupe1to1`, `compare`, `split`), select photo(s), set search query/filter, open tool (`spots`, `masks`, `crop`), or toggle ruby/clipping/before overlays.
  - `ui_undo` / `ui_redo` — Step the desktop Undo/Redo stack (all agent edits made through desktop mode register as normal Undo entries, grouping batch slider updates into a single Undo step).
  - `ui_screenshot` — Capture the live window's rendered frame via Soret's existing `headless.blood` / framebuffer capture path and return an MCP image block (useful both for agent workflows and automated visual QA / README screenshot generation!).
  - `ui_trigger` — Invoke named UI actions / shortcuts by stable action ID (never raw screen coordinates unless explicitly needed for pointer drag tests).

---

### Phase 3 — Scriptable CLI & Multi-App Command Registry

- Add a `soret-cli` entry point (or subcommands on `soret-mcp` / `soret`) for non-MCP shell scripting:
  ```sh
  soret-cli --server http://127.0.0.1:8090 query "stars:>=4 raw:true" --json
  soret-cli --data ~/Pictures/Soret develop <id> --set tone.exposure_ev=0.5 --set tone.highlights=-40
  soret-cli --data ~/Pictures/Soret render <id> -o preview.jpg --max-edge 1600
  soret-cli --data ~/Pictures/Soret export --query "flag:pick" --format jpeg --quality 92 --out ~/Exports
  ```
- Unify desktop keyboard shortcuts, header buttons, CLI commands, and MCP tools around a shared action table (`id`, `description`, `read_only`, `params_schema`, `handler`) so new darkroom features become agent-accessible automatically as they are built.

---

## Example End-to-End Agent Workflows

1. **Burst culling + virtual-copy grading:**
   - Agent calls `query_photos` (`date:2026-12-29`) → `render_contact_grid` on groups of 9–12 shots → identifies the sharpest/best-composed frames → `batch_cull` (flags Picks + 4 stars, Rejects blurry duplicates).
   - For top picks, calls `create_virtual_copy` → `auto_develop` → tweaks tone/color/sky linear mask via `patch_recipe` + `edit_masks` → calls `render_preview` to visually verify highlight roll-off and skin tones → iterates once → user sees the finished virtual copies live in `soret-desktop` and can compare or `Cmd+Z`.
2. **Dust/sensor-spot cleanup:**
   - Agent inspects a bright-sky photo with `render_preview`, locates sensor dust coordinates, adds Heal spots via `edit_spots` (`auto_source: true`), and verifies the cleaned result with another `render_preview`.
3. **Automated UI regression & screenshot generation:**
   - CI or a developer agent connects to `soret-desktop --control`, navigates through Grid / Loupe / 1:1 / Spots / Masks, captures `ui_screenshot` frames, and checks layout/contrast regressions automatically.

---

## Verification Plan

- **Protocol & framing tests:** JSON-RPC 2.0 stdio framing, `initialize` / `tools/list` / `tools/call` / `resources/read`, unknown argument rejection (`-32602`), stdout purity (zero stray logs on stdout), and graceful error reporting without crashing the server loop.
- **Server-mode integration test:** Spin up a loopback `soret-server` with synthetic + real RAW fixtures, drive `soret-mcp --server` through query → `render_preview` (verifying valid image bytes & non-empty histogram) → `patch_recipe` → `edit_masks` → `batch_cull` → `export_photos`, and verify SSE clients receive every update in order.
- **Safety & concurrency tests:** Catalog lock conflict error message in headless mode, `op_id` deduplication on retries, "outcome unknown" handling on mid-flight disconnect in desktop control mode, and Undo/Redo round-trip verification for agent edits.
- **Build & lint gate:** `blood check`, `blood lint` (0 findings), `blood test pkg/mcp`, and `make` target building `./soret-mcp`.
