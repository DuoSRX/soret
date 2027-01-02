// Standalone unit tests for Low-Severity web/ fixes (run with: node web/tests/low_fixes_test.mjs).
import assert from 'node:assert/strict';
import { cullingShortcut } from '../loupe.js';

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
    naturalWidth: 0,
    naturalHeight: 0,
    style: new Proxy({}, { set: (t, k, v) => { t[k] = v; return true; }, get: (t, k) => t[k] ?? '' }),
    dataset: {},
    classList: makeClassList(),
    children,
    options: children,
    get firstElementChild() { return children[0] || getEl(id + ' :first-child'); },
    get lastElementChild() { return children.at(-1) || null; },
    get lastChild() { return children.at(-1) || null; },
    get firstChild() { return children[0] || null; },
    get content() { return getEl(id + ' :content'); },
    isConnected: true,
    nextElementSibling: null,
    add(node) { children.push(node); },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n !== 'string') children.push(n);
      }
    },
    prepend(...nodes) { children.unshift(...nodes); },
    before() {},
    after(node) { children.push(node); },
    cloneNode() { return makeElement(tag, id, registry); },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    insertBefore(node) {
      const idx = children.indexOf(node);
      if (idx >= 0) children.splice(idx, 1);
      children.push(node);
      return node;
    },
    insertAdjacentHTML() {},
    remove() {},
    focus() {},
    blur() {},
    select() {},
    click() { this.onclick?.({ preventDefault() {}, target: this }); },
    reset() {},
    reportValidity() { return true; },
    showModal() { this.open = true; },
    close() { this.open = false; this.onclose?.(); },
    setPointerCapture() {},
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    contains(node) { return node === this || children.some(c => c.contains?.(node)); },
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
    querySelector(sel) {
      if (sel === 'small') return children.find(c => c.tagName === 'SMALL') || getEl(id + ' ' + sel);
      if (sel === 'span') return children.find(c => c.tagName === 'SPAN') || getEl(id + ' ' + sel);
      if (sel === 'summary') return children.find(c => c.tagName === 'SUMMARY') || getEl(id + ' ' + sel);
      return getEl(id + ' ' + sel);
    },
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

