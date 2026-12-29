# Roadmap

Planned work for Soret across the catalog server, WebAssembly editor, native desktop app, and agent/automation interfaces. Engine-level image/RAW/GPU work is tracked alongside this in Heme's `ROADMAP.md`.

## Top Priorities

1. **Cross-Platform Desktop (Windows, Linux & macOS Packaging)**
   - **Windows & Linux builds:** verify and ship native Windows (`x86_64`) and Linux desktop + server builds alongside macOS (cross-platform path handling, `Ctrl` vs `Cmd` shortcuts, native window chrome/traffic-light guards, external-editor handoff, and cross-platform CI matrix).
   - **Desktop packaging:** macOS `Soret.app` bundle with icon (Launchpad/Spotlight/Dock launch) and clean Windows/Linux release bundles.
   - **Real-world library stress test:** test a 500–2,000+ RAW slice end-to-end (import throughput, memory bounds, scrolling, 1:1 panning, and darkroom responsiveness).

2. **LibRaw Fallback (Broader Camera RAW Support)**
   - **Opt-in LibRaw fallback:** add an optional LibRaw fallback at Soret's ingest, export, and 1:1 boundaries to immediately support Canon CR2/CR3, Fujifilm RAF (Bayer & X-Trans), Nikon NEF, Olympus/OM ORF, Panasonic RW2, Leica RWL, Pentax PEF, Hasselblad 3FR, Samsung SRW, and Apple ProRAW while keeping Sony ARW and Bayer DNG on pure-Blood `heme.raw`.
   - **Track native `heme.raw` expansion:** promote formats from the fallback to pure-Blood `heme.raw` as native decoders (LinearRaw/ProRAW/JXL DNG + lens opcodes, CR2/CR3, NEF, RAF/X-Trans, ORF, RW2, PEF, SRW) land.

