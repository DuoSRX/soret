// Run after make build. Exercise the actual Wasm ABI and HTTP fallback with
// the same JPEG or HSP1 proxy, including the exact-size retry contract.
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { catalog, png } from '../../../web/tests/fixture.mjs';

const { exports: e } = (await WebAssembly.instantiate(await readFile('web/soret.wasm'))).instance;
e.__wasm_call_ctors?.();
const { temp, base, start, stop } = await catalog();
const alloc = n => [e.blood_alloc(n, 16) >>> 0, n];
const bytes = buf => new Uint8Array(e.memory.buffer, ...buf);
const required = buf => new DataView(e.memory.buffer, ...buf).getUint32(0, true);
function input(data) {
  const buf = alloc(data.length);
  bytes(buf).set(data);
  return buf;
}
const json = obj => input(new TextEncoder().encode(JSON.stringify(obj)));
function parse(buf, n) {
  assert.equal(bytes(buf)[n], 0);
  return JSON.parse(new TextDecoder().decode(bytes(buf).subarray(0, n)));
}
function retry(call) {
  const small = alloc(4);
  assert.equal(call(...small), -2);
  const n = required(small);
  e.blood_free(...small);
  assert.ok(n > 4 && n < 512);
  const out = alloc(n);
  assert.equal(call(...out), n - 1);
  const result = parse(out, n - 1);
  e.blood_free(...out);
  return result;
}
function close(actual, expected, tolerance = 1e-5) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  for (const key of Object.keys(expected)) {
    assert.ok(Math.abs(actual[key] - expected[key]) < tolerance,
      JSON.stringify({ key, actual, expected }));
  }
}

// The overlay endpoint sends RGBA8 scanlines with PNG filter 0.
function checkPng(buf, { width, height }, pixels) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(buf.readUInt32BE(16), width);
  assert.equal(buf.readUInt32BE(20), height);
  assert.deepEqual([...buf.subarray(24, 29)], [8, 6, 0, 0, 0]);
  const chunks = [];
  for (let i = 8; i < buf.length; ) {
    const end = i + 8 + buf.readUInt32BE(i);
    if (buf.toString('ascii', i + 4, i + 8) === 'IDAT') chunks.push(buf.subarray(i + 8, end));
    i = end + 4;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = 4 * width;
  assert.equal(raw.length, (stride + 1) * height);
  assert.equal(pixels.length, stride * height);
  let peak = 0, maxDelta = 0;
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    assert.equal(raw[row], 0);
    for (let x = 0; x < stride; x += 4) {
      const i = y * stride + x;
      assert.ok(pixels[i] === 225 && pixels[i+1] === 45 && pixels[i+2] === 55 && pixels[i+3] <= 165);
      peak = Math.max(peak, pixels[i+3]);
      for (let c = 0; c < 4; c++) {
        maxDelta = Math.max(maxDelta, Math.abs(raw[row + 1 + x + c] - pixels[i+c]));
      }
    }
  }
  assert.ok(peak > 0 && maxDelta <= 1, JSON.stringify({ peak, maxDelta }));
}

