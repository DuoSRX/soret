# Roadmap

Planned work across the Soret desktop app, catalog server, browser editor, and automation tools. Lower-level image, RAW, and GPU kernel work is tracked alongside this in Heme's `ROADMAP.md`.

## Next up

### 1. GPU develop pipeline and per-stage caching
- Profile each develop stage (`G0`), add bounded per-stage CPU caching (`DevelopCache`) across Desktop, WebAssembly sessions, and Server proxy renders, and add fast bilinear lens-warp pan drafts for 1:1 RAWs (`G1`).
- Move the develop pipeline onto GPU compute (`G2`–`G3`, Metal first, then Vulkan/DX12/WebGPU) with `≤ 1 LSB` parity against the CPU reference, zero-copy IOSurface presentation on macOS Desktop, and VRAM-budgeted tiled 61 MP exports.
- Plan: [GPU-PIPELINE-PLAN.md](GPU-PIPELINE-PLAN.md).

### 2. Native `heme.raw` decoders
- Gradually promote camera formats off the runtime LibRaw fallback into pure-Blood `heme.raw` decoders: LinearRaw/ProRAW/JXL DNG and DNG lens opcodes, Canon CR2/CR3, Nikon NEF, Fujifilm RAF (Bayer and X-Trans), Olympus ORF, Panasonic RW2, Pentax PEF, and Samsung SRW.

## Later

### Local AI tools (optional downloadable models)
- Bayer RAW neural denoise (e.g. RawNIND weights, downloaded on demand).
- Semantic masks (Subject, Sky, Background, Object, Describe), Auto Mask brush, and edge refinement.
- People and Faces view: XMP face region read/write, editable face boxes in Loupe, `person:` search, and optional local face detection/recognition.

### Darkroom and retouching depth
- Spots and removal: PatchMatch content-aware fill, Visualize Spots dust overlay, and red/pet eye removal.
- Tone and color: parametric tone curve splits, on-image Targeted Adjustment Tool for Curves and HSL, Point Color, and Camera Calibration.
- Optics and geometry: Auto Upright (Auto, Level, Vertical, Full, Guided) and Auto Straighten.
- Lens Blur with synthetic depth-of-field bokeh and mask/brush refinement.
- Preset Amount slider (0–200%), larger built-in preset set, and persistent Edit History / Snapshots.
- Photo Merge: aligned, deghosted HDR Merge, Panorama stitching, and HDR Panorama to DNG.

### Interop, migration, and self-hosting
- XMP sidecar read/write and auto-write (including Lightroom `crs:` develop settings and XMP presets).
- Lightroom `.lrcat` / Cloud library migration with resume and deduplication.
- In-place folder workflows (Add in Place, Copy, Move, rename templates, watched folders) alongside Soret's managed blob store.
- Self-hosted NAS deployment (`Dockerfile`, `docker-compose.yml`, HDD originals + SSD cache/catalog tiering, Tailscale access) and encrypted secondary backup.
- Mobile-friendly web UI: responsive phone/tablet layouts, touch gestures (pinch-to-zoom, swipe, touch sliders and mask handles), and PWA installability.

### Culling, HDR output, and publishing
- Survey view (multi-photo side-by-side culling) and Justified masonry grid.
- HDR output and display: gain-map JPEG, PQ/HLG AVIF, PQ PNG/JXL, float TIFF, Visualize HDR overlay, and native EDR/HDR display.
- Export extras: watermarks, output sharpening, target file-size cap, custom naming templates, and flat PSD export.
- Print layouts (contact sheet PDF, picture package, ICC soft-proofing) and Slideshow playback/export.

## Shipped

- Cross-platform desktop, server, and browser editor: native macOS arm64 (`Soret.app`), Linux x86_64 (Vulkan), and Windows x86_64 (D3D12) builds, release packaging, CI-gated release workflow, and 1,000-photo stress test.
- Full everyday darkroom and local edits: linear Display P3 pipeline, `HSP1` HDR smart previews, 1:1 RAW rendering, Tone, Curves, HSL, 3-way Color Grading, B&W mix, Texture/Clarity/Dehaze/Grain/Defringe/Keystone, WB Eyedropper, Heal/Clone spots, 5 composable mask types with 15 local adjustments, Virtual Copies, Burst Stacks, Compare view, Smart Albums, and 16-bit TIFF / batch ZIP export.
- Agent automation (`soret-mcp`, `soret-cli`, `soret-desktop --control`): compare-and-set recipes, native Undo snapshots, 28 MCP tools + resources, live desktop remote control and screenshots, and confined import/export. Architecture: [AGENT-AUTOMATION-PLAN.md](AGENT-AUTOMATION-PLAN.md).
- Runtime LibRaw fallback (`pkg/libraw`): zero-compile-dependency MIT-safe runtime loader for LibRaw 0.21–0.22 covering Canon, Fujifilm, Nikon, Olympus, Panasonic, Leica, Pentax, Hasselblad, Samsung, Phase One, Sigma, and non-Bayer/ProRAW DNG across ingest, 1:1, and export while keeping Sony ARW and Bayer DNG on pure-Blood `heme.raw`.
