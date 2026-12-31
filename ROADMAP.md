# Roadmap

Planned work across the Soret desktop app, catalog server, browser editor, and automation tools. Lower-level image, RAW, and GPU kernel work is tracked alongside this in Heme's `ROADMAP.md`.

## In progress

1. **Physical film simulation** — Clean-room negative → print/scanner color pipeline (RA-4, cinema print, B&W multigrade silver gelatin, virtual lab scanners, E-6 slide), scene-linear physical halation and bloom, and format/gate-anchored silver-halide and dye-cloud grain (plus `.cube` LUT import).
2. **Persistent edit history & snapshots** — Durable per-photo edit timeline that survives app restarts, clickable history scrubbing, and named Snapshots with instant preview, apply, rename, and delete.

## Next up

1. **Live Multi-Photo Edit (Auto-Sync) & Survey Culling** — Apply slider and recipe adjustments live across all selected photos at once, plus multi-photo Survey view (`3–6` shots side-by-side) for fast burst culling.
2. **Interactive Histogram Dragging & On-Photo Targeted Adjustment (TAT)** — Drag histogram tonal zones directly to adjust Blacks/Shadows/Exposure/Highlights/Whites, and click-drag directly on the photo to adjust HSL and Tone Curve regions.
3. **Auto Upright, Guided Perspective & Auto Straighten** — One-click Auto Level, Auto Vertical, Auto Full, Auto Straighten, and two-line Guided Upright geometry corrections.
4. **True HDR Display & Export** — Native macOS EDR display, HDR Visualize overlay, and gain-map JPEG (ISO 21496-1), PQ/HLG AVIF, PQ PNG/JXL, and float TIFF export.

## Later

### GPU & RAW format coverage
- **GPU pipeline on more platforms** — Extend the [GPU pipeline](GPU-PIPELINE-PLAN.md) to Vulkan, DX12, and WebGPU while maintaining CPU parity within one 8-bit level.
- **Native `heme.raw` decoders** — Gradually promote camera formats off the runtime LibRaw fallback into pure-Blood `heme.raw` decoders: LinearRaw/ProRAW/JXL DNG and DNG lens opcodes, Canon CR2/CR3, Nikon NEF, Fujifilm RAF (Bayer and X-Trans), Olympus ORF, Panasonic RW2, Pentax PEF, and Samsung SRW.
- **Automatic Lens & Camera Profiles** — Lensfun distortion/vignette/CA lookup for non-Sony cameras and Camera Profile (`.dcp`/`.icc`) selection.

### Darkroom & retouching depth
- **Advanced removal & dust cleanup** — Freehand brush/lasso spot removal, PatchMatch content-aware fill, Visualize Spots dust overlay, and red/pet eye removal.
- **Precision color & tone** — Point Color / Color Editor with hue/sat/luma range feathering, parametric tone curve splits, and RGB Primary Camera Calibration.
- **Lens Blur** — Synthetic depth-of-field bokeh with depth/mask refinement.
- **Photo Merge** — Aligned, deghosted HDR bracket merge, Panorama stitching, and HDR Panorama to DNG.

### Local AI tools
- **In-app AI Assistant panel** — Built-in chat and prompt drawer in Soret Desktop that calls Soret's automation tools directly, proposes looks in Test Strip, and supports native Undo (via API key, local Ollama, or external CLI agent).
- **Describe-to-Mask & Auto-Mask Brush** — Text-prompted semantic selections and edge-aware Auto-Mask touch-up brush.
- **People & Faces** — XMP face region read/write, editable face boxes, `person:` search, and optional local face detection/recognition.

### Delivery, interop & self-hosting
- **Export presets & templates** — Saved export presets, custom filename templates, output sharpening (screen/print), target file-size cap, watermarks, and flat PSD export.
- **XMP auto-sidecars & Lightroom migration** — Automatic `.xmp` sidecar read/write (including `crs:` develop settings and presets) and resumable `.lrcat` / Cloud library migration with deduplication.
- **Self-hosted NAS & mobile web** — `Dockerfile` / `docker-compose.yml` deployment, HDD originals + SSD cache tiering, Tailscale access, encrypted secondary backup, and responsive mobile web UI with touch gestures and PWA support.
- **Print & Slideshow** — Contact sheet PDF, picture package, ICC soft-proofing, and Slideshow playback/export.

## Shipped

- **In-place folder browsing** — Link existing folders, browse subfolders, and rescan or relocate roots without copying originals. Cached previews keep Grid and Fit edits available offline.
- **Desktop darkroom & inspection (UI v3):** Dark and Light themes with Blood/Neutral accents, collapsible/reorderable adjustment cards with per-card bypass and hover reset, 100%–800% crisp pixel-peeping zoom, native macOS two-finger trackpad pinch & smart-magnify, draggable **Tethered Focus Box Optical Loupe (`L`)** with live **Before/After Split**, Compare view (`Shift+C`), Test Strip (`T`) look comparison, Presets drawer with live thumbnails, Justified Library grid with floating culling bar and date timeline, Command Bar (`⌘K`), clickable Export sentence, and native Settings (`⌘,`).
- **Metal GPU pipeline & caching:** Metal GPU development on macOS Desktop and exports, zero-copy IOSurface presentation ring, per-stage `DevelopCache` (Desktop, Server, Wasm), Bilinear RAW pan drafts, and memory-budgeted tiled 61 MP / 102 MP exports with CPU fallback (`SORET_GPU=0`).
- **Local AI tools & automatic installer:** Subject, Sky, Background, and click-to-select Object masks (zero-download Apple Vision on macOS 14.4+), editable raster mattes with log-luminance edge refinement and feathering, cached Bayer and RGB neural RAW denoise, and one-click in-app model & runtime downloads in Settings → AI Models.
- **Core darkroom & library:** Linear Display P3 F32 pipeline, `HSP1` HDR smart previews, 1:1–8:1 RAW rendering, Tone, RGB/Master Curves, 8-band HSL, 3-way Color Grading, B&W mix, Texture/Clarity/Dehaze/Grain/Defringe/Keystone, WB Eyedropper, Heal/Clone spots, 6 composable mask types with 15 local adjustments, Virtual Copies, Burst Stacks, Smart Albums, structured search, and JPEG/PNG/WebP/AVIF/JXL/16-bit TIFF/ZIP export.
- **RAW support:** Pure-Blood `heme.raw` for Sony ARW (with embedded lens/CA correction) and Bayer DNG, plus zero-compile-dependency MIT-safe runtime LibRaw fallback (`pkg/libraw`) for Canon, Fujifilm (Bayer & X-Trans), Nikon, Olympus, Panasonic, Leica, Pentax, Hasselblad, Samsung, Phase One, Sigma, and ProRAW/LinearRaw DNG.
- **Cross-platform & agent automation:** Native macOS arm64 (`Soret.app` with bundled `soret-mcp`), Linux x86_64 (Vulkan), Windows x86_64 (D3D12), self-hosted server, and 0-host-import WebAssembly browser editor. 31 MCP tools (`soret-mcp`), `soret-cli`, live Desktop control toggle + one-click config copy in Settings → Integrations, compare-and-set recipes, and native Undo snapshots ([AGENT-AUTOMATION-PLAN.md](AGENT-AUTOMATION-PLAN.md)).