// 1. Test compare.js: zero layout property reads on pointermove.
async function testCompareNoLayoutThrashing() {
  const prevDoc = globalThis.document;
  const prevRO = globalThis.ResizeObserver;
  const prevFetch = globalThis.fetch;
  const prevCreateURL = URL.createObjectURL;
  const prevRevokeURL = URL.revokeObjectURL;

  const registry = new Map();
  let layoutReads = 0;
  const createdPanes = [];

  function makePaneTemplate() {
    const root = makeElement('div', 'pane-' + createdPanes.length, registry);
    const img = makeElement('img', 'img-' + createdPanes.length, registry);
    const frame = makeElement('div', 'frame-' + createdPanes.length, registry);
    const zoom1 = makeElement('button', 'zoom1-' + createdPanes.length, registry);
    zoom1.dataset.zoom = '1';
    const strong = makeElement('strong', 'strong-' + createdPanes.length, registry);
    const small = makeElement('small', 'small-' + createdPanes.length, registry);
    const cull = makeElement('div', 'cull-' + createdPanes.length, registry);

    let imgW = 2000, imgH = 1200;
    Object.defineProperty(img, 'width', { get() { layoutReads++; return imgW; }, set(v) { imgW = v; } });
    Object.defineProperty(img, 'height', { get() { layoutReads++; return imgH; }, set(v) { imgH = v; } });
    img.naturalWidth = 2000;
    img.naturalHeight = 1200;

    let fW = 500, fH = 400;
    Object.defineProperty(frame, 'clientWidth', { get() { layoutReads++; return fW; }, set(v) { fW = v; } });
    Object.defineProperty(frame, 'clientHeight', { get() { layoutReads++; return fH; }, set(v) { fH = v; } });
    frame.getBoundingClientRect = () => { layoutReads++; return { left: 0, top: 0, width: fW, height: fH }; };
    img.getBoundingClientRect = () => { layoutReads++; return { left: 0, top: 0, width: imgW, height: imgH }; };

    root.querySelector = sel => {
      if (sel === 'img') return img;
      if (sel === '.pair-frame') return frame;
      if (sel === 'strong') return strong;
      if (sel === 'small') return small;
      if (sel === '.culling') return cull;
      return makeElement('div', sel, registry);
    };
    root.querySelectorAll = sel => (sel === '[data-zoom]' ? [zoom1] : []);
    createdPanes.push({ root, img, frame, zoom1 });
    return root;
  }

  const dialog = makeElement('dialog', '#pair', registry);
  const panes = makeElement('div', '#panes', registry);
  const lock = makeElement('button', '#pair-lock', registry);
  const swap = makeElement('button', '#pair-swap', registry);
  dialog.querySelector = sel => {
    if (sel === '#panes') return panes;
    if (sel === '#pair-lock') return lock;
    if (sel === '#pair-swap') return swap;
    return makeElement('div', sel, registry);
  };
  const template = {
    content: {
      firstElementChild: { cloneNode: () => makePaneTemplate() },
    },
  };

  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.document = {
    querySelector: sel => (sel === '#pair' ? dialog : sel === '#pair-pane' ? template : makeElement('div', sel, registry)),
    querySelectorAll: () => [],
    createElement: tag => makeElement(tag, '', registry),
    addEventListener() {},
  };
  URL.createObjectURL = () => 'blob:compare-preview';
  URL.revokeObjectURL = () => {};
  const photoIdA = 'a'.repeat(64);
  const photoIdB = 'b'.repeat(64);
  globalThis.fetch = async url => {
    if (String(url).includes('/preview')) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    return Response.json({
      meta: { id: photoIdA, filename: 'test.jpg' },
      state: { recipe_rev: 0, rating: 0, flag: 'None', color_label: 'None' },
    });
  };

  try {
    const { compareDialog } = await import('../compare.js');
    const openCompare = compareDialog({ edit() {}, overlay() {}, waitForEdits: async () => {} });
    await openCompare(photoIdA, async () => photoIdB);
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.equal(createdPanes.length, 2);
    for (const p of createdPanes) p.img.onload();

    // Zoom to 100% (zoom = 1) so panning is active.
    createdPanes[0].zoom1.onclick();
    assert.equal(createdPanes[0].img.style.width, '2000px');

    // Start dragging on pointerdown.
    createdPanes[0].frame.onpointerdown({ button: 0, pointerId: 1, isTrusted: true, clientX: 200, clientY: 200 });

    // Reset counter after pointerdown, then emit 10 pointermoves.
    layoutReads = 0;
    for (let i = 1; i <= 10; i++) {
      createdPanes[0].frame.onpointermove({ clientX: 200 + i * 10, clientY: 200 + i * 5 });
    }
    assert.equal(layoutReads, 0, 'pointermove must NOT read layout properties (image.width/height, clientWidth/Height, getBoundingClientRect)');
    assert.equal(createdPanes[0].img.style.transform, 'translate(100px, 50px)', 'pan transform should update smoothly from cached dimensions');
    assert.equal(createdPanes[1].img.style.transform, 'translate(100px, 50px)', 'locked second pane should pan together without reflow');

    createdPanes[0].frame.onpointerup();
    dialog.close();
    console.log('PASS compare.js: zero layout reads during pointermove');
  } finally {
    globalThis.document = prevDoc;
    globalThis.ResizeObserver = prevRO;
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreateURL;
    URL.revokeObjectURL = prevRevokeURL;
  }
}

