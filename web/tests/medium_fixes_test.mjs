// Standalone unit tests for Medium-Severity web/ fixes (run with: node web/tests/medium_fixes_test.mjs).
import assert from 'node:assert/strict';
import { clippingPixels, wheelRGB } from '../darkroom.js';
import { histogramFromPixels, jpegHistogram } from '../histogram.js';
import { Outbox } from '../outbox.js';

function makeStorage() {
  const map = new Map();
  return {
    map,
    keys: () => [...map.keys()],
    proxy: new Proxy(Object.create(null), {
      get(_, prop) {
        if (prop === 'getItem') return k => (map.has(k) ? map.get(k) : null);
        if (prop === 'setItem') return (k, v) => { map.set(k, String(v)); };
        if (prop === 'removeItem') return k => { map.delete(k); };
        if (prop === 'clear') return () => map.clear();
        return map.get(String(prop));
      },
      ownKeys() { return [...map.keys()]; },
      getOwnPropertyDescriptor(_, prop) {
        return map.has(String(prop)) ? { enumerable: true, configurable: true, value: map.get(String(prop)) } : undefined;
      },
    }),
  };
}

function makeClassList() {
  const set = new Set();
  return {
    add: (...xs) => xs.forEach(x => set.add(x)),
    remove: (...xs) => xs.forEach(x => set.delete(x)),
    toggle: (x, force) => {
      const on = force !== undefined ? !!force : !set.has(x);
      if (on) set.add(x); else set.delete(x);
      return on;
    },
    contains: x => set.has(x),
  };
}

function makeElement(tag = 'div', id = '', registry = new Map()) {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const getEl = sel => {
    if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
    return registry.get(sel);
  };
  let ctxSpy = null;
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    open: false,
    inert: false,
    value: '',
    valueAsNumber: 0,
    checked: false,
    textContent: '',
    innerHTML: '',
    className: '',
    title: '',
    selectedIndex: 0,
    scrollTop: 0,
    clientWidth: 1000,
    clientHeight: 600,
    width: 0,
    height: 0,
    style: new Proxy({}, { set: (t, k, v) => { t[k] = v; return true; }, get: (t, k) => t[k] ?? '' }),
    dataset: {},
    classList: makeClassList(),
    children,
    options: children,
    get firstElementChild() { return children[0] || getEl(id + ' :first-child'); },
    get lastElementChild() { return children.at(-1) || null; },
    get content() { return getEl(id + ' :content'); },
    isConnected: true,
    nextElementSibling: null,
    add(node) { children.push(node); },
    append(...nodes) { children.push(...nodes); },
    prepend(...nodes) { children.unshift(...nodes); },
    before() {},
    after() {},
    cloneNode() { return makeElement(tag, id, registry); },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    insertBefore(node) { children.push(node); return node; },
    insertAdjacentHTML() {},
    remove() {},
    focus() {},
    blur() {},
    select() {},
    click() { this.onclick?.({ preventDefault() {}, target: this }); },
    reset() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    contains() { return false; },
    matches() { return false; },
    closest() { return null; },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600 }),
    _setCtx(ctx) { ctxSpy = ctx; },
    getContext() {
      if (ctxSpy) return ctxSpy;
      return new Proxy({}, {
        get: (_, p) => (p === 'createImageData' ? (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) : () => {}),
      });
    },
    querySelector(sel) { return getEl(id + ' ' + sel); },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };
  return el;
}

