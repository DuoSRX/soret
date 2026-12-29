# GPU-Accelerated Develop Pipeline & Per-Stage Caching — Engineering Plan (Reviewed & Revised)

Joint architecture plan across **Heme** (`pkg/develop`, `pkg/raw`, future `pkg/develop_gpu` + `pkg/gpu_metal`) and **Soret** (`pkg/desktop`, `pkg/wasm`, `pkg/server`), revised after independent codebase audits by **Astra 6.3** and **Opus 5.6** against Heme, Soret, and Blood `0.0.26`:

1. **Phase G0 — Per-Stage Profiling Baseline**: Measure exact per-stage timings on real 61 MP Sony ARWs and DNGs (`1600px` preview, `2000×1600` 1:1, and 61 MP export) so caching and GPU decisions are data-driven rather than hypothesized.
2. **Phase G1 — Pure-Blood CPU Per-Stage Caching (`DevelopCache`) + Fast 1:1 Bilinear RAW Draft (`heme.raw`)**: Immediate, zero-FFI, byte-exact speedup across macOS, Windows, Linux, Server, and WebAssembly.
3. **Phase G2 — Heme Compute Service + Metal Backend (`heme.develop.gpu` + `heme.gpu.metal`)**: Narrow Heme-owned compute service (working around Blood `0.0.26`'s private `gpu.Gpu` handles), incremental global GPU pipeline with strict CPU oracle parity, IOSurface zero-copy display, and tiled high-res export.
4. **Phase G3 — Cross-Platform GPU Backends (Vulkan/DX12 + WebGPU)**: Plug Windows, Linux, and browser WebGPU behind the same Heme compute service once G2 is proven.

---

## 1. Verified Reference Pipeline & Blood `0.0.26` Constraints

### 1.1 Exact Execution Order & Algorithms in `heme/pkg/develop`
Verified line-by-line against `engine.blood`, `tone.blood`, `denoise.blood`, `sharpen.blood`, `curves.blood`, `color_ops.blood`, `geometry.blood`, `grain.blood`, `guided.blood`, `masks.blood`, `spots.blood`, `lut3d.blood`, and `buffer.blood`:

1. **Entry (`engine.blood:188-255`):** `recipe.validate()`, `check_tile`, `check_rgb`, `source_meta`, and neutral `passthrough` check (including F32 `finite_sample` sanitization and unchanged local-edits passthrough).
2. **S0 — Framing & Linearize (`linear.blood`, `geometry.blood:184-262`):**
   - `framing(source, recipe, max_edge)` computes sampling axes, destination dimensions, `scale`, filter radii, and padding.
   - **Important:** On cropped photos (even with `max_edge == 0`), `framing` padding depends on filter activation, sharpening radius, turns, flips, angle, and keystone/distortion!
3. **S1 — Denoise (`denoise.blood:184-233`):**
   - **Impulse suppression runs FIRST**, followed by 3-level à-trous luma wavelet (skipping duplicate scaled strides), and **two guided filters** (`f64` horizontal accumulators, tiny `eps`) for chroma NR.
4. **S2 — Local Edits (`masks.blood:522-594`, `spots.blood:46-324`):**
   - `local_edits()` builds its own padded working frame whose margins depend on **all** active spatial masks, range-mask support, distant spot sources, and denoise margins — and can **replan and rerender** when an empty mask enlarged the window (`masks.blood:586`).
   - Spots execute **sequentially** (overlapping sources require snapshots; Heal does ring sampling + robust fitting).
   - Range masks (`LumaRange`, `ColorRange`) use truncated, renormalized **Oklab box averages** (`masks.blood:178-231`), NOT guided filters, and depend on the preceding image pixels.
   - When `work.changed == false` in a padded window, `engine.blood:246` falls back to `denoised_input` on the **unpadded** frame.
5. **S3 — WB + Exposure + Dehaze (`engine.blood:256-268`, `tone.blood:191-214`):**
   - 3×3 Bradford WB + exposure matrix (`Adapt`).
   - If `dehaze != 0`: `dehaze_airlight` reduces the **full input** to a 256 px proxy, applies `Adapt`, and ranks dark-channel minima; `dehaze` computes a scaled veil (`haze_scale`, 1600 px working scale) via dark channel + guided filter, then applies veil removal.
6. **S4 — Local & Global Tone (`tone.blood:248-314`):**
   - `light_plane` + `guided(light, light, tone_radius, 0.035)` runs **after dehaze** and does **NOT** depend on `highlights`, `shadows`, `clarity`, `contrast`, `whites`, or `blacks`.
   - `ToneMap`: `local_gain` (with edge suppression from `light` + `base`) + `global_gain` (7,169-entry interpolated gain table with over-range fallback on images ≥ 32,768 px).
7. **S5 — Texture (`sharpen.blood:127-144`):**
   - Gaussian prefilter + **guided filter (`eps = 0.055`)**, then edge-gated detail gain.
8. **S6 — Curves → Defringe → Color → LUT (`engine.blood:269-276`, `curves.blood`, `color_ops.blood`, `lut3d.blood`):**
   - **Curves run FIRST** (1,024-entry tables built with `f64` slopes, sRGB transfer, signed linear extension).
   - **Defringe runs AFTER Curves** (`color_ops.blood:266-285`), reading spatial neighbors from the curved image.
   - Color: 8-band HSL, Vibrance, Saturation, B&W Mix, 3-way OKLCH Grading.
   - Cube LUT (`lut3d.blood:187-245`): **tetrahedral interpolation** (plus 1D LUT support), and depends on `lut_space`, `lut_strength`, and **`display_out = !space.is_linear() || format != .F32`** (`engine.blood:272`).
9. **S7 — Sharpen (`sharpen.blood`):** Separable Gaussian blur + unsharp mask with luminance edge masking.
10. **S8 — Geometry → Vignette → Grain (`geometry.blood:102-141`, `grain.blood:49-79`):**
    - Geometry uses **exact integer copy** (unwarped) or **bilinear interpolation** (angle/projection) — NOT Catmull-Rom (Catmull-Rom is only in `heme.raw`'s lens-correction pass).
    - Vignette and Grain use absolute post-crop coordinates and full output dimensions.
11. **S9 — Output Convert + Display Compression + Quantize + Histogram (`engine.blood:104-180`, `buffer.blood:158-167`):**
    - Includes **display highlight compression (`display_rgb`)** before transfer for non-linear spaces.
    - Quantizer is `truncate(clamp(v, 0, 1) * 255 + 0.5)` (`U8`) and analogously for `U16`.
    - Histogram is 4×256 bins + 2 per-pixel clip counters (`4,104` bytes in `u32`, `8,208` bytes in `u64`), counting each pixel at most once per clip direction.

### 1.2 Blood `0.0.26` GPU & UI Reality Check (Verified from Cached Package Sources)
- **Blocker in `pkg/gpu` (`handles.blood:259-302`, `service.blood:1-10`):** `service gpu.Gpu` handles (`Buffer`, `Texture`, `Shader`, pipelines, encoders) have **private** `issuer` and `raw` fields, and an in-package raw-handle bridge does not exist yet in Blood `0.0.26`. An external `pkg/gpu_metal` package **cannot** implement `service gpu.Gpu` directly today. Furthermore, `gpu` lacks threadgroup size on `create_compute_pipeline`, 3D textures, samplers, and `Rgba16Unorm`.
  - **Resolution:** Define a narrow, **Heme-owned compute service** (`heme.develop.gpu.ComputeBackend`) with both an in-process deterministic simulator (for unit/fault/leak tests) and the macOS Metal adapter (`pkg/gpu_metal`), while still reusing Blood's pure utilities (`gpu.LruIndex`, `gpu.RowLayout`, `gpu.CacheHeader`, `abi` storage-layout structs — noting WGSL storage vs uniform/HLSL constant-buffer packing rules in `abi/shader_decl.blood:4-15`).
- **`ui.Window.bind_external` (`metal_mac.m:517, 1909, 2034-2099, 6000-6079`, `render_queue.blood:148-251`):**
  - `Window.begin_gpu()` and `replace_slot()` are internal/private and do **not** provide texture-content retirement signals.
  - `bind_external` with `.MetalTexture` uses `__bridge` and retains the object (requiring exact device identity + `CAP_EXTERNAL_TEX` + `ui.MacUnsafeHost`), which protects object lifetime but does **not** prevent a worker from overwriting texels while an in-flight UI presentation is still sampling them.
  - Blood's UI samples uploaded textures as **sRGB** into an sRGB target (`metal_mac.m:6079`): binding encoded display bytes in plain `BGRA8Unorm`/`RGBA8Unorm` double-encodes sRGB!
  - **Resolution:** Use CPU readback for G2.1. For G2.3 zero-copy display, use an **IOSurface-backed BGRA8 ring** bound via `ui.ExternalSource.Surface` (write via `Unorm` Metal view; Blood's UI creates the sRGB view and bumps the IOSurface use count on bind / drops it on dealloc — `metal_mac.m:2058, 184` — so `IOSurfaceIsInUse` is a real retirement check!).

---

## 2. Phase G0 — Per-Stage Profiling Baseline

Before coding G1 or G2, run a lightweight profiling harness in Heme (`pkg/bench` or a test binary) across the 4 Sony A7R IV ARWs + Ricoh DNG at:
- `1600 px` preview (neutral, typical grade, heavy Denoise + Clarity + Dehaze + 2 Masks + Spots),
- `2000×1600` 1:1 tile (including RAW lens warp time vs develop time),
- `9504×6336` 61 MP full export.

Record exact median ms per stage (`S0..S9` + `lens.warp_strip`). All latency targets below are working hypotheses to be validated against this profile.

---

## 3. Phase G1 — Pure-Blood CPU Per-Stage Caching (`DevelopCache`) + Bilinear RAW Pan Draft

### 3.1 Lean Checkpoint Design (2–3 High-Value Checkpoints, Multi-Lane Safe)

At `2600×2000` (1:1 with overscan), a single `F32` RGB plane is **59.51 MiB** (`C3` with `light` + `base` is **99.18 MiB**). Holding 6 checkpoints would exceed 350 MiB and copy full rasters on every store/hit. Instead, cache **2–3 strategic checkpoints** inside an aggregate byte budget:

| Slot | Payload | Exact Key (Raw Float Bits + Equality Verification) | What Skips Upstream Work |
| --- | --- | --- | --- |
| **Airlight Proxy** | 256 px pre-adapt linear `RasterImage` (~0.5 MiB) | `source_key` + `source_meta` | Avoids area-reducing the full input on every Dehaze drag (`engine.blood:258`). |
| **C2 (Post-Local)** | Final post-S0/S1/S2 linear RGB `RasterImage` + `changed: bool` + `window: TileRect` | `source_key` + `source_meta` + exact sampling axes/origins/dest/scale + `denoise` + ordered `spots` + ordered `masks` + `tile_u0/v0/u1/v1` + `full_aspect` + post-`local_frame` grid/window + `empty[]` | **WB, Exposure, Dehaze, Tone, Clarity, Texture, Curves, Color, Sharpen, Vignette, Grain skip Linearize + Denoise + Spots + ALL Masks!** |
| **C3 (Post-Dehaze + Tone Guide)** | Post-S3 linear RGB + lazy `Option<(light_plane, guided_base, tone_radius)>` | `C2_key` + `wb` + `tone.exposure_ev` + `detail.dehaze` + `haze_scale` | **Highlights, Shadows, Clarity, Contrast, Whites, Blacks skip S0–S3 AND the Tone Guided Filter!** |
| **C4 (Post-Texture, optional under budget)** | Post-S5 linear RGB | `C3_key` + `tone.{contrast,highlights,shadows,whites,blacks}` + `detail.{clarity,texture}` + `texture_radius` | **Curves, Defringe, HSL, Vibrance, Sat, B&W, Grade, LUT, Sharpen, Vignette, Grain skip Tone + Texture!** |

*(Defer `C1`, `C5`, and active-mask prefix/alpha caching until profiling proves their value; active-mask caching MUST key on post-`local_frame` framing, grid, window, `empty[]`, and preceding pixels for range masks.)*

#### Strict Parity & Safety Rules for G1
1. **Entry checks always run first:** `recipe.validate()`, `check_tile`, `check_rgb`, `source_meta`, and neutral `passthrough` (including F32 sanitization and unchanged-local-edits fallback to unpadded `denoised_input`) run BEFORE any cache lookup.
2. **Exact key matching:** Hash raw `f32` bit patterns (do NOT normalize `-0.0f32` without proof of equivalence) as a lookup index, and verify **structural key equality** on hit (zero hash-collision false hits).
3. **Minimal per-stage sampling key:** Key `C0`/`C2` on the actual sampling axes/origins/dest/scale rather than the whole `Framing` struct when downstream-only fields change, OR prove equivalence first — and fuzz cropped photos toggling masks/filters between zero and nonzero!
4. **Aggregate budget & bypass:** Default `max_bytes = 192 MiB` (Desktop) / `64 MiB` (Wasm 1200 px, where 1 plane is ~11 MiB so C2+C3+C4 fit comfortably). Automatically bypass storing any entry whose size exceeds `max_bytes / 2` (so 61 MP full-res exports never pollute or thrash the cache).
5. **Immutable cached buffers:** Because stages mutate in place, copy on hit/store (fast memcpy ~1–2 ms at 1600 px) so cached planes are never mutated.

### 3.2 Fixing Soret's Cache Integration Points (Required for G1 to Work!)
1. **`soret-desktop` (`pkg/desktop/src/render.blood`):**
   - **Fix `Slot.load()` clearing bug:** Currently every Loupe render calls `Slot.load()` → `release_pixels()` (`render.blood:344-392`). Keep **separate lifetimes** for the preview `DevelopCache` vs. full-res 1:1 `DevelopCache` so preview drags stay warm.
   - **Separate lanes / neutral cache:** Cache neutral (`Before` / `Split`) developed pixels separately (`render.blood:436`) and give warped 1:1's two-pass develop (`render.blood:226`) its own lane so they never evict the active edited checkpoints.
   - Include `photo_id`, `mode`, `source_subrect`, `demosaic_method`, `lens_resample`, `optics`, `source_kind`, and `source_gen` in `CacheKey`.
2. **`soret.wasm` (`pkg/wasm/src/wasm.blood` + `web/wasm-worker.js`):**
   - Currently Wasm is stateless and re-decodes SPRX bytes on every call (`wasm.blood:114-161`).
   - Add a **versioned Wasm session handle** (`session_open(sprx_ptr, len) -> handle`, `session_develop(handle, recipe_json, opts) -> ...`, `session_close(handle)`) holding both the decoded linear proxy AND a `64 MiB` `DevelopCache` inside Wasm linear memory (with clean destroy/memory-growth handling).
3. **`soret-server` (`pkg/server/src/cache.blood` + `routes.blood`):**
   - Currently `/develop` bypasses `cache.blood` and doesn't retain decoded HSP1 (`cache.blood:87`).
   - Add a small bounded decoded-HSP1 + `DevelopCache` **lease pool** (e.g. 2–4 slots, 128 MiB cap) keyed by resolved content hash/CRC, checking out a slot without holding a global mutex across parallel rendering.

### 3.3 Fast 1:1 Pan Drafts in `heme.raw` (`pkg/raw/src/lens.blood`)
- Add `pub enum LensResample { CatmullRom, Bilinear }` (default `.CatmullRom`) to `heme.raw.RenderOptions` (or `LensCorrectionOptions`).
- Initially swap **only** the three interpolation calls in `warp_strip` (`lens.blood:250-300`), keeping the conservative cubic footprint, active-grid edge clamping, demosaic borders (10/1/0), per-channel CA coords, sensor-site shading, and green-coordinate highlight blending untouched.
- In `soret-desktop`: add `lens_resample` to `SourceTile` and to **both** reuse and overlap-copy checks (`render.blood:453`, `pan.blood:122`) so a Bilinear draft can NEVER leak into a settled RCD render or overlap copy. Profile before optimizing margins further.

---

## 4. Phase G2 — Heme Compute Service & Metal Backend

### 4.1 Milestone G2.0 — Compute Service Feasibility Gate (Before Full Graph)
Because Blood `0.0.26`'s `service gpu.Gpu` handles cannot be constructed by external packages:
1. Define a narrow **Heme-owned compute service** in `pkg/develop_gpu` (`heme.develop.gpu.ComputeBackend`) supporting:
   - Linear storage buffers (`create_buffer`, `write_buffer`, `read_buffer`, `destroy_buffer`),
   - Compute shaders & pipelines with explicit **threadgroup size** `(tg_x, tg_y, tg_z)`,
   - Command encoding (`begin`, `dispatch(pipeline, buffers[], push_bytes, grid_x, grid_y, grid_z)`, `submit`, `wait`),
   - Clean device-loss / OOM error returns and deterministic simulator layer (`ComputeSim` + leak assertions covering every handle type).
2. Build a minimal `pkg/gpu_metal` macOS-only FFI package (`metal_bridge.m`, build-time platform-isolated so non-macOS builds never link Metal) and prove **end-to-end**: buffer alloc → 1 MSL compute dispatch → readback → cleanup → device-loss fallback.
3. Keep `heme.cli`, `heme.core`, `heme.codecs`, `heme.raw`, `heme.develop` (CPU), and `heme.wasm` **100% pure Blood** with zero Metal/FFI symbols; export a clean post-local preparation entry point from `heme.develop` so `pkg/develop_gpu` depends on `pkg/develop` (never the reverse).

### 4.2 Milestone G2.1 — Global Develop Stages on Metal (with CPU Readback)
Start with a clean, independently shippable global GPU pipeline (only after G0/G1 profiling confirms the remaining hot spots!):
- **S0–S2 (`linearize`, `denoise`, `spots`, `masks`) stay on CPU `DevelopCache`** initially; upload the post-S2 linear `float4` buffer via `MTLResourceStorageModeShared` unified memory (cached on GPU by `C2` key).
- **Kernels matching the EXACT CPU reference algorithms (NO algorithmic shortcuts):**
  1. `k_adapt`: 3×3 Bradford WB + exposure.
  2. `k_dehaze` *(conditional)*: CPU 256 px airlight + GPU dark channel + guided veil + haze removal.
  3. `k_guided_filter`: Exact `guided.blood` downsampled moments (step 4/2/1) → **direct windowed sums** (NO float prefix sums, since MSL lacks `f64`!) → coefficients → bilinear reconstruct. Cached on GPU keyed by `C3`.
  4. `k_tone_map`: `local_gain` (with edge suppression) + `global_gain` matching `tone.blood:248-287` (7,169-entry gain table buffer + over-range fallback).
  5. `k_texture` *(conditional)*: Gaussian prefilter + `k_guided_filter(eps = 0.055)` + edge-gated detail gain.
  6. `k_curves` + `k_defringe` *(in exact reference order: **Curves FIRST**, using CPU-generated 1,024-entry `f64`-slope tables in storage buffer; **Defringe SECOND** reading curved neighbors when active!)*.
  7. `k_color_lut`: Fused 8-band HSL + Vibrance + Saturation + B&W Mix + 3-Way OKLCH Grading + **tetrahedral 3D/1D Cube LUT** via storage buffer (with `lut_space`/`display_out` parity).
  8. `k_sharpen` *(conditional)*: Separable Gaussian blur + unsharp mask + edge masking.
  9. `k_geometry_finish`: **Nearest/bilinear** geometry remap (`geometry.blood:102-125`) + Vignette + Procedural Grain + Output 3×3 matrix + **display highlight compression (`display_rgb`)** + transfer + **manual integer packing** (`truncate(clamp(v,0,1)*255 + 0.5)`) into packed output buffer.
  10. `k_histogram` *(optional)*: Threadgroup atomic 4×256-bin histogram + per-pixel shadow/highlight clip counters into a `4,104`-byte shared buffer.
- **Fallback rule:** Any unsupported feature or `ComputeError` falls back cleanly to CPU `DevelopCache`.
- **Precision settings:** Working buffers in `RGBA32Float` (`float4`); `fastMathEnabled = NO` on numerically sensitive kernels; `MSL` authored cleanly first (using `@repr(C)` + `abi.Metal` storage-layout structs), deferring WGSL transpilation until G3.

### 4.3 Milestone G2.2 — GPU Local Edits & Denoise *(Optional, Profile-Gated)*
Only if G2.1 profiling shows Denoise/Masks/Spots remain an interactive bottleneck:
- Wavelet Denoise (`Impulse` first → à-trous luma wavelets → chroma guided filters with direct windowed sums).
- Mask alpha evaluation (Linear, Radial, Brush segments, Oklab truncated box-average Range masks) + local blend + ruby overlay.
- Sequential Spots (with snapshot handling for overlapping sources and Heal ring fit; fallback to CPU when spot complexity exceeds budget).

### 4.4 Milestone G2.3 — Zero-Copy IOSurface Display in `soret-desktop`
- Wire `ui.MacUnsafeHost` + `CAP_EXTERNAL_TEX` on macOS only.
- Allocate a 3-slot **IOSurface-backed BGRA8** display ring.
- Worker writes display-encoded pixels through a `BGRA8Unorm` Metal view (matching exact color space of the UI layer — verify sRGB vs Display P3 color ramp against CPU `upload_image`!), waits for compute fence, and hands the `IOSurface` slot to the UI thread.
- UI thread binds via `win.bind_external(slot, .Surface, iosurface_ptr, false)`.
- **Safe retirement:** A ring slot is only reused once it is no longer the active bound slot **and** `IOSurfaceIsInUse(surface) == false` (guaranteed by Blood's `metal_mac.m:2058, 184` use-count tracking across in-flight Metal presentations and dropped frames). If all slots are in use, allocate a fresh immutable generation or fall back to CPU upload — never overwrite an in-use surface!

### 4.5 Milestone G2.4 — VRAM-Budgeted Tiled 61 MP GPU Export
- Keep **S0–S2** (Denoise + nonlocal Spots + Masks) on CPU (or fall back when nonlocal dependencies exceed budget).
- Run Dehaze's global 1600 px veil pass once if `dehaze != 0`.
- Tile **S3–S9** at **`1024×1024` to `1536×1536`** (NOT `2048×2048`, which with ~400 px halos uses ~131 MiB per `RGBA32Float` plane and breaks a 512 MiB cap across 4–5 live planes).
- Walk halos backward from inverse geometry through cumulative filter support, aligning tile origins to **4 px boundaries** (matching `filter_window` in `masks.blood:412`) so guided-filter grids stay phase-locked with zero tile seams!
- Pass full-frame output dimensions and absolute post-crop coordinates explicitly to Geometry, Vignette, and Grain.

---

## 5. Phase G3 — Cross-Platform GPU Backends (Windows, Linux, WebGPU)

- Port the validated G2 MSL kernels to **WGSL** (with build-time/checked-in MSL/SPIR-V/HLSL generation and CPU parity tests) once Windows/Linux GPU work is scheduled.
- Implement `heme.develop.gpu.ComputeBackend` over Vulkan/DX12 (or `wgpu-native`) for Windows & Linux, and WebGPU compute in `web/` (falling back to `soret.wasm` + G1 `DevelopCache`).

---

## 6. Verification & Parity Plan

| Gate | Requirement |
| --- | --- |
| **G0 Profile** | Reproducible per-stage timing table (CPU debug & release) on the 4 Sony A7R IV ARWs + Ricoh DNG at 1600 px, 1:1, and 61 MP. |
| **G1 Parity & Fuzz** | 100+ randomized edit sequences — specifically including **cropped photos toggling masks/filters/angle between zero and nonzero**, Split neutral renders, and 1:1 warped tiles — asserting **byte-identical (`0` diff)** output vs uncached `process` across U8/U16/F32 and sRGB/Display P3. |
| **G1 Memory & Draft** | Assert `cache.used_bytes() <= max_bytes` under thrashing; verify Bilinear RAW draft never leaks into settled RCD renders or overlap copies (`SourceTile` + `pan_sensor` tests). |
| **G2 Simulator** | Pure-Blood `pkg/develop_gpu` tests under `ComputeSim`: fault injection on every allocation/dispatch/submit + device loss, asserting 0 leaked buffers/pipelines/command buffers. |
| **G2 Pixel & Histogram Oracle** | Synthetic ramps, out-of-gamut LEDs (`DSC06767`), HDR sun (`DSC01459`), fur (`DSC07311`), owl (`DSC05610`), and DNGs: **U8 `max_diff <= 1 LSB`**, **U16 `max_diff <= 2 LSB`**, zero `NaN`/`Inf`. Test GPU histogram **exact match** against CPU histogram computed from the *same* GPU-produced pixels, and test image parity independently. |
| **G2.3 Zero-Copy & G2.4 Export** | Color-ramp comparison of `.Surface` vs CPU `upload_image`; 1,000 rapid slider/pan/resize/screenshot/close cycles with `MTL_DEBUG_LAYER=1` (0 validation errors, 0 VRAM growth); 61 MP tiled export seam check across tile borders (`max_diff <= 1 LSB` vs full-frame CPU). |
| **CLI & Wasm Isolation** | Release `heme` CLI has `0` `heme.develop` / `heme.raw` / `heme.gpu` symbols; `heme.wasm` has `0` host imports; non-macOS builds do not link Metal. |