// 2. Test loupe.js: cullingShortcut Shift+9 & #engine badge never stuck on 'Server'.
async function testLoupeShortcutsAndEngineBadge() {
  // 2a. cullingShortcut Shift+9 across keyboard layouts.
  assert.deepEqual(cullingShortcut('(', true, 'Digit9'), ['SetColorLabel', 'Purple']);
  assert.deepEqual(cullingShortcut('(', true, ''), ['SetColorLabel', 'Purple']);
  assert.deepEqual(cullingShortcut('9', true, 'Digit9'), ['SetColorLabel', 'Purple']);
  assert.deepEqual(cullingShortcut('9', true, ''), ['SetColorLabel', 'Purple']);
  assert.deepEqual(cullingShortcut(')', true, 'Digit9'), ['SetColorLabel', 'Purple']);
  assert.deepEqual(cullingShortcut('9', false, 'Digit9'), ['SetColorLabel', 'Blue']);
  assert.deepEqual(cullingShortcut('6', false, 'Digit6'), ['SetColorLabel', 'Red']);

  // 2b. #engine badge updates properly when switching from Server back to WASM and on clear().
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevCreateURL = URL.createObjectURL;
  const prevRevokeURL = URL.revokeObjectURL;
  const prevImage = globalThis.Image;
  const prevImageData = globalThis.ImageData;

  const registry = new Map();
  const getEl = sel => {
    if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
    return registry.get(sel);
  };
  globalThis.document = {
    querySelector: getEl,
    querySelectorAll: () => [],
    createElement: tag => makeElement(tag, '', registry),
  };
  globalThis.ImageData = class ImageData {
    constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
  };
  globalThis.Image = class FakeImage {
    naturalWidth = 100;
    naturalHeight = 80;
    async decode() {}
  };
  URL.createObjectURL = () => 'blob:server-preview';
  URL.revokeObjectURL = () => {};
  globalThis.fetch = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200 });

  try {
    const { Loupe } = await import('../loupe.js');
    const loupe = Object.create(Loupe.prototype);
    loupe.root = getEl('#loupe');
    loupe.img = getEl('#preview');
    loupe.canvas = getEl('#live-preview');
    loupe.stage = getEl('#stage');
    loupe.warnings = getEl('#clip-layer');
    loupe.splitWarnings = getEl('#split-clip-layer');
    loupe.develop = { dragging: false };
    loupe.tools = { close() {}, mode: null };
    loupe.events = { error() {}, notify() {} };
    loupe.id = 'c'.repeat(64);
    loupe.baseWidth = 100;
    loupe.baseHeight = 80;
    loupe.zoom = loupe.x = loupe.y = 0;
    loupe.record = { state: { recipe_rev: 1, recipe: { color: {} } } };
    loupe.drawClipping = () => {};
    loupe.place = () => {};
    loupe.eyedropper = () => {};
    loupe.cropUI = () => {};
    loupe.setSplit = () => {};
    loupe.setBefore = () => {};

    const enginePill = getEl('#engine');

    // Activate HDR Wasm engine.
    let returnLocal = false;
    loupe.pendingEngine = {
      engine: {
        close() {},
        async render() {
          if (!returnLocal) return null;
          return { width: 2, height: 2, rgba: new Uint8ClampedArray(16), histogram: null };
        },
      },
      meta: { hdr: true },
      upgrade: false,
      rev: 1,
    };
    loupe.activateEngine();
    assert.equal(enginePill.textContent, 'WASM · HDR');
    assert.equal(enginePill.classList.contains('local'), true);

    // Server fallback (e.g., imported LUT draft) sets badge to 'Server'.
    await loupe.render('draft', { color: { lut_key: 'film.cube' } });
    assert.equal(enginePill.textContent, 'Server');
    assert.equal(enginePill.classList.contains('local'), false);

    // Switching back to Wasm draft restores 'WASM · HDR' (not stuck on 'Server').
    returnLocal = true;
    await loupe.render('draft', { color: {} });
    assert.equal(enginePill.textContent, 'WASM · HDR');
    assert.equal(enginePill.classList.contains('local'), true);

    // Server fallback followed by saved preview without LUT restores 'WASM · SDR'.
    loupe.localMeta = { hdr: false };
    returnLocal = false;
    await loupe.render('draft', { color: { lut_key: 'film.cube' } });
    assert.equal(enginePill.textContent, 'Server');
    await loupe.render(1);
    assert.equal(enginePill.textContent, 'WASM · SDR');
    assert.equal(enginePill.classList.contains('local'), true);

    // Clearing / unloading Loupe resets #engine badge (never stuck on 'Server' or 'WASM').
    loupe.engineLabel('Server');
    loupe.clear();
    assert.equal(enginePill.textContent, '');
    assert.equal(enginePill.classList.contains('local'), false);

    console.log('PASS loupe.js: cullingShortcut Shift+9 & #engine badge transitions');
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreateURL;
    URL.revokeObjectURL = prevRevokeURL;
    globalThis.Image = prevImage;
    globalThis.ImageData = prevImageData;
  }
}

