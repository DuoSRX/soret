# Soret server

From the workspace root, build and run a local catalog with Blood 0.0.30. The browser build also needs `wasm-ld` on PATH (on macOS, `brew install lld`) or `BLOOD_WASM_LD` set to its absolute path.

```sh
export PATH="$HOME/.blood/bin:$PATH"
BLOOD_CPU=native blood build soret.server.main --opt 3 --lto thin -o ./soret-server
blood build soret.wasm --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ./web/soret.wasm
./soret-server --data ./soret-data --web ./web --host 127.0.0.1 --port 8090
```

The generated `web/soret.wasm` is ignored by Git. Build it after checkout or after updating Heme. Loupe loads it lazily and keeps one 1200-pixel linear proxy in a worker. Each slider frame includes a 256-bin RGB and luma histogram. The two dots indicate any channel clipped at black or white. If Wasm is unavailable the editor uses the server and measures the displayed JPEG. The engine label shows `WASM · HDR`, `WASM · SDR` or `Server`.

Use `--import DIR` for a recursive import before serving. Use `--web DIR` to serve a separate, trusted static tree. Keep that tree separate from the catalog and protect it against concurrent directory replacement. The server takes an exclusive lock on the data directory.

## Request headers

The API has no authentication. Keep it on loopback or behind access controls. Folder imports read files on the server. A wildcard bind (`--host 0.0.0.0`) still checks Host. For LAN or Tailscale, use a protected proxy with an explicit list of permitted hosts and forward a matching Host to Soret.

Use repeatable `--allow-import ROOT` to confine the folder endpoint to existing canonical directories. Without this flag the existing unrestricted Web and Desktop folder import behavior remains available. `POST /api/import/folder` accepts `path`, `recursive` (default false) and `restore_deleted` (default true for compatibility). Automation explicitly defaults to false. With restrictions enabled, the MCP adapter requests a bounded scan and imports the returned relative names individually. Each request must satisfy the server roots and the additional client restrictions.

- Every request needs a `Host` matching the configured IPv4 address and port. For the default binding, use `127.0.0.1:8090`, `localhost:8090` or `[::1]:8090`. Port 80 may be omitted when configured. A wildcard bind does not authorize arbitrary Host values.
- For `POST`, `PUT`, `PATCH` and `DELETE`, an optional `Origin` must be `http://` or `https://` followed by the same Host value. The server rejects `Origin: null` and `Sec-Fetch-Site: cross-site`. Non-browser clients can omit both headers.
- Send `Content-Type: application/json` to `POST /api/ops`, `POST /api/import/folder`, `POST /api/photos/{id}/auto`, `POST /api/photos/{id}/develop`, `POST /api/photos/{id}/recipe`, `POST /api/photos/{id}/render` and `POST /api/photos/{id}/export`. A charset parameter is allowed.
- Send `X-Soret-Client: 1` to `POST /api/upload`. The body is the original binary file, without multipart framing. The content type is optional.

The request gate responds with HTTP 403 if these checks fail. The maximum body size is 256 MiB for uploads and 8 MiB for JSON. A request can take up to 30 minutes, with at most two minutes between incoming chunks once reading starts. The worker pool admits up to 64 requests in flight. On HTTP 503, honor `Retry-After: 1`.

## Conditional edits and diagnostic renders

`GET /health` includes `capabilities.cas_recipe`, `capabilities.render_endpoint` and the boolean `import_restricted`. Configured paths remain private. Read the epoch from `GET /api/sync?since=0&limit=1` and the recipe revision from the photo record.

`POST /api/photos/{id}/recipe` takes `epoch`, `expected_recipe_rev`, `recipe`, `op_id` and `client_id`. Generate a fresh random operation ID for each logical change. Reuse it only to retry the same serialized request. Success returns HTTP 200 with `applied` or `duplicate`. A stale revision returns HTTP 412 with `current_recipe_rev` and `updated_at_ms`. A different catalog epoch returns HTTP 409. Never replay a stale mask or spot index on a new revision automatically.

`POST /api/photos/{id}/render` accepts a full optional `recipe`, `max_edge` (default 1024, up to 2048), `quality` (default 85), `include_histogram`, `mask_overlay_index` and `clipping_overlay`. The result includes a base64 JPEG, dimensions, source kind, render time and 16 luma bins. The optional 256-bin luma histogram and any-channel clipping percentages use the developed sRGB pixels before overlays and JPEG compression.

## Open a grid

`GET /api/photos?q=raw%3Atrue+stars%3A%3E%3D3&sort=date_desc&offset=0&limit=100` returns summary items and counts over all matches. The page limit is capped at 1,000. Quote search values containing spaces, as in `album:"Big Sky"`. Escape a double quote inside a name with a backslash, as in `tag:"5\" print"`. Empty filters such as `tag:` are ignored while typing.