// 1. Test wasm-worker.js: enginePromise recovery, preparePromise ordering,
//    'Photo not ready', and recoverable vs fatal Wasm rejections.
async function testWasmWorker() {
  const prevSelf = globalThis.self;
  const prevFetch = globalThis.fetch;
  const prevInstantiate = WebAssembly.instantiate;
  const prevInstantiateStreaming = WebAssembly.instantiateStreaming;

  const posted = [];
  const waiters = new Map();
  globalThis.self = {
    postMessage(msg) {
      posted.push(msg);
      const resolve = waiters.get(msg.token);
      if (resolve) {
        waiters.delete(msg.token);
        resolve(msg);
      }
    },
  };

  const memory = new WebAssembly.Memory({ initial: 320 });
  let nextAddr = 64;
  const alloc = n => {
    if (nextAddr + n > memory.buffer.byteLength) nextAddr = 64;
    const addr = nextAddr;
    nextAddr = (nextAddr + n + 15) & ~15;
    return addr;
  };
  const writeBytes = (addr, bytes) => new Uint8Array(memory.buffer, addr, bytes.length).set(bytes);
  const enc = new TextEncoder();

  const behavior = {
    spotReturn: 0,
    colorReturn: 0,
    overlayReturn: 0,
    pickReturn: 0,
    autoReturn: 0,
    mapReturn: 0,
    developReturn: 0,
  };

  const fakeExports = {
    memory,
    soret_wasm_version: () => 1,
    session_version: () => 1,
    blood_alloc: n => alloc(n),
    blood_free: () => {},
    session_open: () => 42,
    session_close: () => 0,
    soret_prepare_proxy: (_src, _len, _edge, outPtr, _outLen, metaPtr) => {
      const meta = enc.encode(JSON.stringify({ width: 2, height: 2, hdr: false }) + '\0');
      writeBytes(metaPtr, meta);
      return 16 + 4 * 12;
    },
    soret_suggest_spot_source: (_p, _pl, _s, _sl, _x, _y, _r, outPtr) => {
      if (behavior.spotReturn < 0) return behavior.spotReturn;
      const b = enc.encode(JSON.stringify({ src_x: 0.2, src_y: 0.3 }));
      writeBytes(outPtr, b);
      return b.length;
    },
    soret_color_pick: (_p, _pl, _s, _sl, _x, _y, _m, outPtr) => {
      if (behavior.colorReturn < 0) return behavior.colorReturn;
      const b = enc.encode(JSON.stringify({ hue_deg: 120, chroma: 0.1 }));
      writeBytes(outPtr, b);
      return b.length;
    },
    soret_wb_eyedropper: (_p, _pl, _s, _sl, _x, _y, outPtr) => {
      if (behavior.pickReturn < 0) return behavior.pickReturn;
      const b = enc.encode(JSON.stringify({ temp: 5, tint: 1 }));
      writeBytes(outPtr, b);
      return b.length;
    },
    soret_auto_proxy: (_p, _pl, _s, _sl, _mode, outPtr) => {
      if (behavior.autoReturn < 0) return behavior.autoReturn;
      const b = enc.encode(JSON.stringify({ version: 1 }));
      writeBytes(outPtr, b);
      return b.length;
    },
    soret_map_coords: (_s, _sl, _w, _h, _x, _y, _toSrc, outPtr) => {
      if (behavior.mapReturn < 0) return behavior.mapReturn;
      const b = enc.encode(JSON.stringify({ x: 0.5, y: 0.5 }));
      writeBytes(outPtr, b);
      return b.length;
    },
    soret_mask_overlay_rgba: (_p, _pl, _s, _sl, _mask, outPtr, _outLen, metaPtr) => {
      if (behavior.overlayReturn < 0) return behavior.overlayReturn;
      const meta = enc.encode(JSON.stringify({ width: 2, height: 2 }) + '\0');
      writeBytes(metaPtr, meta);
      return 16;
    },
    session_develop: (_h, _s, _sl, outPtr, _outLen, metaPtr) => {
      if (behavior.developReturn < 0) return behavior.developReturn;
      const meta = enc.encode(JSON.stringify({ width: 2, height: 2 }) + '\0');
      writeBytes(metaPtr, meta);
      return 16;
    },
  };

  let wasmAttempts = 0;
  let releasePreview;
  globalThis.fetch = async url => {
    if (url === '/soret.wasm') {
      wasmAttempts++;
      if (wasmAttempts === 1) return new Response(null, { status: 503 });
      return new Response(new Uint8Array([0, 97, 115, 109]), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    }
    if (url === '/delayed-preview') {
      await new Promise(resolve => { releasePreview = resolve; });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }
    return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeExports } });
  WebAssembly.instantiateStreaming = async () => ({ instance: { exports: fakeExports } });

  try {
    await import('../wasm-worker.js');
    const send = data => new Promise(resolve => {
      waiters.set(data.token, resolve);
      globalThis.self.onmessage({ data });
    });

    // 1a. Image command before prepare -> clean 'Photo not ready' error (not TypeError).
    const beforePrepare = await send({ token: 1, mode: 'spot', recipe: {}, x: 0.5, y: 0.5, radius: 0.05 });
    assert.equal(beforePrepare.error, 'Photo not ready');

    // 1b. First load() fails transiently (503) -> enginePromise is cleared so retry succeeds.
    const mapFail = await send({ token: 2, mode: 'map', crop: {}, srcW: 100, srcH: 100, x: 0.5, y: 0.5, toSource: false });
    assert.equal(mapFail.error, 'Wasm unavailable');
    assert.equal(mapFail.recoverable, false);
    const mapOk = await send({ token: 3, mode: 'map', crop: {}, srcW: 100, srcH: 100, x: 0.5, y: 0.5, toSource: false });
    assert.deepEqual(mapOk.result, { x: 0.5, y: 0.5 });
    assert.equal(wasmAttempts, 2, 'failed enginePromise must be cleared and retried');

    // 1c. In-flight prepare is awaited by subsequent image-dependent commands.
    const prepPromise = send({ token: 4, url: '/delayed-preview' });
    const queuedSpot = send({ token: 5, mode: 'spot', recipe: {}, x: 0.5, y: 0.5, radius: 0.05 });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(releasePreview, 'preview fetch started');
    releasePreview();
    const [prepRes, spotRes] = await Promise.all([prepPromise, queuedSpot]);
    assert.equal(prepRes.result.width, 2);
    assert.deepEqual(spotRes.result, { src_x: 0.2, src_y: 0.3 });

    // 1d. Recoverable n === -1 rejections across spot, color, overlay, tone, wb, map, pick.
    behavior.spotReturn = -1;
    const rSpot = await send({ token: 6, mode: 'spot', recipe: {}, x: 0.5, y: 0.5, radius: 0.05 });
    assert.equal(rSpot.recoverable, true);
    behavior.spotReturn = 0;

    behavior.colorReturn = -1;
    const rColor = await send({ token: 7, mode: 'color', recipe: {}, x: 0.5, y: 0.5, maskIndex: 0 });
    assert.equal(rColor.recoverable, true);
    behavior.colorReturn = 0;

    behavior.overlayReturn = -1;
    const rOverlay = await send({ token: 8, mode: 'overlay', recipe: {}, maskIndex: 0 });
    assert.equal(rOverlay.recoverable, true);
    behavior.overlayReturn = 0;

    behavior.autoReturn = -1;
    const rTone = await send({ token: 9, mode: 'tone', recipe: {} });
    const rWb = await send({ token: 10, mode: 'wb', recipe: {} });
    assert.equal(rTone.recoverable, true);
    assert.equal(rWb.recoverable, true);
    behavior.autoReturn = 0;

    behavior.mapReturn = -1;
    const rMap = await send({ token: 11, mode: 'map', crop: {}, srcW: 100, srcH: 100, x: 0.5, y: 0.5, toSource: false });
    assert.equal(rMap.recoverable, true);
    behavior.mapReturn = 0;

    behavior.pickReturn = -1;
    const rPick = await send({ token: 12, mode: 'pick', recipe: {}, x: 0.5, y: 0.5 });
    assert.deepEqual(rPick.result, { unusable: true });
    behavior.pickReturn = 0;

    // 1e. Non-recoverable fatal develop error still sets recoverable: false.
    behavior.developReturn = -3;
    const rDev = await send({ token: 13, recipe: {} });
    assert.equal(rDev.recoverable, false);
    assert.ok(rDev.error);

    console.log('PASS wasm-worker.js: enginePromise retry, preparePromise await, Photo not ready, recoverable n=-1');
  } finally {
    globalThis.self = prevSelf;
    globalThis.fetch = prevFetch;
    WebAssembly.instantiate = prevInstantiate;
    WebAssembly.instantiateStreaming = prevInstantiateStreaming;
  }
}

