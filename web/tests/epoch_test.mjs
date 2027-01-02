// Focused unit + integration tests for Outbox HTTP 409 handling and SSE
// reconnect epoch probing in app.js (run directly with: node web/tests/epoch_test.mjs).
import assert from 'node:assert/strict';
import { Outbox } from '../outbox.js';

function makeStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    clear: () => map.clear(),
    keys: () => [...map.keys()],
    _proxy: new Proxy(Object.create(null), {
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

async function waitFor(predicate, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for: ' + label);
}

// 1. Outbox.send() receiving HTTP 409 catalog_changed:
//    - invokes epochChanged once (even across concurrent 409 batches)
//    - does NOT add ops to failed or re-queue/retry against the dead epoch
//    - clears sending and aborts pending saved() waiters cleanly
//    - preserves old epoch's localStorage entries (isolated by epoch prefix)
async function testOutbox409() {
  const prevFetch = globalThis.fetch;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = makeStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store._proxy });

  try {
    // 1a. Concurrent 409 batches fire epochChanged only once and reject waiters cleanly.
    let fetchCount = 0;
    const pendingResolvers = [];
    globalThis.fetch = async (url, { signal }) => {
      fetchCount++;
      assert.equal(url, '/api/ops');
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => reject(signal.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        pendingResolvers.push(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve(Response.json(
            { error: 'catalog_changed', message: 'Catalog epoch changed' },
            { status: 409 },
          ));
        });
      });
    };

    let epochChangedCalls = 0;
    let statusCalls = 0;
    let settledCalls = 0;
    const box = new Outbox('epoch-old', {
      status() { statusCalls++; },
      settled() { settledCalls++; },
      epochChanged() { epochChangedCalls++; },
    });

    box.add('p1', 'SetRating', 5);
    box.add('p2', 'SetFlag', 'Pick');
    await waitFor(() => pendingResolvers.length === 2, 'two concurrent /api/ops requests');

    const waiter = box.saved(['p1', 'p2']);
    assert.equal(box.waiters.size, 1);

    // Resolve both concurrent requests with HTTP 409.
    for (const finish of pendingResolvers) finish();

    await assert.rejects(waiter, err => err?.name === 'AbortError');
    await waitFor(() => box.sending.size === 0, 'sending cleared after 409');

    assert.equal(epochChangedCalls, 1, 'epochChanged must fire exactly once');
    assert.equal(box.failed.size, 0, '409 must not mark ops in failed');
    assert.equal(box.sending.size, 0, '409 must clear sending');
    assert.equal(box.waiters.size, 0, '409 must settle and remove waiters');
    assert.equal(box.controller.signal.aborted, true, '409 must close the stale outbox');
    assert.equal(settledCalls, 0, '409 must not settle ops');
    assert.equal(
      store.keys().filter(k => k.startsWith('soret.outbox.epoch-old.')).length,
      2,
      'old epoch localStorage keys must remain isolated and intact',
    );

    // Subsequent flush() / pump() must not send any more requests to the dead epoch.
    const countBefore = fetchCount;
    const statusBefore = statusCalls;
    box.flush();
    box.pump();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fetchCount, countBefore, 'closed outbox must not retry after 409');
    assert.equal(statusCalls, statusBefore, 'closed outbox flush must be a no-op');

    // 1b. HTTP 409 without an epochChanged callback must still close and reject waiters.
    globalThis.fetch = async () => Response.json(
      { error: 'catalog_changed', message: 'Catalog epoch changed' },
      { status: 409 },
    );
    const boxNoCb = new Outbox('epoch-dead', { status() {}, settled() {} });
    boxNoCb.add('p3', 'SetRating', 3);
    const waiterNoCb = boxNoCb.saved(['p3']);
    await assert.rejects(waiterNoCb, err => err?.name === 'AbortError');
    assert.equal(boxNoCb.failed.size, 0);
    assert.equal(boxNoCb.sending.size, 0);
    assert.equal(boxNoCb.waiters.size, 0);
    assert.equal(boxNoCb.controller.signal.aborted, true);

    console.log('PASS Outbox HTTP 409 handling (single, concurrent, waiters, no failed loop, localStorage isolation)');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete globalThis.localStorage;
  }
}

