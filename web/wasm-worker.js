// One worker owns one photo. Keep packed SPRX for pickers and a decoded session for edits.
// Allocations and Wasm calls can grow memory and invalidate every JS view.
const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const EDGE = 1200;
let wasm, proxy, proxyCapacity, pixels, handle;

async function load() {
  const response = await fetch('/soret.wasm');
  if (!response.ok) throw new Error('Wasm unavailable');
  const { instance } = response.headers.get('content-type')?.split(';')[0] === 'application/wasm'
    ? await WebAssembly.instantiateStreaming(response)
    : await WebAssembly.instantiate(await response.arrayBuffer());
  const e = instance.exports;
  e.__wasm_call_ctors?.();
  if (e.soret_wasm_version() !== 1 || e.session_version?.() !== 1) throw new Error('Unsupported Soret Wasm ABI');
  return e;
}

function recoverableError(message) {
  return Object.assign(new Error(message), { recoverable: true });
}

function getEngine() {
  return enginePromise ??= load().catch(error => {
    enginePromise = undefined;
    throw error;
  });
}

function allocate(n) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 0x7fffffff) throw new RangeError('Invalid buffer size');
  const address = wasm.blood_alloc(n, 16) >>> 0;
  if (!address) throw new RangeError('Wasm allocation failed');
  return [address, n];
}

function call(fn, input, size, prepare, extra = [], source = proxy, recoverable = false) {
  const src = allocate(input.length);
  try {
    new Uint8Array(wasm.memory.buffer, ...src).set(input);
    let metaSize = 16384;
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = allocate(size);
      let meta;
      try {
        meta = allocate(metaSize);
        const args = prepare ? [...src, EDGE] : [...source, ...src, ...extra];
        const n = fn(...args, ...out, ...meta);
        const memory = wasm.memory.buffer;
        if (n === -2) {
          const view = new DataView(memory);
          size = view.getUint32(out[0], true);
          metaSize = view.getUint32(meta[0], true);
          continue;
        }
        if (recoverable && n === -1) throw recoverableError('Wasm rejected the image or recipe');
        if (n <= 0 || n > size) throw new Error('Wasm rejected the image or recipe');
        const json = new Uint8Array(memory, ...meta);
        const end = json.indexOf(0);
        if (end < 0) throw new Error('Missing metadata terminator');
        const data = JSON.parse(decoder.decode(json.subarray(0, end)));
        const count = data.width * data.height;
        if (!count || n !== (prepare ? 16 + count * 12 : count * 4)) throw new Error('Invalid raster size');
        if (prepare) {
          handle = wasm.session_open(out[0], n);
          if (!handle) throw new Error('Invalid SPRX session');
          proxyCapacity = out;
          proxy = [out[0], n];
          pixels = count;
          return data;
        }
        // Transfer an owned copy. The Wasm heap stays in the worker.
        data.rgba = new Uint8ClampedArray(memory, out[0], n).slice();
        return data;
      } finally {
        if (meta) wasm.blood_free(...meta);
        if (proxyCapacity !== out) wasm.blood_free(...out);
      }
    }
    throw new RangeError('Wasm output size changed during retry');
  } finally {
    wasm.blood_free(...src);
  }
}

function closePhoto() {
  if (handle) wasm.session_close(handle);
  if (proxyCapacity) wasm.blood_free(...proxyCapacity);
  handle = proxy = proxyCapacity = pixels = undefined;
}

let generation = 0, preparePromise;
function prepare(url) {
  const ticket = ++generation;
  closePhoto();
  const task = (async () => {
    const [engine, response] = await Promise.all([getEngine(), fetch(url)]);
    if (!response.ok) throw new Error('Preview unavailable');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (ticket !== generation) throw new Error('Photo changed');
    wasm = engine;
    return call(wasm.soret_prepare_proxy, bytes, 16 + EDGE * EDGE * 12, true);
  })();
  preparePromise = task;
  task.finally(() => { if (preparePromise === task) preparePromise = undefined; }).catch(() => {});
  return task;
}

function jsonResult(input, fn, args, pick = false, map = false) {
  const bytes = utf8.encode(JSON.stringify(input));
  const src = allocate(bytes.length);
  try {
    new Uint8Array(wasm.memory.buffer, ...src).set(bytes);
    let capacity = bytes.length + 4096;
    for (let i = 0; i < 2; i++) {
      const out = allocate(capacity);
      try {
        const n = fn(...(map ? [] : proxy), ...src, ...args, ...out);
        // A clipped patch is a normal result. Keep the proxy for another try.
        if (pick && n === -1) return { unusable: true };
        if (n === -2) { capacity = new DataView(wasm.memory.buffer).getUint32(out[0], true); continue; }
        if (n === -1) throw recoverableError('Wasm rejected the request');
        if (n <= 0 || n > capacity) throw new Error('Wasm rejected the request');
        return JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, out[0], n)));
      } finally { wasm.blood_free(...out); }
    }
    throw new Error('Wasm output too large');
  } finally { wasm.blood_free(...src); }
}

let enginePromise;

async function run({ url, recipe, mode, x, y, radius, maskIndex, crop, srcW, srcH, toSource }) {
  if (url) return prepare(url);
  if (mode === 'map') {
    // The coordinate worker has no image and never waits behind a raster render.
    wasm ??= await getEngine();
    return jsonResult(crop, wasm.soret_map_coords, [srcW, srcH, x, y, +toSource], false, true);
  }
  if (preparePromise) await preparePromise.catch(() => {});
  if (!wasm || !proxy || !handle) throw new Error('Photo not ready');
  if (mode === 'spot') return jsonResult(recipe, wasm.soret_suggest_spot_source, [x, y, radius]);
  if (mode === 'color') return jsonResult(recipe, wasm.soret_color_pick, [x, y, maskIndex ?? -1]);
  if (mode === 'pick') return jsonResult(recipe, wasm.soret_wb_eyedropper, [x, y], true);
  if (mode === 'tone' || mode === 'wb') return jsonResult(recipe, wasm.soret_auto_proxy, [mode === 'tone' ? 1 : 2]);
  const bytes = utf8.encode(JSON.stringify(recipe));
  return mode === 'overlay'
    ? call(wasm.soret_mask_overlay_rgba, bytes, pixels * 4, false, [maskIndex], proxy, true)
    : call(wasm.session_develop, bytes, pixels * 4, false, [], [handle]);
}

self.onmessage = async ({ data }) => {
  const { token } = data;
  try {
    const result = await run(data);
    self.postMessage({ token, result }, result?.rgba ? [result.rgba.buffer] : []);
  } catch (error) {
    self.postMessage({ token, error: error.message, recoverable: Boolean(error.recoverable) });
  }
};
