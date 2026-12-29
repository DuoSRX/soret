// Compare the built Wasm ABI with the HTTP fallback on identical proxy data.
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { catalog, png } from '../../../web/tests/fixture.mjs';

const { temp, base, start, stop } = await catalog();
const { exports: e } = (await WebAssembly.instantiate(await readFile('web/soret.wasm'))).instance;
e.__wasm_call_ctors?.();
const alloc = n => [e.blood_alloc(n, 16) >>> 0, n];
const bytes = args => new Uint8Array(e.memory.buffer, ...args);
const proxy = alloc(16 + 1200 * 1200 * 12);
const output = alloc(512);
async function check(name, data) {
  const response = await fetch(base + '/api/upload?filename=' + encodeURIComponent(name), {
    method: 'POST', headers: { 'X-Soret-Client': '1' }, body: data,
  });
  assert.equal(response.status, 200);
  const url = base + '/api/photos/' + (await response.json()).meta.id;
  const source = new Uint8Array(await (await fetch(url + '/smart-preview')).arrayBuffer());
  const input = alloc(source.length);
  bytes(input).set(source);
  const size = e.soret_prepare_proxy(...input, 1200, ...proxy, ...output);
  assert.ok(size > 0);
  e.blood_free(...input);
  let count = 0;
  for (const crop of [{}, { turns: 1, flip_v: true, left: .2, angle_deg: 7, horizontal: 22, distortion: 10 }]) {
    const recipe = { crop, wb: { temp: 40 } };
    const buf = new TextEncoder().encode(JSON.stringify(recipe));
    const json = alloc(buf.length);
    bytes(json).set(buf);
    for (const [x, y] of [[.5, .5], [.25, .75], [.75, .25]]) {
      const res = await fetch(url + '/wb-pick', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipe, x, y }),
      });
      const n = e.soret_wb_eyedropper(proxy[0], size, ...json, x, y, ...output);
      if (n === -1) {
        assert.equal(res.status, 400);
        continue;
      }
      assert.ok(n > 0 && bytes(output)[n] === 0);
      assert.equal(res.status, 200);
      const wasm = JSON.parse(new TextDecoder().decode(bytes(output).subarray(0, n)));
      const native = await res.json();
      for (const k of ['temp', 'tint']) {
        assert.ok(Math.abs(wasm[k] - native[k]) < .01, JSON.stringify({ name, x, y, wasm, native }));
      }
      count++;
    }
    e.blood_free(...json);
  }
  assert.ok(count > 0);
  console.log('PASS', name, count, 'WB picks agree across Wasm and HTTP');
}
try {
  await start();
  await check('test.png', png(107));
  const dir = process.env.SORET_RAWS_DIR;
  if (dir) {
    const raw = (await readdir(dir)).find(name => /\.arw$/i.test(name));
    await check(raw, await readFile(join(dir, raw)));
  }
} finally {
  e.blood_free(...proxy);
  e.blood_free(...output);
  await stop();
  await rm(temp, { recursive: true, force: true });
}