// 3. Test grid.js: resize() clamps against negative / zero inner width and invalid size.
async function testGridResizeClamping() {
  const prevRAF = globalThis.requestAnimationFrame;
  const prevRO = globalThis.ResizeObserver;
  const prevComputed = globalThis.getComputedStyle;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.ResizeObserver = class { observe() {} };

  let padding = { paddingLeft: '16px', paddingRight: '16px', paddingTop: '8px', paddingBottom: '8px' };
  globalThis.getComputedStyle = () => padding;

  try {
    const { PhotoGrid } = await import('../grid.js');
    const root = makeElement('div', 'grid');
    root.append(makeElement('div', 'canvas'));
    root.clientWidth = 800;
    root.clientHeight = 600;
    const grid = new PhotoGrid(root, {
      selection() {}, count() {}, overlay() {}, stats() {}, error() {}, expand() {}, open() {},
    });

    const goodCols = grid.columns;
    const goodTileWidth = grid.tileWidth;
    const goodRowHeight = grid.rowHeight;
    assert.ok(goodCols >= 1 && goodTileWidth > 0 && goodRowHeight > 0);

    // Narrow viewport smaller than horizontal padding (width = 10 - 32 = -22).
    root.clientWidth = 10;
    grid.resize();
    assert.equal(grid.columns, goodCols, 'negative inner width must not alter columns');
    assert.equal(grid.tileWidth, goodTileWidth, 'negative inner width must not produce negative tileWidth');
    assert.equal(grid.rowHeight, goodRowHeight, 'negative inner width must not produce negative rowHeight');

    // Exact zero inner width (32 - 32 = 0).
    root.clientWidth = 32;
    grid.resize();
    assert.equal(grid.tileWidth, goodTileWidth);
    assert.equal(grid.rowHeight, goodRowHeight);

    // Zero or negative size argument with valid viewport.
    root.clientWidth = 800;
    grid.resize(-100);
    assert.ok(grid.size >= 1 && grid.columns >= 1 && grid.tileWidth > 0 && grid.rowHeight > 0);

    console.log('PASS grid.js: resize() guards against negative/zero width and size');
  } finally {
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.ResizeObserver = prevRO;
    globalThis.getComputedStyle = prevComputed;
  }
}

// 4. Test export.js: revokeObjectURL timeout is at least 60000 ms.
async function testExportRevokeTimeout() {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevOption = globalThis.Option;
  const prevCreateURL = URL.createObjectURL;
  const prevRevokeURL = URL.revokeObjectURL;
  const prevSetTimeout = globalThis.setTimeout;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  const registry = new Map();
  const getEl = sel => {
    if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
    return registry.get(sel);
  };
  const dialog = getEl('#export');
  const format = getEl('#export-format');
  format.value = 'jpeg';
  const quality = getEl('#export-quality');
  quality.valueAsNumber = 85;
  const edge = getEl('#export-edge');
  edge.value = '2048';
  const form = getEl('#export-form');
  dialog.querySelector = getEl;

  let clickedLink = null;
  globalThis.Option = function Option(text) { return makeElement('option', text, registry); };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: makeStorage().proxy });
  globalThis.document = {
    querySelector: getEl,
    querySelectorAll: () => [],
    createElement: tag => {
      const el = makeElement(tag, '', registry);
      if (tag === 'a') {
        el.click = () => { clickedLink = el; };
      }
      return el;
    },
  };
  const revoked = [];
  URL.createObjectURL = () => 'blob:exported-photo';
  URL.revokeObjectURL = url => revoked.push(url);
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });

  const scheduled = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    scheduled.push({ fn, ms, args });
    return 1;
  };

  try {
    const { exportDialog } = await import('../export.js');
    const openExport = exportDialog(async () => {});
    openExport({ id: 'd'.repeat(64), filename: 'IMG_0001.CR3', mime: 'image/jpeg' }, { version: 1 }, null);

    await form.onsubmit({ preventDefault() {} });
    assert.ok(clickedLink, 'download link was clicked');
    assert.equal(clickedLink.download, 'IMG_0001.jpg');
    assert.equal(scheduled.length, 1, 'revokeObjectURL timer scheduled');
    assert.ok(scheduled[0].ms >= 60000, `expected revoke timeout >= 60000ms, got ${scheduled[0].ms}ms`);
    assert.equal(revoked.length, 0, 'object URL not revoked synchronously');
    scheduled[0].fn(...scheduled[0].args);
    assert.deepEqual(revoked, ['blob:exported-photo']);

    console.log('PASS export.js: revokeObjectURL deferred by 60000ms');
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    globalThis.Option = prevOption;
    URL.createObjectURL = prevCreateURL;
    URL.revokeObjectURL = prevRevokeURL;
    globalThis.setTimeout = prevSetTimeout;
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete globalThis.localStorage;
  }
}