// 2. Test wasm-client.js: recoverable error preserves live worker & concurrent requests,
//    and #geometry recreation is capped at 3 restarts.
async function testWasmClient() {
  const prevWorker = globalThis.Worker;
  const prevFetch = globalThis.fetch;

  const workers = [];
  class FakeWorker {
    terminated = false;
    messages = [];
    constructor() { workers.push(this); }
    postMessage(msg) { this.messages.push(msg); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage?.({ data }); }
  }
  globalThis.Worker = FakeWorker;

  const httpCalls = [];
  globalThis.fetch = async url => {
    httpCalls.push(url);
    if (url.includes('/spot-source')) return Response.json({ src_x: 0.9, src_y: 0.8 });
    if (url.includes('/map-coords')) return Response.json({ x: 0.1, y: 0.2 });
    return Response.json({});
  };

  try {
    const { LocalDeveloper } = await import('../wasm-client.js');
    const dev = new LocalDeveloper({ id: 'a'.repeat(64) });
    assert.equal(workers.length, 1);
    const imgWorker = workers[0];

    // Complete initial prepare.
    const initToken = imgWorker.messages[0].token;
    imgWorker.reply({ token: initToken, result: { width: 1200, height: 800, hdr: false } });
    assert.deepEqual(await dev.ready, { width: 1200, height: 800, hdr: false });

    // Send two concurrent requests to #image: first fails recoverably, second succeeds!
    const pSpot = dev.suggestSpotSource({}, 0.5, 0.5, 0.05);
    const pColor = dev.pickColorRange({}, 0.5, 0.5, 0);
    const spotToken = imgWorker.messages[1].token;
    const colorToken = imgWorker.messages[2].token;

    imgWorker.reply({ token: spotToken, error: 'Wasm rejected the request', recoverable: true });
    assert.equal(imgWorker.terminated, false, 'recoverable error must NOT terminate worker');

    imgWorker.reply({ token: colorToken, result: { hue_deg: 45, chroma: 0.2 } });
    assert.deepEqual(await pSpot, { src_x: 0.9, src_y: 0.8 }, 'recoverable error falls back to server');
    assert.deepEqual(await pColor, { hue_deg: 45, chroma: 0.2 }, 'sibling request still completes on live worker');
    assert.equal(imgWorker.terminated, false);

    // #geometry creation + up to 3 recreations after fatal death.
    for (let i = 0; i < 6; i++) {
      const pMap = dev.mapCoords({}, 1000, 800, 0.5, 0.5, false);
      const geo = workers.at(-1);
      if (i < 4) {
        assert.equal(workers.length, 2 + i, `geometry worker spawn #${i}`);
        assert.equal(geo.terminated, false);
        const tok = geo.messages.at(-1).token;
        // Fatal (non-recoverable) error kills this #geometry worker.
        geo.reply({ token: tok, error: 'Fatal crash', recoverable: false });
        assert.equal(geo.terminated, true);
      } else {
        // After 1 initial + 3 recreations = 4 geometry workers (5 total with #image), no more spawns!
        assert.equal(workers.length, 5, 'geometry recreations must be capped at 3');
      }
      assert.deepEqual(await pMap, { x: 0.1, y: 0.2 });
    }

    dev.close();
    assert.equal(imgWorker.terminated, true);
    console.log('PASS wasm-client.js: recoverable error preserves live worker & #geometry recreation capped at 3');
  } finally {
    globalThis.Worker = prevWorker;
    globalThis.fetch = prevFetch;
  }
}