- The default grid hides deleted photos. Use `deleted:true` or `deleted:only` for the trash and `deleted:all` for both sets.
- Calendar prefixes and inclusive ranges accept years, months or days. Try `date:2024`, `date:2024-05..2024-06` or `date:>=2024-05-03 date:<2024-06-01`.
- Numeric filters accept comparisons and open ranges such as `iso:100..`, `focal:200..`, `stars:4..` or `aperture:..2.8`.
- `similar:` accepts a photo ID or 16-digit hexadecimal pHash. Matches are ordered by Hamming distance, with a default maximum of 16 bits. Append a distance from 0 to 64, as in `similar:<id>:20`. Prefer IDs in JavaScript because the JSON hashes are unsigned 64-bit integers.
- Valid sorts are `date_desc`, `date_asc`, `name_asc`, `rating_desc`, `iso_desc` and `ingested_desc`. The grid returns the top 20 values per named facet. `GET /api/facets` accepts the same optional `q` and returns all cameras, lenses, albums and tags with counts, plus flags, ratings and total.

Fetch metadata and state from `GET /api/photos/{id}`. Append `/thumb`, `/preview`, `/original` or `/sidecar?format=xmp`. JSON sidecars use `format=json`. Responses omit local source paths. XMP includes the flag, albums, tags, rating, label and recipe.

For the grid, request `/thumb?rev=<recipe_rev>` so each edit gets a fresh URL. A base thumbnail at revision zero is immutable. Edited photos use a developed JPEG with a 400-pixel maximum edge. Thumbnails, previews and originals support `If-None-Match`. Thumbnail and preview validators include the recipe revision, renderer version and any active AI Denoise preview derivative. The server renders the current recipe even if the requested revision is stale.

## Import and edit

```sh
curl -H 'X-Soret-Client: 1' --data-binary @DSC05610.ARW \
  'http://127.0.0.1:8090/api/upload?filename=DSC05610.ARW'
curl -H 'Content-Type: application/json' -d '{"path":"/photos","recursive":true}' \
  'http://127.0.0.1:8090/api/import/folder'
```

