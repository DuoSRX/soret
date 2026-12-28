# Soret server

From the workspace root, build and run a local catalog with Blood 0.0.23.

```sh
export PATH="$HOME/.blood/bin:$PATH"
BLOOD_CPU=native blood build soret.server.main --opt 3 --lto thin -o ./soret-server
./soret-server --data ./soret-data --host 127.0.0.1 --port 8090
```

Use `--import DIR` for a recursive import before serving. Use `--web DIR` to serve a separate, trusted static tree. Keep that tree separate from the catalog and protect it against concurrent directory replacement. The server takes an exclusive lock on the data directory.

## Request headers

The API has no authentication. Keep it on loopback or behind access controls. Folder imports read files on the server.

- Every request needs a `Host` matching the configured IPv4 address and port. For the default binding, use `127.0.0.1:8090`, `localhost:8090` or `[::1]:8090`. Port 80 may be omitted when configured. A wildcard bind does not authorize arbitrary Host values.
- For `POST`, `PUT`, `PATCH` and `DELETE`, an optional `Origin` must be `http://` or `https://` followed by the same Host value. The server rejects `Origin: null` and `Sec-Fetch-Site: cross-site`. Non-browser clients can omit both headers.
- Send `Content-Type: application/json` to `POST /api/ops`, `POST /api/import/folder` and `POST /api/photos/{id}/develop`. A charset parameter is allowed.
- Send `X-Soret-Client: 1` to `POST /api/upload`. The body is the original binary file, without multipart framing. The content type is optional.

The request gate responds with HTTP 403 if these checks fail. The maximum body size is 256 MiB for uploads and 8 MiB for JSON. A request can take up to 30 minutes, with at most two minutes between incoming chunks once reading starts. The worker pool admits up to 64 requests in flight. On HTTP 503, honor `Retry-After: 1`.

## Open a grid

`GET /api/photos?q=raw%3Atrue+stars%3A%3E%3D3&sort=date_desc&offset=0&limit=100` returns summary items and counts over all matches. The page limit is capped at 1,000. Quote search values containing spaces, as in `album:"Big Sky"`. Empty filters such as `tag:` are ignored while typing.

- The default grid hides deleted photos. Use `deleted:true` or `deleted:only` for the trash and `deleted:all` for both sets.
- Calendar prefixes and inclusive ranges accept years, months or days. Try `date:2024`, `date:2024-05..2024-06` or `date:>=2024-05-03 date:<2024-06-01`.
- Numeric filters accept comparisons and open ranges such as `iso:100..`, `focal:200..`, `stars:4..` or `aperture:..2.8`.
- `similar:` accepts a photo ID or 16-digit hexadecimal pHash. Matches are ordered by Hamming distance, with a default maximum of 16 bits. Append a distance from 0 to 64, as in `similar:<id>:20`. Prefer IDs in JavaScript because the JSON hashes are unsigned 64-bit integers.
- Valid sorts are `date_desc`, `date_asc`, `name_asc`, `rating_desc`, `iso_desc` and `ingested_desc`. The grid returns the top 20 values per named facet. `GET /api/facets` accepts the same optional `q` and returns all cameras, lenses, albums and tags with counts, plus flags, ratings and total.

Fetch metadata and state from `GET /api/photos/{id}`. Append `/thumb`, `/preview`, `/original` or `/sidecar?format=xmp`. JSON sidecars use `format=json`. Responses omit local source paths. XMP includes the flag, albums, tags, rating, label and recipe.

For the grid, request `/thumb?rev=<recipe_rev>` so each edit gets a fresh URL. A base thumbnail at revision zero is immutable. Edited photos use a developed JPEG with a 400-pixel maximum edge. Thumbnails, previews and originals support `If-None-Match`. Thumbnail and preview validators include the recipe revision and renderer version. The server renders the current recipe even if the requested revision is stale.

## Import and edit

```sh
curl -H 'X-Soret-Client: 1' --data-binary @DSC05610.ARW \
  'http://127.0.0.1:8090/api/upload?filename=DSC05610.ARW'
curl -H 'Content-Type: application/json' -d '{"path":"/photos","recursive":true}' \
  'http://127.0.0.1:8090/api/import/folder'
```

The server generates a content ID, blob keys and an initial `UpsertPhoto`. Reimport checks blob sizes, repairs missing or damaged copies and restores deleted records. Folder reports count new and restored photos in `added`, existing photos in `skipped`, non-images and oversized files in `ignored`, and errors in `failed`. Storage failures also increment `storage_errors` and return HTTP 500. The default file cap is 256 MiB. DNG requires a decodable embedded JPEG. For Sony RAW files with missing, corrupt or tiny previews, the server renders from the sensor.

Send `{"recipe":{"version":1,"tone":{"exposure_ev":1.5}},"max_edge":1200}` to `POST /api/photos/{id}/develop` to render a temporary JPEG. Omitted fields take defaults, including version 1. Unknown recipe fields and unsupported versions are rejected. Start with the saved recipe to preserve other edits. The preview shim applies geometry, white balance, tone, vibrance, saturation and vignette. All supported recipe fields survive synchronization.

Persist edits with `POST /api/ops`. Replace the example ID with the ID from the upload. Blood encodes single-argument enum variants with the positional key `"0"`.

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

## Exercise the running server

After building, run `python3 pkg/server/tests/http_burst.py` from the workspace root. It starts a temporary loopback server, checks two 40-request bursts and reopens the catalog. Add `--slow-raw /path/to/file.ARW` to stream a RAW upload over 65 seconds.
