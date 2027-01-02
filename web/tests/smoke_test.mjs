// Run from any directory with Node 22.7+ and a built ./soret-server.
// This uses the app's actual ES module and an isolated catalog on loopback.
import assert from 'node:assert/strict';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as api from '../api.js';
import {
  applySettings, aspect, centered, clippingPixels, dragCrop, edges, History,
  interpolator, looks, modules, movePoint, pointAt, polar,
} from '../darkroom.js';
import { appendPoint, axes, brushDefaults, component, limits, maskName, newMask, pointCount, spotDefaults } from '../local-edits.js';
import { shiftCapture } from '../dates.js';
import { terms, toggleFilter } from '../filters.js';
import { defaultRecipe, transformCrop } from '../develop.js';
import { catalog, grayMatte, png } from './fixture.mjs';

const { temp, base, start, stop } = await catalog();
const rawDir = process.env.SORET_RAWS_DIR;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (path, options) => {
  const res = await nativeFetch(new URL(path, base), options);
  assert.equal(res.status, 200, `${path}: HTTP ${res.status}`);
  return res;
};

async function assets() {
  const required = ['/', '/styles.css', '/app.js', '/api.js', '/grid.js', '/outbox.js', '/loupe.js', '/local-edits.js', '/local-tools.js', '/local-overlay.js', '/develop.js', '/darkroom.js', '/thumbhash.js', '/wasm-client.js', '/wasm-worker.js', '/histogram.js', '/compare.js', '/export.js', '/filters.js', '/dates.js'];
  const loaded = new Set();
  async function check(path) {
    if (loaded.has(path)) return;
    loaded.add(path);
    const response = await fetch(path);
    const mime = response.headers.get('Content-Type').split(';')[0];
    const body = await response.text();
    assert.ok(body.trim(), path);
    if (path === '/') {
      assert.equal(mime, 'text/html');
      assert.match(body, /<script type="module" src="\/app.js">/);
      assert.match(body, /href="\/styles.css"/);
      assert.ok(body.includes(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'">`));
      assert.doesNotMatch(body, /\son\w+=/i);
      await check('/styles.css');
      await check('/app.js');
    } else if (path.endsWith('.css')) assert.equal(mime, 'text/css');
    else {
      assert.match(mime, /^(text|application)\/javascript$/);
      for (const [, relative] of body.matchAll(/^\s*import\s+(?:[^;]+?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
        assert.match(relative, /^\.{1,2}\//);
        await check(new URL(relative, base + path).pathname);
      }
    }
  }
  await check('/');
  await check('/wasm-worker.js');
  assert.deepEqual([...loaded].sort(), required.sort());
  console.log('PASS static assets:', loaded.size, 'HTTP 200, MIME types and module graph');
}

async function jpeg(blob) {
  assert.equal(blob.type, 'image/jpeg');
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.readUInt16BE(), 0xffd8);
  assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
  return bytes;
}

// Decode the wire stream directly so the test also runs without EventSource in Node.
async function events() {
  const response = await fetch('/api/events', { signal: AbortSignal.timeout(30000) });
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  async function next(expected) {
    for (;;) {
      text = text.replaceAll('\r\n', '\n');
      const end = text.indexOf('\n\n');
      if (end === -1) {
        const { value, done } = await reader.read();
        assert.ok(!done, 'SSE stream ended');
        text += value;
        continue;
      }
      const block = text.slice(0, end);
      text = text.slice(end + 2);
      const type = block.match(/^event: *(.+)$/m)?.[1];
      if (!type) continue;
      assert.equal(type, expected);
      const { seq } = JSON.parse(block.match(/^data: *(.+)$/m)[1]);
      assert.equal(+block.match(/^id: *(\d+)/m)[1], seq);
      return seq;
    }
  }
  return { next, close: () => reader.cancel() };
}

// Compare the real Wasm ABI with the fallback using identical HSP/JPEG data.
async function verifyAuto(page) {
  const { module, instance } = await WebAssembly.instantiate(await (await fetch('/soret.wasm')).arrayBuffer());
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const e = instance.exports;
  e.__wasm_call_ctors?.();
  const alloc = n => [e.blood_alloc(n, 16) >>> 0, n];
  const bytes = pair => new Uint8Array(e.memory.buffer, ...pair);
  assert.equal(e.session_version(), 1);
  // Match the proxy and mask grids so every output pixel samples one
  // known gray value. Include both flat extremes and all legal bit depths.
  const tiny = alloc(16 + 256 * 12), overlay = alloc(256 * 4), info = alloc(4096);
  bytes(tiny).fill(0);
  bytes(tiny).set(Buffer.from('SPRX'));
  const header = new DataView(e.memory.buffer, tiny[0], 16);
  header.setUint32(4, 16, true);
  header.setUint32(8, 16, true);
  header.setUint32(12, 1, true);
  for (const levels of [0, 1, 2, 4, 16, 256]) {
    const depth = levels < 2 ? 1 : Math.log2(levels);
    const samples = Array.from({ length: 256 }, (_, i) => levels < 2 ? levels : i % levels);
    const Raster = { width: 16, height: 16, refine: 0, matte_png_b64: grayMatte(depth, samples) };
    const data = new TextEncoder().encode(JSON.stringify({ masks: [{ components: [{ shape: { Raster } }] }] }));
    const recipe = alloc(data.length);
    bytes(recipe).set(data);
    assert.equal(e.soret_mask_overlay_rgba(...tiny, ...recipe, 0, ...overlay, ...info), overlay[1]);
    assert.deepEqual([...bytes(overlay).filter((_, i) => i % 4 === 3)],
      samples.map(v => Math.round(v * 165 / (2 ** depth - 1))));
    assert.equal(e.soret_develop_proxy_rgba(...tiny, ...recipe, ...overlay, ...info), overlay[1]);
    e.blood_free(...recipe);
  }
  for (const pair of [tiny, overlay, info]) e.blood_free(...pair);
  let stale = 0n;
  const proxy = alloc(16 + 1200 * 1200 * 12), out = alloc(65536);
  for (const { id, filename } of page.items) {
    const buffer = new Uint8Array(await (await fetch(api.photoPath(id) + '/smart-preview')).arrayBuffer());
    const input = alloc(buffer.length);
    bytes(input).set(buffer);
    const n = e.soret_prepare_proxy(...input, 1200, ...proxy, ...out);
    e.blood_free(...input);
    assert.ok(n > 0);
    const handle = e.session_open(proxy[0], n);
    assert.ok(handle && handle !== stale);
    const rgba = alloc((n - 16) / 3);
    // A one-pixel white, grayscale PNG selects every pixel. Exercise both
    // Wasm entry points and check exact overlay alpha and pixel equality.
    const matte = { width: 1, height: 1, refine: 0,
      matte_png_b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==' };
    const local = { masks: [{ components: [{ shape: { Raster: matte } }], adjustments: { exposure_ev: .5 } }] };
    const encoded = new TextEncoder().encode(JSON.stringify(local));
    const selection = alloc(encoded.length);
    bytes(selection).set(encoded);
    assert.equal(e.soret_mask_overlay_rgba(proxy[0], n, ...selection, 0, ...rgba, ...out), rgba[1]);
    assert.ok(bytes(rgba).every((v, i) => v === [225, 45, 55, 165][i % 4]));
    assert.equal(e.soret_develop_proxy_rgba(proxy[0], n, ...selection, ...rgba, ...out), rgba[1]);
    const expected = bytes(rgba).slice();
    bytes(rgba).fill(0);
    assert.equal(e.session_develop(handle, ...selection, ...rgba, ...out), rgba[1]);
    assert.deepEqual(bytes(rgba), expected);
    e.blood_free(...selection);
    for (const contrast of [15, 21]) {
      const data = new TextEncoder().encode(JSON.stringify({ tone: { exposure_ev: .25, contrast },
        film: { enabled: contrast === 21, stock: 'Halation800T', process: 'Theater23', halation: 65, grain: 40 } }));
      const json = alloc(data.length);
      bytes(json).set(data);
      assert.equal(e.session_develop(stale, ...json, ...rgba, ...out), -3);
      assert.equal(e.soret_develop_proxy_rgba(proxy[0], n, ...json, ...rgba, ...out), rgba[1]);
      const reference = bytes(rgba).slice(), meta = bytes(out).slice(0, bytes(out).indexOf(0) + 1);
      bytes(rgba).fill(0);
      bytes(out).fill(0);
      assert.equal(e.session_develop(handle, ...json, ...rgba, ...out), rgba[1]);
      assert.deepEqual(bytes(rgba), reference);
      assert.deepEqual(bytes(out).subarray(0, meta.length), meta);
      e.blood_free(...json);
    }
    e.blood_free(...rgba);
    assert.equal(e.session_close(handle), 0);
    assert.equal(e.session_close(handle), -3);
    stale = handle;
    let recipe = defaultRecipe();
    for (const pass of [0, 1]) {
      if (pass) Object.assign(recipe.crop, { turns: 1, flip_v: true, angle_deg: 10, left: .2, right: .7, top: .2, bottom: .8 });
      for (const mode of ['tone','wb']) {
        const data = new TextEncoder().encode(JSON.stringify(recipe));
        const json = alloc(data.length);
        bytes(json).set(data);
        // Report initialization separately from steady-state metering. Keep
        // wall-clock time diagnostic so CPU contention cannot fail the test.
        const times = [];
        let result;
        for (let i = 0; i < (pass ? 1 : 6); i++) {
          const start = performance.now();
          const length = e.soret_auto_proxy(proxy[0], n, ...json, mode === 'tone' ? 1 : 2, ...out);
          times.push(performance.now() - start);
          assert.ok(length > 0);
          const next = JSON.parse(new TextDecoder().decode(bytes(out).subarray(0, length)));
          if (i) assert.deepEqual(next, result);
          result = next;
        }
        e.blood_free(...json);
        assert.deepEqual(result, (await api.autoPhoto(id, recipe, mode)).recipe, filename + ' Auto ' + mode);
        recipe = result;
        if (!pass) console.log('PASS Auto', filename, mode, JSON.stringify(recipe[mode]), 'vibrance', recipe.color.vibrance,
          'first', times[0].toFixed(2), 'ms, warm median', times.slice(1).sort((a,b) => a-b)[2].toFixed(2), 'ms');
      }
    }
    const data = new TextEncoder().encode(JSON.stringify(recipe)), json = alloc(data.length);
    bytes(json).set(data);
    let usable = false;
    for (const [x, y] of [[.5, .5], [.25, .75], [.75, .25]]) {
      const size = e.soret_wb_eyedropper(proxy[0], n, ...json, x, y, ...out);
      if (size === -1) continue;
      assert.ok(size > 0);
      const wasm = JSON.parse(new TextDecoder().decode(bytes(out).subarray(0, size)));
      const server = await api.pickWB(id, recipe, x, y);
      for (const k of ['temp', 'tint']) assert.ok(Math.abs(wasm[k] - server[k]) < .01);
      usable = true;
      break;
    }
    e.blood_free(...json);
    assert.ok(usable, 'WB eyedropper ' + filename);
    assert.equal((await api.fetchPhoto(id)).state.recipe_rev, 0);
  }
  e.blood_free(...proxy);
  e.blood_free(...out);
}

async function outboxRegression() {
  const { Outbox } = await import('../outbox.js');
  const previous = globalThis.fetch, sizes = [], done = [];
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem(k, v) { this[k] = v; }, removeItem(k) { delete this[k]; }, getItem(k) { return this[k]; },
  } });
  let poisoned = true;
  globalThis.fetch = async (url, { body }) => {
    sizes.push(Buffer.byteLength(body));
    const { ops } = JSON.parse(body);
    if (ops.some(op => op.photo_id === 'bad') && poisoned) {
      if (ops.length === 1) poisoned = false;
      return new Response(null, { status: 413 });
    }
    return Response.json({ results: ops.map(({ op_id }) => ({ op_id, status: 'applied' })) });
  };
  const box = new Outbox('large', { status() {}, settled: (op, result) => done.push([op.photo_id, result.status]) });
  try {
    const recipe = defaultRecipe();
    for (const name of Object.keys(recipe.curves)) {
      recipe.curves[name] = Array.from({ length: 120 }, (_, i) => ({ x: i/119, y: (i/119)**2 }));
    }
    const ids = Array.from({ length: 425 }, (_, i) => 'é'.repeat(30) + i);
    box.addMany(ids, 'SetRecipe', recipe);
    box.addMany(['bad','good'], 'SetRating', 4);
    box.add('bad','SetRating', 3);
    await assert.rejects(box.saved(['bad']), /413/);
    await box.saved(ids);
    assert.equal(box.waiters.size, 0);
    for (let i = 0; box.queues.size && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(box.queues.size, 0);
    assert.equal(done.length, ids.length + 3);
    assert.deepEqual(done.filter(([id]) => id === 'bad'), [['bad','rejected'],['bad','applied']]);
    assert.ok(sizes.every(n => n <= 2 * 1024 ** 2) && sizes.reduce((sum, n) => sum + n, 0) > 8 * 1024 ** 2);
    console.log('PASS large UTF-8 curve paste and isolated 413 rejection');

    let epochChanged = 0, posts409 = 0;
    const resolvers = [];
    globalThis.fetch = async (url, { signal }) => {
      posts409++;
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        resolvers.push(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve(Response.json({ error: 'catalog_changed', message: 'Catalog epoch changed' }, { status: 409 }));
        });
      });
    };
    const stale = new Outbox('stale-epoch', { status() {}, settled() {}, epochChanged: () => epochChanged++ });
    try {
      stale.add('p1', 'SetRating', 5);
      stale.add('p2', 'SetFlag', 'Pick');
      for (let i = 0; resolvers.length < 2 && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
      const waiting = stale.saved(['p1', 'p2']);
      for (const finish of resolvers) finish();
      await assert.rejects(waiting, err => err?.name === 'AbortError');
      for (let i = 0; stale.sending.size && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(epochChanged, 1);
      assert.equal(stale.failed.size, 0);
      assert.equal(stale.sending.size, 0);
      assert.equal(stale.waiters.size, 0);
      assert.equal(stale.controller.signal.aborted, true);
      stale.flush();
      assert.equal(posts409, 2);
      console.log('PASS Outbox HTTP 409 catalog_changed invokes epochChanged once without failed loop');
    } finally {
      stale.close();
    }
  } finally {
    box.close();
    globalThis.fetch = previous;
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  }
}

async function everyday(id) {
  const { operation, submitOps, CATALOG_OP_ID, photoId } = api;
  const source_id = id, copy = photoId(), stack = photoId();
  assert.match(copy, /^[a-f0-9]{64}$/);
  assert.equal(CATALOG_OP_ID, '0'.repeat(64));
  const query = 'virtual:true title:"Second version"';
  const date = '2025-08-31T23:59:59.920-04:00';
  const recipe = defaultRecipe();
  recipe.color.bw = true;
  recipe.detail.texture = 24;
  recipe.crop.horizontal = 12;
  const ops = [
    operation(id, 'SetRecipe', recipe), operation(id, 'SetCapturedAt', date),
    operation(copy, 'CreateVirtualCopy', { source_id, copy_label: 'Print' }),
    operation(copy, 'SetTitle', 'Second version'), operation(copy, 'SetCaption', 'Alternate crop'),
    operation(id, 'SetStack', stack), operation(copy, 'SetStack', stack), operation(copy, 'SetStackCover', true),
    operation(CATALOG_OP_ID, 'SaveSmartAlbum', { name: 'Versions', query }),
  ];
  const batch = await submitOps(ops);
  assert.ok(batch.results.every(r => r.status === 'applied'));
  const albums = await api.fetchSmartAlbums();
  assert.deepEqual(albums, [{ name: 'Versions', query }]);
  const facets = await api.fetchFacets(query);
  assert.deepEqual(facets.smart_albums, albums);
  assert.deepEqual(facets.dates, [{ name: '2025-08', count: 1 }]);
  const versions = await api.fetchPhotos({ q: query });
  assert.equal(versions.total, 1);
  assert.equal(versions.items[0].copy_label, 'Print');
  assert.equal(versions.items[0].source_id, id);
  assert.equal(versions.items[0].caption, 'Alternate crop');
  assert.equal(versions.items[0].captured_at, date);
  assert.deepEqual((await api.fetchPhoto(copy)).state.recipe, recipe);
  const q = 'stack:' + stack;
  assert.equal((await api.fetchPhotos({ q })).total, 2);
  const page = await api.fetchPhotos({ q, collapse_stacks: true });
  assert.equal(page.total, 1);
  assert.equal(page.items[0].id, copy);
  assert.equal(page.items[0].stack_count, 2);
  await submitOps([operation(copy, 'SetStack', null), operation(copy, 'ResetRecipe'),
    operation(CATALOG_OP_ID, 'DeleteSmartAlbum', 'Versions')]);
  assert.equal((await api.fetchPhotos({ q })).total, 1);
  assert.deepEqual(await api.fetchSmartAlbums(), []);
  assert.deepEqual((await api.fetchPhoto(id)).state.recipe, recipe);
  const auto = await api.autoStack();
  assert.ok(Number.isInteger(auto.stacks_created) && Number.isInteger(auto.photos_stacked));
  const options = { format: 'tiff', max_edge: 128, quality: 92, strip_gps: true, strip_metadata: false };
  const tiff = await api.exportPhoto(copy, recipe, options);
  assert.equal(tiff.type, 'image/tiff');
  assert.match(Buffer.from(await tiff.arrayBuffer()).toString('ascii', 0, 2), /^(II|MM)$/);
  const zip = await api.exportBatch([id, copy], { ...options, format: 'jpeg', strip_metadata: true });
  assert.equal(zip.type, 'application/zip');
  const data = Buffer.from(await zip.arrayBuffer());
  assert.equal(data.readUInt32LE(), 0x04034b50);
  assert.equal(data.readUInt16LE(data.length - 12), 2);
  console.log('PASS Smart Albums, metadata, stacks, virtual copies, TIFF and batch ZIP');
}

function everydayMath() {
  const from = defaultRecipe(), to = defaultRecipe();
  from.film = { enabled: true, stock: 'Portrait400', grain: 30 };
  from.color.lut_key = 'luts/' + 'a'.repeat(64) + '.cube';
  from.color.lut_name = 'portrait.cube';
  from.tone.contrast = 50;
  from.crop.left = .23;
  from.detail.texture = 30;
  from.detail.grain_amount = 41;
  from.color.bw = true;
  from.color.bw_mix.aqua = -18;
  from.color.grade.balance = 56;
  from.color.defringe_green = 29;
  to.crop.top = .42;
  to.detail.grain_roughness = 80;
  const partial = applySettings(to, from, { tone: true, bw: true, detail: true });
  assert.deepEqual(partial.crop, to.crop);
  assert.equal(partial.film, undefined);
  assert.equal(partial.color.lut_key, undefined);
  assert.deepEqual(applySettings(from, to, { film: true, color: true }).film, undefined);
  assert.equal(partial.tone.contrast, 50);
  assert.equal(partial.detail.texture, 30);
  assert.equal(partial.detail.grain_amount, 0);
  assert.equal(partial.detail.grain_roughness, 80);
  assert.equal(partial.color.bw_mix.aqua, -18);
  assert.equal(partial.color.grade.balance, 0);
  assert.equal(partial.color.defringe_green, 0);
  partial.color.bw_mix.aqua = 0;
  assert.equal(from.color.bw_mix.aqua, -18);
  assert.deepEqual(applySettings(to, from, Object.fromEntries(Object.keys(modules).map(k => [k, true]))), from);
  assert.equal(applySettings(to, from, { grain: true }).detail.texture, 0);
  for (const rgb of [[255,0,0], [17,255,4], [0,2,255]]) {
    assert.deepEqual([...clippingPixels(new Uint8ClampedArray([...rgb,255]))], [255,0,0,255]);
  }
  for (const rgb of [[0,0,0], [0,45,1], [4,0,3], [1,2,0]]) {
    assert.deepEqual([...clippingPixels(new Uint8ClampedArray([...rgb,255]))], [0,0,255,255]);
  }
  assert.equal(clippingPixels(new Uint8ClampedArray([1,2,254,255]))[3], 0);
  assert.equal(shiftCapture('2024:02:29 23:59:58', 2), '2024-03-01T00:00:00');
  assert.equal(shiftCapture('2025-01-01T00:00:00.123-0500', -61), '2024-12-31T23:58:59.123-0500');
  assert.equal(shiftCapture('2025-03-09T01:30:00+03:00', 3600), '2025-03-09T02:30:00+03:00');
  assert.equal(shiftCapture('2025-02-29T15:00:00'), null);
  assert.equal(shiftCapture(null), null);
  assert.equal(toggleFilter('title:"flag:pick stars:2" rating:2', 'stars:>=4'), 'title:"flag:pick stars:2" stars:>=4');
  assert.equal(toggleFilter('tag:"a b" flag:pick', 'flag:pick'), 'tag:"a b"');
  assert.equal(toggleFilter('tag:"a b', 'flag:pick'), 'tag:"a b" flag:pick');
  assert.equal(toggleFilter('title:"a \\"quoted\\" name', 'stars:3'), 'title:"a \\"quoted\\" name" stars:3');
  assert.equal(toggleFilter('tag:"path\\', 'edited:true'), 'tag:"path\\\\" edited:true');
  assert.equal(toggleFilter('title:"a\\\\" flag:reject', 'flag:pick'), 'title:"a\\\\" flag:pick');
  assert.deepEqual(terms('one\ttwo\rthree\nfour five\u00a0six\u2003seven\v8'), ['one','two','three','four','five\u00a0six\u2003seven\v8']);
  assert.equal(toggleFilter('title:hello\u00a0flag:pick', 'flag:pick'), 'title:hello\u00a0flag:pick flag:pick');
  console.log('PASS selective masks, clipping pixels, capture shifts and compound filters');
}

async function localEdits(id) {
  const recipe = defaultRecipe();
  assert.deepEqual(recipe.spots, []);
  assert.deepEqual(recipe.masks, []);
  assert.deepEqual(spotDefaults, { mode: 'Heal', radius: .035, feather: 50, opacity: 100 });
  const name = 'é'.repeat(38) + '🌲';
  assert.equal(maskName(name + 'x'), name);
  assert.equal(maskName('a'.repeat(79) + '🌲'), 'a'.repeat(79));
  const mask = newMask(name + 'more');
  assert.equal(Buffer.byteLength(mask.name), 80);
  assert.deepEqual([mask.enabled, mask.invert, mask.opacity], [true, false, 100]);
  assert.deepEqual(Object.values(mask.adjustments), Array(15).fill(0));
  assert.equal(component('LumaRange', 'Add').shape.LumaRange.high, 1);
  assert.equal(component('ColorRange', 'Intersect').shape.ColorRange.range, 35);
  const brush = { ...brushDefaults, radius: .004, points: [] };
  const size = axes({ width: 512, height: 384 });
  assert.ok(appendPoint(brush, { x: 0, y: .4 }, 512, size));
  assert.ok(!appendPoint(brush, { x: .00001, y: .4 }, 512, size));
  for (let i = 1; i <= 512; i++) assert.equal(appendPoint(brush, { x: i/512, y: .4 }, 4096, size), i < 512);
  recipe.masks.push(mask);
  for (let i = 0; i < 8; i++) mask.components.push(component('Brush', 'Add', structuredClone(brush)));
  assert.equal(pointCount(recipe.masks), 4096);
  assert.ok(!appendPoint({ ...brush, points: [] }, { x: .8, y: .2 }, limits.points - pointCount(recipe.masks), size));
  mask.components = [component('Linear', 'Add', { x0: .5, y0: .25, x1: .5, y1: .75 })];
  Object.assign(recipe.crop, { turns: 1, flip_h: true, horizontal: 12, vertical: -6, distortion: 9, angle_deg: 6, top: .1 });
  const p = await api.mapCoords(id, recipe.crop, .4, .6, true);
  const q = await api.mapCoords(id, recipe.crop, p.x, p.y, false);
  assert.ok(Math.hypot(.4-q.x, .6-q.y) < .0001);
  const source = await api.suggestSpotSource(id, recipe, p.x, p.y, spotDefaults.radius);
  assert.ok(Number.isFinite(source.src_x) && Number.isFinite(source.src_y));
  recipe.spots.push({ ...p, ...source, ...spotDefaults });
  const color = await api.pickColorRange(id, recipe, .5, .5, 0);
  assert.ok(color.hue_deg >= 0 && color.hue_deg <= 360 && color.chroma >= 0 && color.chroma <= .5);
  const png = await api.renderMaskOverlay(id, recipe, 0);
  assert.equal(png.type, 'image/png');
  assert.equal(Buffer.from(await png.arrayBuffer()).readUInt32BE(0), 0x89504e47);
  const destination = defaultRecipe();
  destination.masks.push(newMask('Target'));
  destination.spots.push({ ...recipe.spots[0], mode: 'Clone' });
  for (const spots of [true, false]) for (const masks of [true, false]) {
    const copy = applySettings(destination, recipe, { spots, masks });
    assert.deepEqual(copy.spots, spots ? recipe.spots : destination.spots);
    assert.deepEqual(copy.masks, masks ? recipe.masks : destination.masks);
    copy.masks[0].name = 'Independent';
    assert.equal(recipe.masks[0].name, name);
    assert.equal(destination.masks[0].name, 'Target');
  }
  console.log('PASS local defaults, UTF-8 names, point budgets, HTTP mapping / source / overlay / color and selective paste');
}

async function exercise() {
  await assets();
  const raws = rawDir ? (await readdir(rawDir)).filter(name => /\.arw$/i.test(name)) : [];
  if (rawDir) assert.ok(raws.length, 'SORET_RAWS_DIR must contain ARW files');
  const folder = raws.length ? rawDir : join(temp, 'images');
  if (!raws.length) {
    await mkdir(folder);
    await writeFile(join(folder, 'fallback.png'), png(100));
  }
  const report = await api.importFolder(folder, true);
  assert.equal(report.storage_errors, 0);
  assert.equal(report.added, report.photo_ids.length);
  assert.ok(report.added >= (raws.length || 1));
  assert.deepEqual(report.errors, []);
  assert.equal(report.failed, 0);
  const page = await api.fetchPhotos({ q: raws.length ? 'raw:true' : '', sort: 'name_asc' });
  assert.equal(page.offset, 0);
  assert.equal(page.limit, 200);
  assert.equal(page.total, raws.length || 1);
  assert.deepEqual(page.items.map(p => p.filename).sort(), raws.length ? raws.sort() : ['fallback.png']);
  for (const p of page.items) {
    assert.match(p.id, /^[0-9a-f]{64}$/);
    assert.ok(p.width && p.height && p.thumbhash_b64 && p.recipe_rev === 0);
    if (raws.length) assert.ok(p.is_raw && p.make && p.model && p.has_smart_preview);
  }
  console.log('PASS folder import:', page.items.map(p => p.filename).join(', '));
  const upload = await api.uploadFile(new File([png(184)], 'upload + test.png', { type: 'image/png' }));
  assert.equal(upload.meta.filename, 'upload + test.png');
  assert.equal(upload.state.flag, 'None');
  const original = await fetch(api.photoPath(upload.meta.id) + '/original');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), png(184));
  console.log('PASS binary upload, filename encoding and original download');

  const cube = 'LUT_1D_SIZE 2\n1 0 0\n1 0 0\n';
  const post = { method: 'POST', headers: { 'X-Soret-Client': '1' } };
  const invalid = await nativeFetch(new URL('/api/luts', base), { ...post, body: 'invalid' });
  assert.equal(invalid.status, 400);
  const key = await (await fetch('/api/luts', { ...post, body: cube })).json();
  assert.match(key, /^luts\/[0-9a-f]{64}\.cube$/);
  assert.equal(await (await fetch('/api/' + key.slice(0, -5))).text(), cube);
  const lut = defaultRecipe();
  Object.assign(lut.color, { lut_key: key, lut_name: 'red.cube', lut_strength: 1 });
  const red = await jpeg(await api.renderDevelop(upload.meta.id, lut));
  lut.color.lut_strength = 0;
  assert.notDeepEqual(red, await jpeg(await api.renderDevelop(upload.meta.id, lut)));
  console.log('PASS .cube validation, content-addressed download and development strength');

  await localEdits(upload.meta.id);
  const wb = await api.pickWB(upload.meta.id, defaultRecipe(), .5, .5);
  assert.ok(Number.isFinite(wb.temp) && Number.isFinite(wb.tint));
  await verifyAuto(page);
  const { id } = page.items[0];
  const record = await api.fetchPhoto(id);
  assert.ok(!('source_path' in record.meta));
  assert.equal(record.meta.id, id);
  const smart = await fetch(api.photoPath(id) + '/smart-preview');
  assert.equal(smart.headers.get('X-Soret-Preview-Kind'), raws.length ? 'hsp1' : 'jpeg');
  const data = Buffer.from(await smart.arrayBuffer());
  if (raws.length) assert.equal(data.toString('ascii', 0, 4), 'HSP1');
  else assert.equal(data.readUInt16BE(), 0xffd8);
  const recipe = structuredClone(record.state.recipe);
  assert.deepEqual(recipe, defaultRecipe());
  recipe.tone.exposure_ev = 1.25;
  recipe.wb.temp = 15;
  recipe.curves.master = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  recipe.color.hsl.red.saturation = 5;
  recipe.color.grade.balance = 15;
  recipe.color.lut_strength = .375;
  recipe.color.grade.midtones = { hue_deg: 230, saturation: 27, luminance: -6 };
  recipe.detail.sharpen_radius = 2.5;
  recipe.detail.sharpen_masking = 65;
  recipe.denoise.luma_detail = 85;
  recipe.crop.angle_deg = -3.5;
  recipe.detail.clarity = 12;
  recipe.denoise.luma = 7;
  recipe.crop.left = .125;
  const beforeThumb = await jpeg(await api.fetchThumb(id, 0));
  const before = await jpeg(await api.fetchPreview(id, 0));
  const draft = await jpeg(await api.renderDevelop(id, recipe));
  const concurrent = await Promise.all(Array.from({ length: 4 }, async () => jpeg(await api.renderDevelop(id, recipe))));
  for (const response of concurrent) assert.deepEqual(response, draft);
  const basePreview = await jpeg(await api.renderDevelop(id, { version: 1 }, undefined, 2048));
  assert.deepEqual(basePreview, before);
  assert.notDeepEqual(draft, before);
  assert.equal((await api.fetchPhoto(id)).state.recipe_rev, 0);
  console.log('PASS base preview, temporary develop JPEG and unchanged saved recipe');

  const feed = await events();
  const initial = await feed.next('connected');
  const probe = await api.fetchSync(0, null, undefined, 1);
  assert.equal(probe.ops.length, 1);
  assert.equal(probe.seq, initial);
  const start = await api.fetchSync(0);
  assert.equal(probe.epoch, start.epoch);
  assert.equal(start.seq, initial);
  assert.ok(start.epoch && !start.has_more && !start.reset_required);
  assert.ok(start.ops.every(op => op.kind.UpsertPhoto[0].id === op.photo_id && !('source_path' in op.kind.UpsertPhoto[0])));
  const ops = [
    ['SetRating', 5], ['SetFlag', 'Pick'], ['SetColorLabel', 'Purple'],
    ['AddTag', 'Travel'], ['AddToAlbum', 'Big Sky'], ['SetRecipe', recipe],
  ].map(([name, value]) => api.operation(id, name, value));
  assert.deepEqual(ops[0].kind, { SetRating: { 0: 5 } });
  assert.equal(new Set(ops.map(op => op.op_id)).size, ops.length);
  assert.equal(new Set(ops.map(op => op.client_id)).size, 1);
  const batch = await api.submitOps(ops);
  assert.equal(batch.seq, initial + ops.length);
  assert.equal(batch.applied.length, ops.length);
  assert.ok(batch.results.every((r, i) => r.op_id === ops[i].op_id && r.status === 'applied' && r.error === null && r.seq === initial + i + 1));
  assert.equal(await feed.next('sync'), batch.seq);
  await feed.close();
  assert.ok((await api.submitOps(ops)).results.every(r => r.status === 'duplicate' && r.seq === null));
  const changes = await api.fetchSync(initial, start.epoch);
  assert.deepEqual(changes.ops, batch.applied);
  assert.ok(!changes.has_more && !changes.reset_required);
  const reset = await api.fetchSync(batch.seq, 'different-epoch');
  assert.ok(reset.reset_required && reset.epoch === start.epoch && !reset.ops.length);
  assert.ok((await api.fetchSync(batch.seq + 1, start.epoch)).reset_required);
  console.log('PASS 6 edits, idempotent retry, connected/sync SSE, cursor and epoch reset');

  const q = 'stars:>=4 flag:pick color:purple album:"Big Sky" tag:Travel';
  const results = await api.fetchPhotos({ q, sort: 'rating_desc' });
  assert.equal(results.total, 1);
  assert.equal(results.items[0].id, id);
  assert.equal(results.items[0].recipe_rev, 1);
  assert.equal((await api.fetchPhotos({ q: 'similar:' + id })).items[0].id, id);
  const facets = await api.fetchFacets(q);
  assert.equal(facets.flags.pick, 1);
  assert.equal(facets.ratings[5], 1);
  assert.deepEqual(facets.albums, [{ name: 'Big Sky', count: 1 }]);
  assert.deepEqual(facets.tags, [{ name: 'Travel', count: 1 }]);
  assert.notDeepEqual(await jpeg(await api.fetchThumb(id, 1)), beforeThumb);
  assert.notDeepEqual(await jpeg(await api.fetchPreview(id, 1)), before);
  const sidecar = api.photoPath(id) + '/sidecar?format=';
  const json = await (await fetch(sidecar + 'json')).json();
  assert.deepEqual(json.state.recipe, recipe);
  assert.equal(json.state.recipe_rev, 1);
  const xmp = await fetch(sidecar + 'xmp');
  assert.match(xmp.headers.get('content-type'), /^application\/rdf\+xml/);
  const xml = await xmp.text();
  for (const part of ['Travel', 'Big Sky', '<xmp:Rating>5', '<soret:RecipeRev>1', 'Purple']) assert.ok(xml.includes(part));
  console.log('PASS search, similarity, facets, developed thumbnail/preview and XMP/JSON sidecars');

  const resetOp = api.operation(id, 'ResetRecipe');
  assert.equal(resetOp.kind, 'ResetRecipe');
  await api.submitOps([resetOp, api.operation(id, 'RemoveTag', 'Travel'),
    api.operation(id, 'RemoveFromAlbum', 'Big Sky'), api.operation(id, 'SetDeleted', true)]);
  assert.equal((await api.fetchPhotos({ q: 'deleted:only' })).items[0].id, id);
  await api.submitOps([api.operation(id, 'SetDeleted', false)]);
  const restored = (await api.fetchPhoto(id)).state;
  assert.ok(!restored.deleted && !restored.tags.length && !restored.albums.length);
  assert.deepEqual(restored.recipe, record.state.recipe);
  assert.equal(restored.recipe_rev, 2);
  console.log('PASS reset recipe, remove tag/album, trash and restore');

  const reconnected = await events();
  let cursor = await reconnected.next('connected');
  const ratings = Array.from({ length: 501 }, (_, i) => api.operation(id, 'SetRating', i % 6));
  const largeBatch = await api.submitOps(ratings);
  assert.equal(await reconnected.next('sync'), largeBatch.seq);
  await reconnected.close();
  const received = [];
  do {
    const page = await api.fetchSync(cursor, start.epoch);
    assert.ok(!page.reset_required && page.ops.length > 0);
    assert.equal(page.seq, largeBatch.seq);
    assert.equal(page.ops.length, received.length ? 1 : 500);
    received.push(...page.ops.map(op => op.op_id));
    cursor = page.ops.at(-1).seq;
    if (!page.has_more) break;
    assert.ok(cursor < page.seq);
  } while (cursor < largeBatch.seq);
  assert.deepEqual(received, ratings.map(op => op.op_id));
  assert.equal(cursor, largeBatch.seq);
  console.log('PASS SSE reconnect and 501 operations drained in pages of 500 and 1');
  await everyday(upload.meta.id);
}

