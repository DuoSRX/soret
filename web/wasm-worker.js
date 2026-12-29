// One worker owns one photo. Keep only the SPRX allocation between calls.
// Allocations and Wasm calls can grow memory and invalidate every JS view.
const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const EDGE = 1200;
let wasm, proxy, pixels;

async function load() {
  const response = await fetch('/soret.wasm');
  if (!response.ok) throw new Error('Wasm unavailable');
  const { instance } = response.headers.get('content-type')?.split(';')[0] === 'application/wasm'
    ? await WebAssembly.instantiateStreaming(response)
    : await WebAssembly.instantiate(await response.arrayBuffer());
  const e = instance.exports;
  e.__wasm_call_ctors?.();
  if (e.soret_wasm_version() !== 1) throw new Error('Unsupported Soret Wasm ABI');
  return e;
}

function allocate(n) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 0x7fffffff) throw new RangeError('Invalid buffer size');
  const address = wasm.blood_alloc(n, 16) >>> 0;
  if (!address) throw new RangeError('Wasm allocation failed');
  return [address, n];
}

function call(fn, input, size, prepare) {
  const src = allocate(input.length);
  try {
    new Uint8Array(wasm.memory.buffer, ...src).set(input);
    let metaSize = 16384;
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = allocate(size);
      let meta;
      try {
        meta = allocate(metaSize);
        const args = prepare ? [...src, EDGE] : [...proxy, ...src];
        const n = fn(...args, ...out, ...meta);
        const memory = wasm.memory.buffer;
        if (n === -2) {
          const view = new DataView(memory);
          size = view.getUint32(out[0], true);
          metaSize = view.getUint32(meta[0], true);
          continue;
        }
        if (n <= 0 || n > size) throw new Error('Wasm rejected the image or recipe');
        const json = new Uint8Array(memory, ...meta);
        const end = json.indexOf(0);
        if (end < 0) throw new Error('Missing metadata terminator');
        const data = JSON.parse(decoder.decode(json.subarray(0, end)));
        const count = data.width * data.height;
        if (!count || n !== (prepare ? 16 + count * 12 : count * 4)) throw new Error('Invalid raster size');
        if (prepare) {
          proxy = out;
          pixels = count;
          return data;
        }
        // Transfer an owned copy. The Wasm heap stays in the worker.
        data.rgba = new Uint8ClampedArray(memory, out[0], n).slice();
        return data;
      } finally {
        if (meta) wasm.blood_free(...meta);
        if (proxy !== out) wasm.blood_free(...out);
      }
    }
    throw new RangeError('Wasm output size changed during retry');
  } finally {
    wasm.blood_free(...src);
  }
}

async function prepare(url) {
  const [engine, response] = await Promise.all([load(), fetch(url)]);
  if (!response.ok) throw new Error('Preview unavailable');
  wasm = engine;
  const bytes = new Uint8Array(await response.arrayBuffer());
  const data = call(wasm.soret_prepare_proxy, bytes, 16 + EDGE * EDGE * 12, true);
  // Keep the allocation's capacity for its lifetime, but pass the exact length.
  proxy[1] = 16 + pixels * 12;
  return data;
}

function meter(recipe, mode, x, y) {
  const bytes = utf8.encode(JSON.stringify(recipe));
  const src = allocate(bytes.length);
  try {
    new Uint8Array(wasm.memory.buffer, ...src).set(bytes);
    let capacity = bytes.length + 4096;
    for (let i = 0; i < 2; i++) {
      const out = allocate(capacity);
      try {
        const n = mode === 'pick' ? wasm.soret_wb_eyedropper(...proxy, ...src, x, y, ...out)
          : wasm.soret_auto_proxy(...proxy, ...src, mode === 'tone' ? 1 : 2, ...out);
        // A clipped patch is a normal result. Keep the proxy for another try.
        if (mode === 'pick' && n === -1) return { unusable: true };
        if (n === -2) { capacity = new DataView(wasm.memory.buffer).getUint32(out[0], true); continue; }
        if (n <= 0 || n > capacity) throw new Error('Auto failed');
        return JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, out[0], n)));
      } finally { wasm.blood_free(...out); }
    }
    throw new Error('Auto output too large');
  } finally { wasm.blood_free(...src); }
}

self.onmessage = async ({ data: { token, url, recipe, mode, x, y } }) => {
  try {
    const result = url ? await prepare(url) : mode ? meter(recipe, mode, x, y)
      : call(wasm.soret_develop_proxy_rgba, utf8.encode(JSON.stringify(recipe)), pixels * 4, false);
    self.postMessage({ token, result }, result.rgba ? [result.rgba.buffer] : []);
  } catch (error) {
    self.postMessage({ token, error: error.message });
  }
};