async function check(name, data) {
  const upload = await fetch(base + '/api/upload?filename=' + encodeURIComponent(name), {
    method: 'POST', headers: { 'X-Soret-Client': '1' }, body: data,
  });
  assert.equal(upload.status, 200);
  const { meta } = await upload.json();
  const url = base + '/api/photos/' + meta.id;
  async function post(route, params) {
    const res = await fetch(url + '/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
    });
    assert.equal(res.status, 200, route);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res;
  }
  const src = input(new Uint8Array(await (await fetch(url + '/smart-preview')).arrayBuffer()));
  const storage = alloc(16 + 1200 * 1200 * 12);
  const scratch = alloc(512);
  const size = e.soret_prepare_proxy(...src, 1200, ...storage, ...scratch);
  assert.ok(size > 16);
  e.blood_free(...src);
  const proxy = [storage[0], size];
  const crop = { left: .14, bottom: .92, flip_v: true, turns: 1, angle_deg: 6, horizontal: 5, distortion: 3 };
  const recipe = {
    crop, spots: [{ x: .65, y: .43, src_x: .28, src_y: .42, radius: .03 }],
    masks: [{ opacity: 85, components: [
      { shape: { Radial: { cx: .45, cy: .55, rx: .32, ry: .27, angle_deg: 19 } } },
      { op: 'Intersect', shape: { Linear: { x0: .3, y0: 0, x1: .77, y1: 1 } } },
    ], adjustments: { exposure_ev: .4 } }],
  };
  const r = json(recipe), c = json(crop);
  const x = .43, y = .49, radius = .031;
  const spot = retry((...out) => e.soret_suggest_spot_source(...proxy, ...r, x, y, radius, ...out));
  close(spot, await (await post('spot-source', { recipe, x, y, radius })).json());
  for (const mask_index of [undefined, 0, 1]) {
    const color = retry((...out) => e.soret_color_pick(...proxy, ...r, x, y, mask_index ?? -1, ...out));
    close(color, await (await post('color-pick', { recipe, x, y, mask_index })).json(), .01);
  }
  for (const to_source of [true, false]) {
    const point = retry((...out) => e.soret_map_coords(...c, meta.width, meta.height, x, y, +to_source, ...out));
    close(point, await (await post('map-coords', { crop, x, y, to_source })).json());
  }
  const small = alloc(4);
  assert.equal(e.soret_mask_overlay_rgba(...proxy, ...r, 0, ...small, ...scratch), -2);
  const n = required(small), m = required(scratch);
  assert.ok(n > 0 && n <= 4 * 1200 * 1200 && m > 4 && m < 512);
  const rgba = alloc(n), info = alloc(m);
  assert.equal(e.soret_mask_overlay_rgba(...proxy, ...r, 0, ...rgba, ...info), n);
  const res = await post('mask-overlay', { recipe, mask_index: 0, max_edge: 1200 });
  assert.equal(res.headers.get('content-type'), 'image/png');
  checkPng(Buffer.from(await res.arrayBuffer()), parse(info, m - 1), bytes(rgba));

  const truncated = [proxy[0], size - 1], bad = input(Uint8Array.of(123));
  for (const [p, edits] of [[truncated, r], [proxy, bad]]) {
    assert.equal(e.soret_mask_overlay_rgba(...p, ...edits, 0, ...rgba, ...info), -1);
    assert.equal(e.soret_color_pick(...p, ...edits, x, y, -1, ...scratch), -1);
    assert.equal(e.soret_suggest_spot_source(...p, ...edits, x, y, radius, ...scratch), -1);
  }
  assert.equal(e.soret_mask_overlay_rgba(...proxy, ...r, 1, ...rgba, ...info), -1);
  assert.equal(e.soret_map_coords(...bad, 32, 24, x, y, 1, ...scratch), -1);
  assert.equal(e.soret_map_coords(...c, 32, 24, x, NaN, 0, ...scratch), -1);
  assert.equal(e.soret_color_pick(...proxy, ...r, NaN, y, -1, ...scratch), -1);
  assert.equal(e.soret_suggest_spot_source(...proxy, ...r, x, y, NaN, ...scratch), -1);
  for (const buf of [storage, scratch, r, c, small, rgba, info, bad]) e.blood_free(...buf);
  console.log('PASS', name, 'local edit ABI, retries, errors and HTTP parity');
}
try {
  await start();
  await check('local.png', png(137));
  const dir = process.env.SORET_RAWS_DIR;
  if (dir) {
    const raw = (await readdir(dir)).find(name => /\.arw$/i.test(name));
    await check(raw, await readFile(join(dir, raw)));
  }
} finally {
  await stop();
  await rm(temp, { recursive: true, force: true });
}