// 3. Test local-tools.js: inverting a pending Brush after normal Add stroke does NOT lock user out,
//    while painting an inverted or Intersect stroke STILL triggers needsBrushOperation.
async function testPendingBrushInvert() {
  const prevDoc = globalThis.document;
  const registry = new Map();
  globalThis.document = {
    querySelector: sel => {
      if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
      return registry.get(sel);
    },
    querySelectorAll: () => [],
    createElement: tag => makeElement(tag, '', registry),
  };

  try {
    const { LocalTools } = await import('../local-tools.js');
    const { component, newMask } = await import('../local-edits.js');

    const mask = newMask('Brush 1');
    const stroke1 = component('Brush', 'Add', { radius: 0.05, feather: 50, flow: 100, points: [{ x: 0.2, y: 0.2 }] });
    mask.components.push(stroke1);

    const tools = Object.create(LocalTools.prototype);
    tools.brush = { radius: 0.05, feather: 50, flow: 100 };
    tools.dev = { recipe: { spots: [], masks: [mask] }, meta: { width: 1000, height: 800 } };
    tools.maskIndex = 0;

    // Armed pending brush after normal Add stroke.
    tools.armBrush(0);
    assert.equal(tools.needsBrushOperation, false);

    // User clicks Invert on the fresh pendingBrush -> must STILL be paintable!
    tools.pendingBrush.invert = true;
    assert.equal(tools.needsBrushOperation, false, 'inverting pendingBrush after normal Add must NOT lock user out');

    // User paints that inverted stroke -> saved previous component now has invert: true.
    const stroke2 = component('Brush', 'Add', { radius: 0.05, feather: 50, flow: 100, points: [{ x: 0.4, y: 0.4 }] });
    stroke2.invert = true;
    mask.components.push(stroke2);
    tools.armBrush(1);
    assert.equal(tools.needsBrushOperation, true, 'after painting an inverted stroke, needsBrushOperation must trigger');

    // User chooses a new brush operation (+ Add) -> componentIndex becomes -1 -> unlocked.
    tools.armBrush(-1, 'Add');
    assert.equal(tools.needsBrushOperation, false, 'new Add operation must unlock painting');

    // User paints an Intersect stroke -> saved previous component has op === Intersect.
    const stroke3 = component('Brush', 'Intersect', { radius: 0.05, feather: 50, flow: 100, points: [{ x: 0.6, y: 0.6 }] });
    mask.components.push(stroke3);
    tools.armBrush(2);
    assert.equal(tools.needsBrushOperation, true, 'after painting an Intersect stroke, needsBrushOperation must trigger');

    console.log('PASS local-tools.js: pendingBrush invert unlocked; saved inverted/Intersect still guarded');
  } finally {
    globalThis.document = prevDoc;
  }
}

