# Roadmap

Planned work for Soret across the catalog server, WebAssembly editor, native desktop app, and agent/automation interfaces. Engine-level image/RAW/GPU work is tracked alongside this in Heme's `ROADMAP.md`.

## Top Priorities

1. **GPU-Accelerated Develop Pipeline + Per-Stage Caching**
   - **Per-stage profile (`G0`) + CPU per-stage caching (`DevelopCache`) + fast 1:1 RAW pan drafts (`G1`):** wire bounded `heme.develop` stage caching into Desktop, stateful Web Wasm sessions, and Server decoded-proxy leases, plus Bilinear lens-warp pan drafts in `heme.raw`.
   - **GPU compute pipeline (`G2`–`G3`, Metal first, Vulkan/DX12/WebGPU next):** narrow Heme-owned compute service (`heme.develop.gpu` + `heme.gpu.metal`) with CPU oracle parity (`≤ 1 LSB`), IOSurface `.Surface` zero-copy display in `soret-desktop`, and VRAM-budgeted tiled 61 MP exports.
   - Full reviewed architecture and verification plan: [GPU-PIPELINE-PLAN.md](GPU-PIPELINE-PLAN.md).

2. **Native `heme.raw` Expansion**
   - Promote camera RAW formats from the runtime LibRaw fallback to pure-Blood `heme.raw` as native decoders (LinearRaw/ProRAW/JXL DNG + lens opcodes, CR2/CR3, NEF, RAF/X-Trans, ORF, RW2, PEF, SRW) land.

## Completed Milestones

- **Runtime LibRaw Fallback (Broader Camera RAW Support):** zero-compile-time-dependency, MIT-safe runtime loader (`pkg/libraw`, `dlopen` / `LoadLibraryExW` with LibRaw 0.21–0.22 ABI guards) wired across ingest (`HSP1` smart previews + EXIF), full-resolution exports (with GPS/metadata stripping), Desktop 1:1 linear Display P3 editing, and `catalog_info` capabilities — supporting Canon CR2/CR3/CRW, Fujifilm RAF (Bayer & X-Trans), Nikon NEF/NRW, Olympus/OM ORF, Panasonic RW2, Leica RWL, Pentax PEF, Hasselblad 3FR/FFF, Samsung SRW, Sigma X3F, and non-Bayer/ProRAW DNG while keeping Sony ARW & Bayer DNG on pure-Blood `heme.raw` and `web/soret.wasm` at zero host imports (290/290 release tests verified 100% green across macOS, Linux, and Windows CI).
- **Agent Automation, MCP Server & Scriptable CLI (`soret-mcp`, `soret-cli`, `soret-desktop --control`):** compare-and-set recipe commits (`expected_recipe_rev`, epoch guards, idempotent `op_id`) + Desktop foreign-edit Undo snapshotting, shared `pkg/automation` library, pure-Blood `soret-mcp` (28 tools + MCP resources, closed-loop `render_preview`/`render_contact_grid`, culling, stacking, virtual copies, `patch_recipe`, `auto_develop`, `edit_spots`, `edit_masks`, selective copy/paste, confined import/export), scriptable `soret-cli`, and opt-in live Desktop control (`0600` Unix socket + lockfile on Unix, authenticated loopback TCP + pinned-handle owner verification on Windows, embedded loopback HTTP server, async settlement, live GPU screenshots), verified 100% green across macOS, Linux, and Windows CI (274/274 release tests + live E2E suites). Architecture record: [AGENT-AUTOMATION-PLAN.md](AGENT-AUTOMATION-PLAN.md).
- **Cross-Platform Desktop (Windows, Linux & macOS Packaging):** native macOS (`arm64`), Linux (`ubuntu-24.04` / Vulkan), and Windows (`x86_64` / D3D12 WARP + `/SUBSYSTEM:WINDOWS`) server & desktop builds verified green in CI (234/234 release tests + live headless GPU rendering on all 3 platforms), macOS `Soret.app` bundle (`make app`), Windows/Linux release packaging (`scripts/build.ps1`, `scripts/package-release.sh`), CI-gated release workflow, and 1,000-photo real-world stress test (`scripts/stress_test.py`).