// 5. Test app.js: Auto-Advance on Shift+9, exact normalized facet aria-pressed, and no 'Recipe pasted to 0' toast.
async function testAppLowFixes() {
  const store = makeStorage();
  store.proxy.setItem('soret.advance', 'true');

  const registry = new Map();
  const docListeners = new Map();
  const getEl = sel => {
    if (!registry.has(sel)) registry.set(sel, makeElement('div', sel, registry));
    return registry.get(sel);
  };
  const body = makeElement('body', 'body', registry);
  getEl('#loupe').hidden = true;

  globalThis.window = globalThis;
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  globalThis.Option = function Option(text) { return makeElement('option', text, registry); };
  globalThis.Element = class Element {};
  globalThis.matchMedia = () => ({ matches: false, onchange: null });
  globalThis.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' });
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.requestAnimationFrame = fn => { fn(); return 1; };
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
      if (sel === 'dialog[open]') return null;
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

  const photoA = {
    id: '1'.repeat(64), filename: 'A.jpg', mime: 'image/jpeg', width: 1000, height: 800,
    rating: 0, flag: 'None', color_label: 'None', recipe_rev: 0, deleted: false,
  };
  const photoB = {
    id: '2'.repeat(64), filename: 'B.jpg', mime: 'image/jpeg', width: 1000, height: 800,
    rating: 0, flag: 'None', color_label: 'None', recipe_rev: 0, deleted: false,
  };
  const photoC = {
    id: '3'.repeat(64), filename: 'C.jpg', mime: 'image/jpeg', width: 1000, height: 800,
    rating: 0, flag: 'None', color_label: 'None', recipe_rev: 0, deleted: false,
  };

  let currentPhotos = [photoA, photoB, photoC];
  const submittedOps = [];
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s.startsWith('/api/sync')) {
      return Response.json({ epoch: 'epoch-low', reset_required: false, seq: 1, has_more: false, ops: [] });
    }
    if (s.startsWith('/api/ops')) {
      const body = JSON.parse(init.body);
      submittedOps.push(...body.ops);
      return Response.json({ results: body.ops.map(op => ({ op_id: op.op_id, status: 'applied' })) });
    }
    if (s.startsWith('/api/photos/')) {
      const id = s.split('/')[3];
      const p = currentPhotos.find(x => x.id === id) || photoA;
      return Response.json({
        meta: p,
        state: { ...p, tags: [], albums: [], recipe: { version: 1, color: {} } },
      });
    }
    if (s.startsWith('/api/photos')) {
      return Response.json({ items: currentPhotos, total: currentPhotos.length, seq: 1, offset: 0, limit: 200 });
    }
    if (s.startsWith('/api/facets')) {
      return Response.json({
        total: currentPhotos.length,
        flags: { pick: 0, reject: 0 },
        ratings: [1, 0, 0, 0, 2, 0],
        albums: [{ name: 'Trip', count: 1 }],
        tags: [{ name: 'cat', count: 2 }, { name: 'catnip', count: 1 }],
        cameras: [],
        lenses: [],
        smart_albums: [],
        dates: [],
      });
    }
    return Response.json({});
  };

  await import('../app.js');
  await new Promise(resolve => setTimeout(resolve, 40));

  // Verify photoA is selected initially.
  assert.equal(getEl('.selection-title strong').textContent, 'A.jpg');

  // 5a. Auto-Advance on Shift+9 (US layout: key='(', code='Digit9', shiftKey=true).
  let prevented = false;
  globalThis.document.dispatchEvent({
    type: 'keydown',
    key: '(',
    code: 'Digit9',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    target: body,
    preventDefault() { prevented = true; },
  });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(prevented, true, 'Shift+9 should be handled');
  assert.ok(submittedOps.some(op => op.photo_id === photoA.id && op.kind.SetColorLabel?.[0] === 'Purple'),
    'Shift+9 should set Purple color label on photoA');
  assert.equal(getEl('.selection-title strong').textContent, 'B.jpg',
    'Auto-Advance must move selection from A.jpg to B.jpg on Shift+9 (US layout)');

  // 5b. Auto-Advance on Shift+9 with key='9' (non-US / synthetic event without Digit9).
  globalThis.document.dispatchEvent({
    type: 'keydown',
    key: '9',
    code: '',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    target: body,
    preventDefault() {},
  });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(submittedOps.some(op => op.photo_id === photoB.id && op.kind.SetColorLabel?.[0] === 'Purple'),
    'Shift+9 (key=9) should set Purple color label on photoB');
  assert.equal(getEl('.selection-title strong').textContent, 'C.jpg',
    'Auto-Advance must move selection from B.jpg to C.jpg on Shift+9 (key=9)');

  // 5c. Exact normalized facet aria-pressed matching.
  const search = getEl('#search');
  const searchForm = getEl('#search-form');
  const facetsRoot = getEl('#facets');

  function findSection(title) {
    return facetsRoot.children.find(d => d.querySelector('summary')?.textContent === title);
  }
  function findButton(section, title) {
    return section.children.find(c => c.title === title);
  }
  async function runQuery(q) {
    search.value = q;
    searchForm.onsubmit({ preventDefault() {} });
    await new Promise(resolve => setTimeout(resolve, 30));
  }

  const tagsSection = findSection('Tags');
  const ratingSection = findSection('Rating');
  const colorSection = findSection('Color label');
  const colorContainer = colorSection.children.find(c => c.className === 'color_label');

  // Substring inside another token must NOT match tag:"cat"!
  await runQuery('title:"tag:\\"cat\\""');
  assert.equal(findButton(tagsSection, 'cat').getAttribute('aria-pressed'), 'false',
    'substring inside another token must not match tag:"cat"');

  // Exact match for tag:"catnip" must NOT match tag:"cat".
  await runQuery('tag:"catnip"');
  assert.equal(findButton(tagsSection, 'cat').getAttribute('aria-pressed'), 'false');
  assert.equal(findButton(tagsSection, 'catnip').getAttribute('aria-pressed'), 'true');

  // Normalized uppercase/alias tokens: TAG:"CAT" rating:4 Color:Purple.
  await runQuery('TAG:"CAT" rating:4 Color:Purple');
  assert.equal(findButton(tagsSection, 'cat').getAttribute('aria-pressed'), 'true',
    'case-insensitive quoted tag token must match');
  assert.equal(findButton(ratingSection, '★★★★').getAttribute('aria-pressed'), 'true',
    'rating:4 alias must match 4-star facet button');
  assert.equal(colorContainer.children.find(b => b.dataset.color === 'Purple').getAttribute('aria-pressed'), 'true',
    'case-insensitive Color:Purple must match Purple facet button');

  // Unquoted tag:cat token should also match tag 'cat'.
  await runQuery('tag:cat');
  assert.equal(findButton(tagsSection, 'cat').getAttribute('aria-pressed'), 'true',
    'unquoted tag:cat token must match cat facet');

  // 5d. Avoid showing 'Recipe pasted to 0' toast when 0 photos are targeted.
  // First copy a recipe while photoC is selected.
  globalThis.document.dispatchEvent({
    type: 'keydown',
    key: 'C',
    code: 'KeyC',
    shiftKey: true,
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    target: body,
    preventDefault() {},
  });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(getEl('#toast').querySelector('span').textContent, 'Recipe copied');

  // Now return 0 photos so targets() is empty.
  currentPhotos = [];
  await runQuery('tag:"nonexistent"');
  const toast = getEl('#toast');
  toast.hidden = true;
  toast.querySelector('span').textContent = '';

  globalThis.document.dispatchEvent({
    type: 'keydown',
    key: 'V',
    code: 'KeyV',
    shiftKey: true,
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    target: body,
    preventDefault() {},
  });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(toast.hidden, true, 'pasting to 0 targets must NOT show a toast');
  assert.equal(toast.querySelector('span').textContent, '', 'must NOT show "Recipe pasted to 0"');

  console.log('PASS app.js: Auto-Advance on Shift+9, normalized exact facet aria-pressed, no "Recipe pasted to 0" toast');
}

await testCompareNoLayoutThrashing();
await testLoupeShortcutsAndEngineBadge();
await testGridResizeClamping();
await testExportRevokeTimeout();
await testAppLowFixes();
process.exit(0);