// 4. Test outbox.js: stale-epoch localStorage pruning with pruneStale option and method.
async function testOutboxPruneStaleEpochs() {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = makeStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store.proxy });

  try {
    const mkOp = (id, photo) => JSON.stringify({ op_id: id, photo_id: photo, timestamp_ms: 1, kind: { SetRating: { 0: 4 } } });
    store.proxy.setItem('soret.outbox.epoch-old.op1', mkOp('op1', 'p1'));
    store.proxy.setItem('soret.outbox.epoch-older.op2', mkOp('op2', 'p2'));
    store.proxy.setItem('soret.outbox.epoch-cur.op3', mkOp('op3', 'p3'));
    store.proxy.setItem('soret.advance', 'true');
    store.proxy.setItem('soret.presets.v1', '[]');

    // Default constructor preserves other epochs (isolation).
    const isolated = new Outbox('epoch-cur', { status() {}, settled() {} });
    assert.equal(isolated.pending('p3').length, 1);
    assert.equal(store.keys().filter(k => k.startsWith('soret.outbox.epoch-old')).length, 2);
    isolated.close();

    // With { pruneStale: true }, stale epoch keys are removed while current epoch & app keys remain.
    const pruning = new Outbox('epoch-cur', { status() {}, settled() {} }, { pruneStale: true });
    assert.equal(pruning.pending('p3').length, 1);
    assert.deepEqual(store.keys().sort(), ['soret.advance', 'soret.outbox.epoch-cur.op3', 'soret.presets.v1']);
    pruning.close();

    console.log('PASS outbox.js: stale-epoch pruning preserves current epoch and non-outbox keys');
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete globalThis.localStorage;
  }
}

// 5. Test grid.js: Ctrl/Cmd-unselecting a photo preserves marked photos on evicted pages.
async function testGridEvictedMarks() {
  const prevRAF = globalThis.requestAnimationFrame;
  const prevResizeObserver = globalThis.ResizeObserver;
  const prevComputed = globalThis.getComputedStyle;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' });

  try {
    const { PhotoGrid } = await import('../grid.js');
    const root = makeElement('div', 'grid');
    root.append(makeElement('div', 'canvas'));
    let selectionCalls = 0;
    const grid = new PhotoGrid(root, {
      selection() { selectionCalls++; },
      count() {},
      overlay() {},
      stats() {},
      error() {},
      expand() {},
      open() {},
    });

    const p0 = { id: 'photo-0', filename: '0.jpg' };
    const p1 = { id: 'photo-1', filename: '1.jpg' };
    grid.total = 500;
    grid.pages.set(0, { items: [p0, p1], offset: 0, seq: 1 });
    grid.selected = p0;
    grid.index = 0;
    // Mark one loaded photo and two photos on evicted pages.
    grid.marked = new Set(['photo-0', 'evicted-page-1', 'evicted-page-2']);

    selectionCalls = 0;
    await grid.mark(0, p0, false);
    assert.deepEqual([...grid.marked].sort(), ['evicted-page-1', 'evicted-page-2'],
      'Ctrl-unselecting a loaded photo must NOT wipe out marks on evicted pages');
    assert.equal(selectionCalls, 1, 'selection callback must be notified');

    // Unselecting the final marked photo still clears marks cleanly.
    grid.marked = new Set(['photo-0']);
    await grid.mark(0, p0, false);
    assert.equal(grid.marked.size, 0);

    console.log('PASS grid.js: Ctrl-unselect preserves marked photos on evicted pages');
  } finally {
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.ResizeObserver = prevResizeObserver;
    globalThis.getComputedStyle = prevComputed;
  }
}