The server generates a content ID, blob keys and an initial `UpsertPhoto`. Reimport checks blob sizes, repairs missing or damaged copies and restores deleted records. Folder reports count new and restored photos in `added`, existing photos in `skipped`, non-images and oversized files in `ignored`, and errors in `failed`. Storage failures also increment `storage_errors` and return HTTP 500. The default file cap is 256 MiB. Sony ARW and supported Bayer DNG use Heme. Other cameras and DNG variants can use the [optional LibRaw runtime](../../README.md#optional-camera-raw-support). For Sony RAW files with missing, corrupt or tiny previews, the server renders from the sensor. If the sensor cannot be decoded, a valid embedded JPEG still allows import and viewing. Full-resolution Sony export requires decodable sensor data.

### AI inference and cancellation

`POST /api/photos/{id}/ai` accepts mask and denoise requests. Send a unique `X-Soret-Job-Id` header to allow targeted cancellation. The server admits one inference at a time and returns `503` with `Retry-After` while it is busy.

Send `{"job_id":"..."}` to `POST /api/ai/cancel` over a separate connection. A matching request returns `200` and signals the worker to stop at the next cancellation check, typically between tiles. A stale ID or idle server returns `404`. An empty ID or `{}` cancels whichever job is active, including requests without the header.

### Smart previews and development

Desktop previews and full-resolution exports on Desktop and Server apply AI Denoise when its cached derivative is available. The browser’s WebAssembly editor shows the standard smart preview. Export through the server to see the denoised result.

When sensor decoding succeeds, RAW ingest durably writes `smart/<aa>/<bb>/<id>.hsp1`. This 16-bit preview holds up to four stops above white in linear Display P3 at a maximum edge of 2048 pixels. The JPEG preview and thumbnail remain separate. Summaries expose `has_smart_preview`. Old catalogs still open without migration. Reimport an older ARW to add the missing preview while retaining its original filename, date and edits. A restored photo counts as added, and an upgrade of an existing live photo counts as skipped.

`GET /api/photos/{id}/smart-preview` returns the unedited source. HSP1 uses `application/octet-stream` with `X-Soret-Preview-Kind: hsp1`. When HSP1 is absent or damaged, this endpoint returns `image/jpeg` with `X-Soret-Preview-Kind: jpeg`. Saved and temporary renders also fall back to that JPEG.

The ETag includes the source kind and CRC32. Responses default to `Cache-Control: private, no-cache` and support conditional requests. Only HSP1 requests with a matching `?v=<crc>` are immutable for one year. Use the eight lowercase hexadecimal digits at the end of the ETag.

Send `{"recipe":{},"mode":"tone"}` or `{"recipe":{},"mode":"wb"}` to `POST /api/photos/{id}/auto`. The server meters the framed smart preview and returns the adjusted recipe in `{"recipe": ...}` without saving it. Supply the current recipe to retain other settings. The Web worker and Desktop use the same meter locally.

Send `{"recipe":{"version":1,"tone":{"exposure_ev":1.5}},"max_edge":1200}` to `POST /api/photos/{id}/develop` to render a temporary JPEG. Omitted fields take defaults, including version 1. Unknown recipe fields and unsupported versions are rejected. Start with the saved recipe to preserve other edits. The `heme-develop-v1` renderer prefers HSP1 for previews and edited thumbnails. It applies recipe v1 including curves, HSL, grading, denoise, sharpening, clarity, dehaze and geometry, then produces sRGB JPEG. The catalog retains LUT strength. A Cube asset is required for that control to affect pixels.

### Full-resolution export

`POST /api/photos/{id}/export` accepts JSON such as `{"format":"jpeg","quality":92,"max_edge":0}`. Use `jpeg`, `png`, `webp`, `avif`, `jxl` or 16-bit `tiff`. Quality ranges from 1 to 100 and PNG is lossless. A positive `max_edge` fits the turned crop without upscaling. Zero preserves full resolution. The optional `recipe` overrides the saved recipe for this response only. The response is an attachment with a UTF-8 filename.

The server admits one export at a time. Concurrent exports receive HTTP 503 with `Retry-After: 2`. The input limit is 160,000,000 pixels even when requesting a smaller output. WebP output dimensions may each be at most 16,383 pixels after cropping and resizing.

Export reads the original, renders Sony ARW and supported Bayer DNG using RCD demosaicing, and develops other supported RAW files through LibRaw. Only DNGs imported as JPEG previews can fall back to that embedded image. Sensor imports require a full decode, and exceeding the pixel limit always fails. EXIF is retained by default. Use `strip_gps` to remove location data or `strip_metadata` to remove all metadata. Orientation and dimensions are updated for the rendered pixels.

For large images Soret combines Heme-encoded cells into an AVIF grid or Heme-encoded groups into a single Modular JPEG XL frame. Both paths retain the full pixel dimensions. The pinned Heme decoder limits JPEG XL to 134,217,728 samples, so Soret cannot reimport an RGB JPEG XL above 44,739,242 pixels. To reimport a 3:2 Sony image as JPEG XL, use `max_edge` of 8190 or less.

### Save a recipe

Persist edits with `POST /api/ops`. Include the catalog `epoch` alongside `ops` to reject an outdated batch with HTTP 409 before applying any edits. Replace the example ID with the ID from the upload. Blood encodes single-argument enum variants with the positional key `"0"`.

```json
{
  "ops": [{
    "op_id": "laptop-17",
    "client_id": "laptop",
    "timestamp_ms": 1798427020999,
    "photo_id": "c23890c08bef1014770bf43697e999f6f601a5d15f3c90084f52b47f1d09d2fa",
    "kind": {"SetRating": {"0": 5}}
  }]
}
```

Use the same shape for `SetFlag` (`"None"`, `"Pick"`, `"Reject"`), `SetColorLabel`, `AddTag`, `RemoveTag`, `AddToAlbum`, `RemoveFromAlbum`, `SetDeleted` and `SetRecipe`. The unit variant is `"ResetRecipe"`. Each operation needs a globally unique ID. Reuse it on retries. Reserve `ingest-` and `restore-` for the server. Use Unix milliseconds for timestamps. The server rejects values over five minutes ahead of its clock.

The response keeps `seq` (the log head) and `applied` (all newly logged operations, including superseded ones). The `results` array has one entry per input in request order. Each includes `op_id`, `status`, `seq` and `error`.

| Status | Meaning | Sequence | Error |
| --- | --- | --- | --- |
| `applied` | Won its field when appended | Assigned | Null |
| `superseded` | Logged but lost to a previous winner | Assigned | Null |
| `duplicate` | ID already accepted | Null | Null |
| `rejected` | Failed validation or targeted an unknown photo | Null | Reason |

A mixed batch returns HTTP 200 and commits its valid edits. A nonempty batch with only rejected operations returns HTTP 400 with the same result envelope. Invalid JSON or an unknown recipe key fails decoding before submission and returns HTTP 400.

## Follow changes

Subscribe to `GET /api/events`. The `connected` and `sync` events carry a sequence number. Pull changes with `GET /api/sync?since=0&limit=500`. Save the returned `epoch` and include it on subsequent requests as `&epoch=<epoch>`. Advance the cursor to the last processed operation and repeat while `has_more` is true. The envelope's `seq` is the log head and can be ahead of the page. The server clamps the limit to 1 through 1,000.

If the epoch differs or the cursor exceeds the head, `reset_required` is true and the page is empty. Rebuild the local catalog from sequence zero with the returned epoch. Back up `sync.epoch`, `sync.ndjson` and the blob directories together. A failed append rollback blocks further writes until the server reopens and recovers the log.

Conflicts resolve by timestamp and then operation ID independently for each field, tag and album. A recipe revision advances only when a winning operation changes the stored recipe. Deletion keeps the original and history.

## Verify the browser and server

With both builds in place, run `node web/tests/smoke_test.mjs` and `node web/tests/firefox_test.mjs`. Set `SORET_RAWS_DIR` to the directory containing the Sony samples to exercise real ingest. With `DSC01459.ARW` present the Firefox test also verifies HDR slider frames, histogram changes, zero development requests during the drag and a 9504 × 6336 JPEG export.

After building, run `python3 pkg/server/tests/http_burst.py` from the workspace root. It starts a temporary loopback server, checks two 40-request bursts and reopens the catalog. Add `--slow-raw /path/to/file.ARW` to stream a RAW upload over 65 seconds.