3. **Agent Automation, MCP Server & Scriptable CLI**
   - **Phase 1 — `soret-mcp` (`pkg/mcp`):** pure-Blood MCP server (using Blood `0.0.26`'s `mcp` + `mcp.stdio`) running against `soret-server` (live SSE sync to open clients) or standalone headless catalogs, with closed-loop visual feedback (`render_preview`, `render_contact_grid`), culling, stacking, virtual copies, non-destructive `patch_recipe`, `auto_develop`, `edit_spots`, `edit_masks`, selective copy/paste, and full-res `export_photos`.
   - **Phase 2 — Live Desktop Control Socket:** opt-in loopback JSON-lines control channel (`soret-desktop --control`) with per-session bearer token discovery so agents can inspect/navigate live windows, step Undo/Redo, and capture `ui_screenshot` frames.
   - **Phase 3 — Unified Command Registry & `soret-cli`:** share one typed action registry across desktop shortcuts, buttons, CLI scripting, and MCP tools.
   - Full architecture and verification plan: [AGENT-AUTOMATION-PLAN.md](AGENT-AUTOMATION-PLAN.md).

4. **GPU-Accelerated Develop Pipeline + Per-Stage Caching**
   - **CPU per-stage caching + draft spatial drags:** wire `heme.develop` stage caching (`DevelopCache`) into Desktop, Web Wasm, and Server so dragging Exposure, WB, Contrast, Curves, HSL, Grading, Vignette, or Grain skips upstream Denoise, Spots, Masks, and Guided Filters (~5–10 ms slider updates on CPU even on heavily edited RAWs).
   - **GPU compute pipeline (Metal first, cross-platform Vulkan/DX12/WebGPU next):** wire Heme's opt-in GPU compute backend into `soret-desktop` (and WebGPU in the browser when available) with shared/device stage caching, automatic CPU fallback, and `≤ 1 LSB` CPU parity — targeting ~1–4 ms warm `1920×1280` slider moves, ~10–20 ms NR/Clarity drags, and 3–5× faster full-res exports.
   - **Fast 1:1 RAW pan drafts:** use Heme's bilinear lens-correction draft resampler during large across-sensor 1:1 pans outside the `±384 px` overscan cushion (~90 ms → ~15–20 ms), settling to full RCD + Catmull-Rom on release.

## Darkroom, AI & Retouching

5. **Local AI & Semantic Tools (Optional Downloadable Models)**
   - **AI Denoise:** Bayer RAW neural denoising (e.g. RawNIND weights, downloaded on demand).
   - **Semantic masking:** Subject, Sky, Background, Object, and Describe masks (classical heuristics + optional local segmentation model such as SAM), plus **Auto Mask** brush and **Refine Edges**.
   - **People & Faces view:** read/write XMP face names, editable face boxes in Loupe, `person:` search, and optional local face detection/recognition models.

6. **Pro Darkroom & Retouching Depth**
   - **Spots & removal:** PatchMatch content-aware Fill (non-generative), **Visualize Spots** high-contrast dust overlay, and **Red Eye / Pet Eye** removal.
   - **Tone & color:** Parametric Tone Curve (movable region splits), **Targeted Adjustment Tool** (drag directly on the photo for Curves and HSL), **Point Color**, and **Camera Calibration** panel.
   - **Geometry & optics:** **Auto Upright** (Auto, Level, Vertical, Full, Guided perspective) and **Auto Straighten**.
   - **Lens Blur:** synthetic depth-of-field bokeh panel with focus shape and mask/brush refinement.
   - **Presets & history:** **Preset Amount** slider (0–200%), expanded built-in preset library (beyond the initial 6 looks), and persistent **Named Versions / Edit History / Snapshots**.
   - **Photo Merge:** auto-aligned, deghosted **HDR Merge**, **Panorama** stitching (spherical/cylindrical/perspective + boundary warp + auto crop), and **HDR Panorama → DNG**.

## Client/Server Sync, Migration & Output

7. **XMP Sidecar Interop, Lightroom Migration & NAS Client/Server Deployment**
   - **XMP sidecar read/write & auto-write:** read and write standard `.xmp` sidecars including Lightroom `crs:` develop settings and XMP presets.
   - **Lightroom `.lrcat` / Cloud migration:** bulk-import existing libraries (ratings, flags, labels, albums/collections, keywords, stacks, virtual copies, and non-destructive recipes) with resume and deduplication.
   - **In-place folder workflows:** support Add in Place, Copy, Move, folder/rename templates, and watched folders alongside Soret's managed blob store.
   - **NAS Docker, Tailscale & secondary backup:** `Dockerfile` + `docker-compose.yml` for self-hosted NAS deployment (RAID HDD originals + SSD catalog/thumbs/HSP1 tiering, Tailscale networking, multi-device desktop/web sync) and automated encrypted/rclone secondary backup (e.g. Files.com / Google Drive).
   - **Mobile-compatible Web UI:** responsive phone/tablet layouts (collapsible drawer sidebars, bottom action/develop sheet, safe-area insets), touch-first gestures (pinch-to-zoom, pan, swipe between photos, touch sliders, tap-to-rate/flag culling, touch crop/brush/mask handles), and PWA installability for browsing, culling, and editing on iOS/Android over Tailscale.

8. **Culling, Export, HDR & Publishing**
   - **Culling & grid views:** **Survey view** (multi-photo side-by-side culling beyond 2-up Compare) and a **Justified Photo Grid** (aspect-ratio-preserving masonry alongside the square grid).
   - **HDR output & display:** gain-map JPEG, PQ/HLG AVIF, PQ PNG/JPEG XL, and float TIFF export, **Visualize HDR** overlay, and native EDR/HDR display output.
   - **Export extras:** text/image watermarks, output sharpening, target file-size limit, custom naming templates, and flat PSD export.
   - **Print & Slideshow:** Print layout editor (Single Image, Contact Sheet PDF, Picture Package, Custom Package, ICC soft-proofing) and full-screen Slideshow playback & export.