// 6. Test develop.js & darkroom.js: deferred color wheel & exact wheelRGB output.
async function testDeferredWheel() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevOption = globalThis.Option;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  const registry = new Map();
  let createImageDataCalls = 0;
  let putImageDataCalls = 0;
  let lastImageData = null;

  globalThis.window = { addEventListener() {} };
  globalThis.Option = function Option(text) { return makeElement('option', text, registry); };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: makeStorage().proxy });
  globalThis.document = {
    querySelector: sel => {
      if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
      return registry.get(sel);
    },
    querySelectorAll: () => [],
    createElement: tag => {
      const el = makeElement(tag, '', registry);
      if (tag === 'canvas') {
        el._setCtx({
          createImageData(w, h) {
            createImageDataCalls++;
            lastImageData = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
            return lastImageData;
          },
          putImageData() { putImageDataCalls++; },
          clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
        });
      }
      return el;
    },
  };

  try {
    const { Develop } = await import('../develop.js');
    const root = makeElement('section', 'develop', registry);
    root.hidden = true;
    const dev = new Develop(root, {
      preview() {}, commit() {}, notify() {}, finished() {}, crop() {},
      undo() {}, auto() {}, pick() {}, clip() {}, settings() {}, exportCurrent() {},
    });

    assert.equal(createImageDataCalls, 0, 'new Develop() must NOT rasterize the 300x300 wheel at page load');
    assert.equal(putImageDataCalls, 0);

    // Opening Develop triggers lazy rasterization once.
    root.hidden = false;
    dev.show();
    assert.equal(createImageDataCalls, 1, 'show() rasterizes wheel on first open');
    assert.equal(putImageDataCalls, 1);

    // Subsequent show() calls do not re-rasterize.
    dev.show();
    assert.equal(createImageDataCalls, 1);
    assert.equal(putImageDataCalls, 1);

    // Verify wheelRGB direct-write matches array return value.
    for (const [u, v] of [[0, 0], [0.5, 0], [0, -0.5], [-0.4, 0.4]]) {
      const arr = wheelRGB(u, v);
      const buf = new Uint8ClampedArray(8);
      wheelRGB(u, v, buf, 4);
      assert.deepEqual([...buf.subarray(4, 8)], [...arr, 255]);
    }
    // Spot-check center pixel in rendered 300x300 wheel.
    const center = 4 * (300 * 150 + 150);
    const expectedCenter = [...wheelRGB((150 - 149.5) / 150, (150 - 149.5) / 150), 255];
    assert.deepEqual([...lastImageData.data.subarray(center, center + 4)], expectedCenter);

    console.log('PASS develop.js & darkroom.js: deferred color wheel & allocation-free wheelRGB');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Option = prevOption;
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete globalThis.localStorage;
  }
}