function darkroom() {
  const meta = { width: 6480, height: 4320 };
  for (const [tool, horizontal, vertical] of [['flip_h', -24, -36], ['flip_v', 24, 36], ['cw', 36, 24], ['ccw', -36, -24]]) {
    const crop = { ...defaultRecipe().crop, horizontal: 24, vertical: -36, distortion: 12, left: .3 };
    transformCrop(crop, tool);
    assert.deepEqual([crop.horizontal, crop.vertical], [horizontal, vertical]);
    transformCrop(crop, 'reset');
    assert.deepEqual(crop, { ...defaultRecipe().crop, distortion: 12 });
    transformCrop(crop, tool);
    assert.deepEqual([crop.horizontal, crop.vertical], [0, 0]);
  }
  for (const turn of [0, 1, 2, 3]) {
    for (const name of ['', 'original', 1, 3/2, 2/3, 4/3, 4/5, 16/9]) {
      const ratio = aspect(meta, turn, name);
      const box = ratio ? centered(ratio) : edges;
      for (const handle of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw', 'move']) {
        for (const [dx, dy] of [[-2, 2], [2, -2], [.2, .1], [-.5, -.3]]) {
          const { left, right, top, bottom } = dragCrop(box, handle, dx, dy, ratio);
          assert.ok(left >= 0 && top >= 0 && right <= 1 && bottom <= 1);
          assert.ok(right-left > .00999 && bottom-top > .00999);
          if (ratio) assert.ok(Math.abs((right-left) / (bottom-top) - ratio) < 1e-6);
        }
      }
    }
  }
  const points = [];
  const i = pointAt(points, .25, .9);
  pointAt(points, .75, .1);
  const f = interpolator(points);
  assert.equal(f(.25), .9);
  assert.equal(f(.75), .1);
  for (let j = 26; j <= 75; j++) assert.ok(f(j/100) <= f((j-1)/100));
  movePoint(points, i, 1, 2);
  assert.ok(points[i].x < points[i+1].x && points[i].y === 1);
  assert.deepEqual(polar(0, -2), { hue_deg: 270, saturation: 100 });
  const history = new History();
  const r = defaultRecipe();
  r.color.lut_strength = .25;
  for (const look of Object.values(looks)) {
    history.remember('a', r);
    look(r);
    assert.equal(r.color.lut_strength, .25);
  }
  history.remember('b', defaultRecipe());
  const old = history.step('a', r, false);
  assert.notDeepEqual(old, r);
  assert.deepEqual(history.step('a', old, true), r);
  assert.deepEqual(history.step('b', r, false), defaultRecipe());
  for (let i = 0; i < 5000; i++) history.remember(i, r);
  assert.ok(history.count <= 4096);
  assert.deepEqual(history.step(2000, defaultRecipe(), false), r);
  history.clear();
  assert.equal(history.count, 0);
  console.log('PASS crop locks and bounds, curve limiter, wheel, presets and per-photo history');
}


try {
  darkroom();
  everydayMath();
  await outboxRegression();
  await start();
  await exercise();
} finally {
  await stop();
  await rm(temp, { recursive: true, force: true });
}