## Darkroom, AI & Retouching

3. **Local AI & Semantic Tools (Optional Downloadable Models)**
   - **AI Denoise:** Bayer RAW neural denoising (e.g. RawNIND weights, downloaded on demand).
   - **Semantic masking:** Subject, Sky, Background, Object, and Describe masks (classical heuristics + optional local segmentation model such as SAM), plus **Auto Mask** brush and **Refine Edges**.
   - **People & Faces view:** read/write XMP face names, editable face boxes in Loupe, `person:` search, and optional local face detection/recognition models.

4. **Pro Darkroom & Retouching Depth**
   - **Spots & removal:** PatchMatch content-aware Fill (non-generative), **Visualize Spots** high-contrast dust overlay, and **Red Eye / Pet Eye** removal.
   - **Tone & color:** Parametric Tone Curve (movable region splits), **Targeted Adjustment Tool** (drag directly on the photo for Curves and HSL), **Point Color**, and **Camera Calibration** panel.
   - **Geometry & optics:** **Auto Upright** (Auto, Level, Vertical, Full, Guided perspective) and **Auto Straighten**.
   - **Lens Blur:** synthetic depth-of-field bokeh panel with focus shape and mask/brush refinement.
   - **Presets & history:** **Preset Amount** slider (0–200%), expanded built-in preset library (beyond the initial 6 looks), and persistent **Named Versions / Edit History / Snapshots**.
   - **Photo Merge:** auto-aligned, deghosted **HDR Merge**, **Panorama** stitching (spherical/cylindrical/perspective + boundary warp + auto crop), and **HDR Panorama → DNG**.

## Client/Server Sync, Migration & Output

5. **XMP Sidecar Interop, Lightroom Migration & NAS Client/Server Deployment**
   - **XMP sidecar read/write & auto-write:** read and write standard `.xmp` sidecars including Lightroom `crs:` develop settings and XMP presets.
   - **Lightroom `.lrcat` / Cloud migration:** bulk-import existing libraries (ratings, flags, labels, albums/collections, keywords, stacks, virtual copies, and non-destructive recipes) with resume and deduplication.
   - **In-place folder workflows:** support Add in Place, Copy, Move, folder/rename templates, and watched folders alongside Soret's managed blob store.
   - **NAS Docker, Tailscale & secondary backup:** `Dockerfile` + `docker-compose.yml` for self-hosted NAS deployment (RAID HDD originals + SSD catalog/thumbs/HSP1 tiering, Tailscale networking, multi-device desktop/web sync) and automated encrypted/rclone secondary backup (e.g. Files.com / Google Drive).
   - **Mobile-compatible Web UI:** responsive phone/tablet layouts (collapsible drawer sidebars, bottom action/develop sheet, safe-area insets), touch-first gestures (pinch-to-zoom, pan, swipe between photos, touch sliders, tap-to-rate/flag culling, touch crop/brush/mask handles), and PWA installability for browsing, culling, and editing on iOS/Android over Tailscale.

6. **Culling, Export, HDR & Publishing**
   - **Culling & grid views:** **Survey view** (multi-photo side-by-side culling beyond 2-up Compare) and a **Justified Photo Grid** (aspect-ratio-preserving masonry alongside the square grid).
   - **HDR output & display:** gain-map JPEG, PQ/HLG AVIF, PQ PNG/JPEG XL, and float TIFF export, **Visualize HDR** overlay, and native EDR/HDR display output.
   - **Export extras:** text/image watermarks, output sharpening, target file-size limit, custom naming templates, and flat PSD export.
   - **Print & Slideshow:** Print layout editor (Single Image, Contact Sheet PDF, Picture Package, Custom Package, ICC soft-proofing) and full-screen Slideshow playback & export.