// 7. Test histogram.js & loupe.js: single-pass clipping + zero WASM readback + endCrop/cropUI fixes.
async function testClippingAndCrop() {
  // 7a. histogramFromPixels single-pass matches clippingPixels + exact bin counts.
  const source = new Uint8ClampedArray([
    255, 10, 20, 255,   // highlight clipped -> red
    0, 50, 60, 255,     // shadow clipped -> blue
    255, 0, 128, 255,   // both clipped -> red overlay, increments both counters
    100, 150, 200, 255, // normal -> transparent
  ]);
  const singlePass = source.slice();
  const h = histogramFromPixels(singlePass, true);
  const expectedClip = clippingPixels(source.slice());
  assert.deepEqual(singlePass, expectedClip, 'single-pass clipping output must match clippingPixels');
  assert.equal(h.clipped_highlights, 2);
  assert.equal(h.clipped_shadows, 2);
  assert.equal(h.r[255], 2);
  assert.equal(h.r[0], 1);
  assert.equal(h.r[100], 1);

  // 7b. jpegHistogram with clipTarget reads back ONCE and writes clipping directly.
  let drawCalls = 0, readCalls = 0, putCalls = 0;
  let writtenImage = null;
  const clipTarget = {
    width: 0, height: 0,
    getContext() {
      return {
        drawImage() { drawCalls++; },
        getImageData() { readCalls++; return { width: 2, height: 2, data: source.slice() }; },
        putImageData(img) { putCalls++; writtenImage = img; },
      };
    },
  };
  const h2 = jpegHistogram({ naturalWidth: 2, naturalHeight: 2 }, clipTarget);
  assert.equal(drawCalls, 1, 'single drawImage');
  assert.equal(readCalls, 1, 'single getImageData readback');
  assert.equal(putCalls, 1, 'single putImageData');
  assert.deepEqual(writtenImage.data, expectedClip);
  assert.equal(h2.clipped_highlights, 2);
  assert.equal(h2.clipped_shadows, 2);

  // 7c. Loupe.drawClipping with WASM pixels skips drawImage & getImageData completely,
  //     and endCrop(false) + cropUI(false) behave correctly.
  const prevDoc = globalThis.document;
  const prevImageData = globalThis.ImageData;
  const registry = new Map();
  globalThis.ImageData = class ImageData {
    constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
  };
  globalThis.document = {
    querySelector: sel => {
      if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
      return registry.get(sel);
    },
    querySelectorAll: () => [],
    createElement: tag => makeElement(tag, '', registry),
  };

  try {
    const { Loupe } = await import('../loupe.js');
    const loupe = Object.create(Loupe.prototype);
    loupe.root = makeElement('main', 'loupe', registry);
    loupe.warnings = makeElement('canvas', 'clip-layer', registry);
    loupe.splitWarnings = makeElement('canvas', 'split-clip-layer', registry);
    loupe.canvas = makeElement('canvas', 'live-preview', registry);
    loupe.clipping = true;

    let wasmDraw = 0, wasmRead = 0, wasmPut = 0, wasmOut = null;
    loupe.warnings._setCtx({
      drawImage() { wasmDraw++; },
      getImageData() { wasmRead++; },
      putImageData(img) { wasmPut++; wasmOut = img; },
    });

    const wasmRgba = source.slice();
    loupe.drawClipping(loupe.warnings, loupe.canvas, { width: 2, height: 2, rgba: wasmRgba });
    assert.equal(wasmDraw, 0, 'WASM clipping must not call drawImage');
    assert.equal(wasmRead, 0, 'WASM clipping must not call getImageData');
    assert.equal(wasmPut, 1);
    assert.equal(loupe.warnings.hidden, false);
    assert.deepEqual(wasmOut.data, expectedClip);
    assert.deepEqual(wasmRgba, source, 'WASM source rgba must not be mutated');

    // endCrop(false) and cropUI(false) tests.
    const renders = [];
    let saving = false;
    loupe.id = 'p1';
    loupe.total = 1;
    loupe.record = {
      meta: { width: 1000, height: 800 },
      state: { recipe_rev: 7, recipe: { crop: { left: 0, top: 0, right: 1, bottom: 1, turns: 0, angle_deg: 0, flip_h: false, flip_v: false, vertical: 0, horizontal: 0, distortion: 0 } } },
    };
    loupe.events = { savingRecipe: () => saving };
    loupe.cancelRender = () => {};
    loupe.render = (...args) => renders.push(args);

    // Cancel crop with 1 photo and no unsaved recipe -> restores saved rev 7, keeps #loupe-compare disabled!
    loupe.crop = { ...loupe.record.state.recipe.crop, left: 0.2 };
    loupe.endCrop(false);
    assert.deepEqual(renders, [[7]], 'endCrop(false) must restore saved recipe_rev instead of 1200px draft');
    assert.equal(globalThis.document.querySelector('#loupe-compare').disabled, true,
      'cropUI(false) must keep #loupe-compare disabled when total < 2');

    // Cancel crop with 2 photos while savingRecipe is true -> renders draft and enables #loupe-compare.
    renders.length = 0;
    saving = true;
    loupe.total = 2;
    loupe.crop = { ...loupe.record.state.recipe.crop, left: 0.2 };
    loupe.endCrop(false);
    assert.deepEqual(renders, [['draft', loupe.record.state.recipe]]);
    assert.equal(globalThis.document.querySelector('#loupe-compare').disabled, false,
      'cropUI(false) enables #loupe-compare when total >= 2 and record is loaded');

    console.log('PASS histogram.js & loupe.js: single-pass clipping, zero WASM readback, endCrop & cropUI');
  } finally {
    globalThis.document = prevDoc;
    globalThis.ImageData = prevImageData;
  }
}