// Minimal DOM + browser-global harness to import and drive the real web/app.js
// module in Node for SSE reconnect epoch probing and 409 reset verification.
function installBrowserEnv(store, sseSources) {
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

  function makeElement(tag = 'div', id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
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
      scrollHeight: 600,
      clientWidth: 1000,
      clientHeight: 600,
      offsetWidth: 1000,
      offsetHeight: 600,
      width: 100,
      height: 100,
      style: new Proxy({}, { set: () => true, get: () => '' }),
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
      cloneNode() { return makeElement(tag, id); },
      replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
      insertBefore(node) { children.push(node); return node; },
      insertAdjacentHTML() {},
      insertAdjacentElement(_, node) { children.push(node); return node; },
      scrollIntoView() {},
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
      getContext: () => new Proxy({}, {
        get: (_, p) => (p === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {}),
      }),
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

  const elements = new Map();
  function getEl(selector) {
    if (!elements.has(selector)) elements.set(selector, makeElement('div', selector));
    return elements.get(selector);
  }

  const docListeners = new Map();
  const body = makeElement('body', 'body');
  const doc = {
    body,
    hidden: false,
    activeElement: body,
    querySelector: sel => getEl(sel),
    querySelectorAll: () => [],
    createElement: tag => makeElement(tag),
    createElementNS: (_, tag) => makeElement(tag),
    createDocumentFragment: () => makeElement('fragment'),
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

  class FakeEventSource {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;
    readyState = FakeEventSource.OPEN;
    listeners = new Map();
    constructor(url) {
      this.url = url;
      sseSources.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    emit(type, payload) {
      if (this.readyState === FakeEventSource.CLOSED) return;
      for (const fn of this.listeners.get(type) || []) {
        fn({ data: JSON.stringify(payload) });
      }
    }
    disconnect() {
      if (this.readyState === FakeEventSource.CLOSED) return;
      this.onerror?.(new Event('error'));
    }
    close() {
      this.readyState = FakeEventSource.CLOSED;
    }
  }

  globalThis.window = globalThis;
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  globalThis.document = doc;
  globalThis.Element = class Element {};
  globalThis.EventSource = FakeEventSource;
  globalThis.Option = function Option(text) { return makeElement('option', text); };
  globalThis.matchMedia = () => ({ matches: false, onchange: null });
  globalThis.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0', gap: '8', columnGap: '8', rowGap: '8' });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = id => clearTimeout(id);
  globalThis.devicePixelRatio = 1;
  globalThis.URL.createObjectURL ??= () => 'blob:fake';
  globalThis.URL.revokeObjectURL ??= () => {};
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store._proxy });

  return { getEl };
}

// 2. Real app.js SSE reconnect with equal seq === state.cursor on a replaced
//    catalog epoch: probes /api/sync, detects reset_required, resets to the new
//    epoch, and does NOT flush stale ops. Also verifies 409 triggers reset().
async function testAppReconnectAnd409() {
  const store = makeStorage();
  const sseSources = [];
  const { getEl } = installBrowserEnv(store, sseSources);

  let serverEpoch = 'epoch-1';
  let serverSeq = 42;
  let offlineOps = false;
  const syncCalls = [];
  const opsCalls = [];
  const photoId = 'a'.repeat(64);
  const photoSummary = {
    id: photoId, filename: 'shot.jpg', width: 1000, height: 800, is_raw: false,
    has_smart_preview: false, make: '', model: '', iso: null, captured_at: null,
    thumbhash_b64: '', rating: 0, flag: 'None', color_label: 'None', recipe_rev: 0,
    source_id: null, copy_label: '', title: '', caption: '', stack_id: null,
    stack_count: 1, stack_cover: false, deleted: false,
  };

  // Seed a persisted offline edit for epoch-1 so outbox has a pending op.
  const staleOp = {
    op_id: 'client-1-stale',
    client_id: 'client-1',
    photo_id: photoId,
    timestamp_ms: Date.now() - 1000,
    kind: { SetRating: { 0: 5 } },
  };
  store.setItem('soret.outbox.epoch-1.' + staleOp.op_id, JSON.stringify(staleOp));
  // Start with /api/ops failing transiently so staleOp sits in box.failed.
  offlineOps = true;

  globalThis.fetch = async (input, options = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/sync?')) {
      syncCalls.push(url);
      const params = new URL(url, 'http://localhost').searchParams;
      const reqEpoch = params.get('epoch');
      const since = Number(params.get('since') || 0);
      const resetRequired = (reqEpoch && reqEpoch !== serverEpoch) || since > serverSeq;
      return Response.json({
        epoch: serverEpoch,
        reset_required: !!resetRequired,
        seq: serverSeq,
        has_more: false,
        ops: [],
      });
    }
    if (url.startsWith('/api/photos?')) {
      return Response.json({ items: [photoSummary], total: 1, seq: serverSeq, offset: 0, limit: 200 });
    }
    if (url.startsWith('/api/facets?')) {
      return Response.json({
        total: 1, flags: { pick: 0, reject: 0 }, ratings: [1, 0, 0, 0, 0, 0],
        albums: [], tags: [], cameras: [], lenses: [], smart_albums: [], dates: [],
      });
    }
    if (url === '/api/ops') {
      const body = JSON.parse(options.body);
      opsCalls.push(body);
      if (offlineOps) throw new Error('offline');
      if (body.epoch && body.epoch !== serverEpoch) {
        return Response.json(
          { error: 'catalog_changed', message: 'Catalog epoch changed' },
          { status: 409 },
        );
      }
      return Response.json({
        seq: ++serverSeq,
        applied: body.ops,
        results: body.ops.map(op => ({ op_id: op.op_id, status: 'applied', seq: serverSeq, error: null })),
      });
    }
    return Response.json({});
  };

  // Boot the real app.js module.
  await import('../app.js');

  // Wait for initial boot: 1 sync probe, SSE connected, failed staleOp in retry banner.
  await waitFor(() => sseSources.length === 1, 'initial EventSource');
  await waitFor(() => opsCalls.length === 1 && !getEl('#write-retry').hidden, 'initial offline op failed');
  sseSources[0].emit('connected', { seq: serverSeq });
  await waitFor(() => getEl('#connection').classList.contains('live'), 'initial live connection');
  // Initial connected with equal seq must NOT issue a redundant /api/sync probe.
  assert.deepEqual(syncCalls, ['/api/sync?since=0&limit=1']);

  // Case A: Server replaces catalog with epoch-2 keeping the EXACT SAME seq (42)!
  // Client reconnects with SSE `connected` { seq: 42 } (seq === state.cursor).
  // Must probe /api/sync?since=42&epoch=epoch-1&limit=1 FIRST, receive reset_required,
  // reset to epoch-2, and MUST NOT flush the stale epoch-1 op!
  serverEpoch = 'epoch-2';
  offlineOps = false;
  const opsBeforeReconnect = opsCalls.length;
  const syncsBeforeReconnect = syncCalls.length;

  sseSources[0].disconnect();
  sseSources[0].emit('connected', { seq: serverSeq });

  await waitFor(() => sseSources.length === 2, 'reset opened second EventSource for epoch-2');
  sseSources[1].emit('connected', { seq: serverSeq });
  await waitFor(() => getEl('#connection').classList.contains('live'), 'live on epoch-2');

  const reconnectSyncs = syncCalls.slice(syncsBeforeReconnect);
  assert.deepEqual(reconnectSyncs, [
    `/api/sync?since=${serverSeq}&epoch=epoch-1&limit=1`,
    '/api/sync?since=0&limit=1',
  ], 'reconnect must probe epoch then reset with a fresh probe');
  assert.equal(opsCalls.length, opsBeforeReconnect, 'must NOT flush stale epoch-1 ops when epoch changed');
  assert.equal(getEl('#write-retry').hidden, true, 'retry banner cleared after reset');

  // Case B: Reconnect on the SAME epoch (epoch-2) with equal seq (42) DOES probe
  // /api/sync, confirms epoch matches, and flushes pending offline ops.
  offlineOps = true;
  getEl('#search').value = 'flag:pick';
  getEl('#save-search').onclick();
  getEl('#name-input').value = 'SameEpochPicks';
  getEl('#naming form').onsubmit({ preventDefault() {} });
  await waitFor(() => !getEl('#write-retry').hidden, 'epoch-2 offline op failed');
  const opsBeforeSameEpoch = opsCalls.length;
  const syncsBeforeSameEpoch = syncCalls.length;
  offlineOps = false;
  sseSources[1].disconnect();
  sseSources[1].emit('connected', { seq: serverSeq });
  await waitFor(() => getEl('#connection').classList.contains('live') && getEl('#write-retry').hidden,
    'reconnected live and flushed epoch-2 op');
  assert.deepEqual(
    syncCalls.slice(syncsBeforeSameEpoch),
    [`/api/sync?since=${serverSeq - 1}&epoch=epoch-2&limit=1`],
    'same-epoch reconnect must probe epoch once and stay on epoch-2',
  );
  assert.equal(opsCalls.length, opsBeforeSameEpoch + 1, 'same-epoch reconnect must flush pending op after probe');
  assert.equal(opsCalls.at(-1).epoch, 'epoch-2');
  assert.equal(sseSources.length, 2, 'same-epoch reconnect must not reset');

  // Case C: Client submits an op while server silently swapped to epoch-3 -> HTTP 409!
  // Outbox.send() must notify app.js epochChanged -> reset() -> switch to epoch-3,
  // without marking #write-retry visible or retrying against epoch-2.
  serverEpoch = 'epoch-3';
  const opsBefore409 = opsCalls.length;
  const syncsBefore409 = syncCalls.length;
  // Trigger an edit via the exposed Save Search / Smart Album undo or #write-retry?
  // Even simpler: persist an op for epoch-3? Wait: we want an op sent on epoch-2 right now!
  // Trigger a rating keypress '5' while a photo is selected, or trigger Save Search form.
  // Use #save-search / naming modal to enqueue a Catalog op cleanly!
  getEl('#search').value = 'flag:pick';
  getEl('#save-search').onclick();
  getEl('#name-input').value = 'Picks';
  getEl('#naming form').onsubmit({ preventDefault() {} });

  await waitFor(() => sseSources.length === 3, 'HTTP 409 triggered reset and third EventSource for epoch-3');
  sseSources[2].emit('connected', { seq: serverSeq });
  await waitFor(() => getEl('#connection').classList.contains('live'), 'live on epoch-3 after 409 reset');

  assert.equal(opsCalls.length, opsBefore409 + 1, 'only the single 409 POST should be sent, no retry loop');
  assert.equal(opsCalls.at(-1).epoch, 'epoch-2', 'the 409 POST carried the stale epoch-2');
  assert.deepEqual(syncCalls.slice(syncsBefore409), ['/api/sync?since=0&limit=1'], '409 reset performs fresh probe');
  assert.equal(getEl('#write-retry').hidden, true, '409 must not leave write-retry banner shown');

  // Case D: Second SSE `connected` with equal seq (without an intermediate onerror)
  // after catalog replacement still probes /api/sync and resets to epoch-4.
  serverEpoch = 'epoch-4';
  const syncsBeforeSilentReconnect = syncCalls.length;
  sseSources[2].emit('connected', { seq: serverSeq });
  await waitFor(() => sseSources.length === 4, 'silent reconnect reset to epoch-4');
  sseSources[3].emit('connected', { seq: serverSeq });
  await waitFor(() => getEl('#connection').classList.contains('live'), 'live on epoch-4');
  assert.deepEqual(syncCalls.slice(syncsBeforeSilentReconnect), [
    `/api/sync?since=${serverSeq}&epoch=epoch-3&limit=1`,
    '/api/sync?since=0&limit=1',
  ], 'second connected event must probe epoch even without prior onerror');

  console.log('PASS app.js SSE reconnect equal-seq epoch probe (changed + same + silent) and HTTP 409 reset');
}

await testOutbox409();
await testAppReconnectAnd409();
process.exit(0);