// 8. Test app.js document drop handler: text drag-and-drop not prevented,
//    and file drop does not stack #import over other open modals.
async function testAppDropAndEpochPrune() {
  const store = makeStorage();
  store.proxy.setItem('soret.outbox.epoch-stale.op1', JSON.stringify({
    op_id: 'op1', photo_id: 'a'.repeat(64), timestamp_ms: 1, kind: { SetRating: { 0: 5 } },
  }));
  store.proxy.setItem('soret.advance', 'false');

  const registry = new Map();
  const docListeners = new Map();
  let openModal = null;
  const getEl = sel => {
    if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
    return registry.get(sel);
  };
  const body = makeElement('body', 'body', registry);

  globalThis.window = globalThis;
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  globalThis.Option = function Option(text) { return makeElement('option', text, registry); };
  globalThis.Element = class Element {};
  globalThis.matchMedia = () => ({ matches: false, onchange: null });
  globalThis.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' });
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.EventSource = class {
    addEventListener() {}
    close() {}
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store.proxy });
  globalThis.document = {
    body,
    hidden: false,
    activeElement: body,
    querySelector: sel => {
      if (sel === 'dialog[open]') return openModal;
      return getEl(sel);
    },
    querySelectorAll: () => [],
    createElement: tag => makeElement(tag, '', registry),
    createElementNS: (_, tag) => makeElement(tag, '', registry),
    createDocumentFragment: () => makeElement('fragment', '', registry),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };

  let uploadCalls = 0;
  globalThis.XMLHttpRequest = class {
    upload = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send() {
      uploadCalls++;
      this.status = 200;
      this.responseText = JSON.stringify({ meta: { id: 'b'.repeat(64) } });
      this.onload?.();
    }
  };
  globalThis.fetch = async url => {
    if (String(url).startsWith('/api/sync')) {
      return Response.json({ epoch: 'epoch-live', reset_required: false, seq: 1, has_more: false, ops: [] });
    }
    if (String(url).startsWith('/api/photos')) {
      return Response.json({ items: [], total: 0, seq: 1, offset: 0, limit: 200 });
    }
    if (String(url).startsWith('/api/facets')) {
      return Response.json({ total: 0, flags: { pick: 0, reject: 0 }, ratings: [0, 0, 0, 0, 0, 0], albums: [], tags: [], cameras: [], lenses: [], smart_albums: [], dates: [] });
    }
    return Response.json({});
  };

  await import('../app.js');
  await new Promise(resolve => setTimeout(resolve, 25));

  // app.js start() pruned stale epoch outbox entries while keeping app settings.
  assert.deepEqual(store.keys(), ['soret.advance'], 'app.js must prune stale-epoch outbox keys on confirmed epoch');

  // 8a. Dropping text (not Files) must NOT call preventDefault() or open #import.
  let prevented = false;
  globalThis.document.dispatchEvent({
    type: 'drop',
    dataTransfer: { types: ['text/plain'], files: [] },
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, false, 'text drop must not be prevented');
  assert.equal(uploadCalls, 0);

  // 8b. Dropping Files while another modal (#export) is open must NOT stack #import or upload.
  const importDialog = getEl('#import');
  const exportDialog = getEl('#export');
  openModal = exportDialog;
  prevented = false;
  globalThis.document.dispatchEvent({
    type: 'drop',
    dataTransfer: { types: ['Files'], files: [{ name: 'a.jpg', size: 10 }] },
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(importDialog.open, false, 'file drop must not stack #import over another open modal');
  assert.equal(uploadCalls, 0);

  // 8c. Dropping Files when no modal is open uploads and opens #import.
  openModal = null;
  prevented = false;
  globalThis.document.dispatchEvent({
    type: 'drop',
    dataTransfer: { types: ['Files'], files: [{ name: 'a.jpg', size: 10 }] },
    preventDefault() { prevented = true; },
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(prevented, true);
  assert.equal(importDialog.open, true);
  assert.equal(uploadCalls, 1);

  console.log('PASS app.js: document drop ignores non-Files & respects open modals; stale-epoch pruned on start');
}

await testWasmWorker();
await testWasmClient();
await testPendingBrushInvert();
await testOutboxPruneStaleEpochs();
await testGridEvictedMarks();
await testDeferredWheel();
await testClippingAndCrop();
await testAppDropAndEpochPrune();
process.exit(0);
