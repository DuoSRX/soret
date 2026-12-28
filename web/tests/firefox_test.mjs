// Node 22.7+, built ./soret-server and web/soret.wasm, and Firefox with WebDriver BiDi.
// Set FIREFOX_BIN if Firefox isn't installed in the default location.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { catalog, freePort, png } from './fixture.mjs';

const { base, temp, start, stop } = await catalog();
const web = join(temp, 'web');
const firefox = process.env.FIREFOX_BIN || (process.platform === 'darwin'
  ? '/Applications/Firefox.app/Contents/MacOS/firefox' : 'firefox');
let browser, socket;

// Real 100k-row server log and search index. Reuse the seed's stored blobs so
// the test only generates one PNG and doesn't need a large image collection.
async function seed() {
  await start();
  const response = await fetch(base + '/api/upload?filename=seed.png', {
    method: 'POST', body: png(60), headers: { 'X-Soret-Client': '1' },
  });
  assert.equal(response.status, 200);
  await stop();
  const log = join(temp, 'catalog', 'sync.ndjson');
  const op = JSON.parse(await readFile(log, 'utf8'));
  const meta = op.kind.UpsertPhoto[0];
  let lines = '';
  for (let i = 2; i <= 100000; i++) {
    op.seq = i;
    op.photo_id = meta.id = i.toString(16).padStart(64, '0');
    op.op_id = 'fixture-' + i;
    meta.filename = 'frame-' + String(i).padStart(6, '0') + '.png';
    meta.model = 'Camera ' + (i % 75);
    meta.lens = 'Lens ' + (i % 70);
    lines += JSON.stringify(op) + '\n';
    if (i % 1000 === 0) {
      await appendFile(log, lines);
      lines = '';
    }
  }
  // Serve an isolated web tree with the Wasm binary missing for the
  // server fallback tests. Add it for the real local-rendering tests.
  await mkdir(web);
  for (const file of await readdir(new URL('../', import.meta.url))) {
    if (/\.(js|html|css)$/.test(file)) await copyFile(new URL('../' + file, import.meta.url), join(web, file));
  }
  await start(web);
  assert.equal((await (await fetch(base + '/health')).json()).photos, 100000);
}

async function launch() {
  const profile = join(temp, 'profile');
  await mkdir(profile);
  await mkdir(join(temp, 'Downloads'));
  await mkdir(join(temp, 'Library/Application Support/Firefox/Profiles'), { recursive: true });
  const port = await freePort();
  browser = spawn(firefox, ['-headless', '-no-remote', '-profile', profile, '--remote-debugging-port', String(port), 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HOME: temp, CFFIXED_USER_HOME: temp } });
  let stderr = '';
  browser.stderr.on('data', chunk => { stderr += chunk; });
  await once(browser, 'spawn');
  for (let i = 0; ; i++) {
    socket = new WebSocket('ws://127.0.0.1:' + port + '/session');
    const connected = await new Promise(resolve => {
      socket.onopen = () => resolve(true);
      socket.onerror = () => resolve(false);
    });
    if (connected) break;
    if (i >= 150 || browser.exitCode !== null) throw new Error('Firefox failed to start: ' + stderr);
    await wait(100);
  }
  let serial = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const { id, result, error, message } = JSON.parse(event.data);
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    clearTimeout(call.timeout);
    if (error) call.reject(new Error(error + ': ' + message));
    else call.resolve(result);
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => reject(new Error('Timed out: ' + method)), 45000);
    pending.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const { capabilities } = await send('session.new', { capabilities: {} });
  console.log('Headless Firefox', capabilities.browserVersion);
  const { contexts: [{ context }] } = await send('browsingContext.getTree', {});
  await send('script.addPreloadScript', { functionDeclaration: instrument.toString() });
  const run = async fn => {
    const response = await send('script.callFunction', {
      target: { context }, functionDeclaration: fn.toString(), awaitPromise: true,
    });
    if (response.type === 'exception') {
      const { text, stackTrace } = response.exceptionDetails;
      throw new Error(text + '\n' + stackTrace.callFrames.map(f => f.functionName + ':' + f.lineNumber).join('\n'));
    }
    console.log('PASS', response.result.value);
  };
  const navigate = (suffix = '') => send('browsingContext.navigate', { context, url: base + '/' + suffix, wait: 'complete' });
  return { navigate, run };
}

// Runs before the app. Instrument real requests, introducing faults and
// latency only where a case calls for them.
function instrument() {
  const nativeFetch = window.fetch.bind(window);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let lastDeadline;
  AbortSignal.timeout = ms => {
    lastDeadline = ms;
    return timeout(ms);
  };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const $ = selector => document.querySelector(selector);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  async function until(test, label) {
    for (let i = 0; i < 500; i++) {
      if (await test()) return;
      await sleep(20);
    }
    throw new Error('Timeout: ' + label + ' (' + $('#connection').textContent + ', ' +
      $('#toast').textContent + ', ' + $('#empty h2').textContent + ')');
  }
  function key(key) {
    return document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
  function input(selector, value, commit = false) {
    const slider = $(selector);
    slider.value = value;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    if (commit) slider.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function search(q) {
    $('#search').value = q;
    $('#search-form').requestSubmit();
  }
  const stored = () => Object.keys(localStorage).filter(k => k.startsWith('soret.outbox.'))
    .map(k => JSON.parse(localStorage[k])).sort((a, b) => a.timestamp_ms - b.timestamp_ms);
  const ready = () => until(() => $('.tile[aria-selected=true] .tile-name')?.textContent &&
    $('#connection').classList.contains('live'), 'initial grid');
  const saved = () => until(() => !$('#status').textContent && !stored().length, 'outbox drained');
  const inspecting = () => until(() => !$('#loupe').hidden && !$('#inspector').classList.contains('waiting'), 'inspector');
  const t = window.test = {
    $, check, until, sleep, key, input, search, stored, ready, saved, inspecting, nativeFetch,
    sync: [], pages: 0, completed: 0, aborted: 0, facets: 0, posts: [], writes: 0, maxWrites: 0,
    renders: [], rendering: 0, maxRenders: 0, cancelled: 0, failures: [],
    slow: location.search === '?slow', thumbError: location.search === '?thumb',
  };
  t.frames = [];
  t.workers = [];
  window.Worker = class extends Worker {
    constructor(url, options) {
      super(url, options);
      t.workers.push(this);
      this.recipes = [];
      const start = performance.now();
      this.addEventListener('message', ({ data }) => {
        if (data.error === 'Wasm unavailable') t.wasmMissing = true;
        else if (data.error) t.failures.push(data.error);
        else if (data.result.histogram) {
          const { histogram, width, height } = data.result;
          for (const key of ['r', 'g', 'b', 'luma']) {
            const bins = histogram[key];
            check(bins.length === 256 && bins.reduce((a, b) => a + b, 0) === width * height, 'invalid ' + key + ' bins');
          }
          t.frames.push({ time: performance.now(), clipped: histogram.clipped_highlights });
        } else this.proxy = t.proxy = { ...data.result, ms: performance.now() - start };
      });
    }
    postMessage(message) {
      if (message.url && t.holdWorker) {
        t.holdWorker = false;
        t.startWorker = () => super.postMessage(message);
        return;
      }
      if (message.recipe) this.recipes.push(message.recipe);
      super.postMessage(message);
    }
    terminate() {
      this.closed = true;
      super.terminate();
    }
  };
  addEventListener('error', e => t.failures.push(e.message));
  addEventListener('unhandledrejection', e => t.failures.push(String(e.reason)));
  window.EventSource = class extends EventSource {
    constructor(url) { super(url); t.source = this; }
  };
  t.reconnect = async () => {
    const { seq } = await (await nativeFetch('/health')).json();
    t.source.dispatchEvent(new Event('error'));
    t.source.dispatchEvent(new MessageEvent('connected', { data: JSON.stringify({ seq }) }));
  };
  t.externalEdit = async () => {
    const op = {
      op_id: crypto.randomUUID(), client_id: 'fixture', timestamp_ms: Date.now(),
      photo_id: '2'.padStart(64, '0'), kind: { SetDeleted: { 0: false } },
    };
    const res = await nativeFetch('/api/ops', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [op] }),
    });
    check(res.ok, 'external edit rejected');
    return (await res.json()).seq;
  };
  window.fetch = async (path, options = {}) => {
    if (path.startsWith('/api/sync?')) {
      check(options.signal instanceof AbortSignal && lastDeadline === 30000, 'missing sync timeout');
      t.sync.push(path);
      if (t.reset && path.includes('epoch=')) {
        t.reset = false;
        return Response.json({ reset_required: true });
      }
      const res = await nativeFetch(path, options);
      t.bytes ??= (await res.clone().arrayBuffer()).byteLength;
      return res;
    }
    if (path.startsWith('/api/photos?')) {
      t.pages++;
      options.signal.addEventListener('abort', () => t.aborted++);
      // For the 250k scrolling case, alias pages to the seed catalog.
      const url = new URL(path, location.href);
      const offset = +url.searchParams.get('offset');
      if (t.large) url.searchParams.set('offset', offset % 100000);
      const res = await nativeFetch(url, options);
      if (t.large) return Response.json({ ...await res.json(), offset, total: 250000 });
      // Simulate the grid learning of a JPEG-only record's upgrade on SSE
      // refresh. Both workers still fetch, decode and render real images.
      if (t.advertiseSmart !== undefined && url.searchParams.get('q') === 'alignment.png') {
        const page = await res.json();
        for (const photo of page.items) photo.has_smart_preview = t.advertiseSmart;
        return Response.json(page);
      }
      if (t.slow) {
        if (!t.completed) await until(() => t.release, 'release first snapshot');
        await sleep(320);
      }
      options.signal.throwIfAborted();
      t.completed++;
      return res;
    }
    if (path.startsWith('/api/facets?')) {
      t.facets++;
      if (t.readError) throw new Error('fixture read failure');
    }
    if (path.includes('/thumb?') && t.thumbError) throw new Error('temporary thumbnail error');
    if (path === '/api/ops') {
      const [op] = JSON.parse(options.body).ops;
      t.posts.push(op);
      t.maxWrites = Math.max(t.maxWrites, ++t.writes);
      try {
        if (t.offline || sessionStorage.offline) throw new Error('offline');
        if (t.holdWrite) await until(() => !t.holdWrite, 'release write');
        if (t.delayWrite) await sleep(t.delayWrite);
        if (t.reject) {
          const invalid = { ...op, kind: { SetRating: { 0: 6 } } };
          options.body = JSON.stringify({ ops: [invalid] });
        }
        const res = await nativeFetch(path, options);
        t.status = (await res.clone().json()).results[0].status;
        if (t.loseAck) throw new Error('reply lost after commit');
        return res;
      } finally { t.writes--; }
    }
    if (path.endsWith('/develop')) {
      t.renders.push(JSON.parse(options.body).recipe);
      t.maxRenders = Math.max(t.maxRenders, ++t.rendering);
      try {
        if (t.renderDelay) await sleep(t.renderDelay);
        if (options.signal.aborted) t.cancelled++;
        return await nativeFetch(path, options);
      } finally { t.rendering--; }
    }
    return nativeFetch(path, options);
  };
}

async function coldStart() {
  const { $, ready, check, sleep } = test;
  await ready();
  await sleep(350);
  check($('#count').textContent === (100000).toLocaleString(), 'wrong catalog size');
  check(test.sync.length === 1 && test.sync[0] === '/api/sync?since=0&limit=1', JSON.stringify(test.sync));
  check(test.bytes < 4096 && test.pages === 1 && test.facets === 1, 'unexpected bootstrap traffic');
  check(!test.failures.length, test.failures);
  return 'H4 100,000 photos, 1 sync probe (' + test.bytes + ' bytes), 1 grid page, 1 facet request';
}

async function filteredCulling() {
  const { $, check, search, until, sleep, key, saved, inspecting, posts } = test;
  search('stars:0');
  await until(() => $('.tile[aria-selected=true] .tile-name')?.textContent, 'unrated grid');
  key('e');
  await inspecting();
  const id = $('#original').pathname.split('/')[3];
  key('4');
  await sleep(300);
  key('p');
  await saved();
  await until(() => $('#position').textContent.startsWith('–'), 'selection outside filtered results');
  check(posts.length === 2 && posts.every(op => op.photo_id === id), 'culling switched IDs');
  const { state } = await (await test.nativeFetch('/api/photos/' + id)).json();
  check(state.rating === 4 && state.flag === 'Pick', 'incorrect saved culling state');
  $('#next').click();
  await until(() => $('#original').pathname.split('/')[3] !== id, 'explicit navigation');
  key('g');
  search('stars:4');
  await until(() => $('#count').textContent === '1', 'single matching photo');
  key('e');
  await inspecting();
  key('5');
  await until(() => $('#count').textContent === '0', 'empty results');
  key('x');
  await saved();
  check(!$('#loupe').hidden && posts.at(-1).photo_id === id, 'empty results lost the loupe');
  key('g');
  return 'H1 filtered 4 → P (300 ms), explicit Next, and empty results all target the right ID';
}

async function uploadDuringDrag() {
  const { $, check, search, until, sleep, key, input, saved, inspecting, posts } = test;
  $('#sort').value = 'name_asc';
  $('#sort').dispatchEvent(new Event('change'));
  search('');
  await until(() => $('.tile[aria-selected=true] .tile-name')?.textContent, 'sorted grid');
  const grid = $('#grid');
  const columns = [...grid.querySelectorAll('.tile')].filter(tile => tile.getBoundingClientRect().top ===
    $('.tile').getBoundingClientRect().top).length;
  grid.scrollTop = Math.floor(199 / columns) * ($('.tile').offsetHeight + 9);
  await until(() => $('#photo-199 .tile-name')?.textContent, 'last tile on page zero');
  $('#photo-199').click();
  key('d');
  await inspecting();
  const id = $('#original').pathname.split('/')[3], name = $('#viewer-name').textContent;
  const slider = $('#s-exposure_ev');
  slider.focus();
  slider.dispatchEvent(new PointerEvent('pointerdown'));
  input('#s-exposure_ev', .5);
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 120;
  const ctx = canvas.getContext('2d');
  ['red', 'lime', 'blue', 'yellow'].forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(i % 2 * 80, Math.floor(i / 2) * 60, 80, 60);
  });
  const body = await new Promise(resolve => canvas.toBlob(resolve));
  const res = await test.nativeFetch('/api/upload?filename=AAA.png', {
    method: 'POST', body, headers: { 'X-Soret-Client': '1' },
  });
  check(res.ok, 'upload failed');
  await until(() => $('#count').textContent === (100001).toLocaleString(), 'SSE import');
  await sleep(150);
  check($('#viewer-name').textContent === name && $('#selection strong').textContent === name, 'import shifted selection');
  check(key('ArrowRight'), 'range arrow shortcut swallowed');
  key('p');
  check(posts.at(-1).photo_id === id && posts.at(-1).kind.SetFlag[0] === 'Pick', 'P with range focus');
  input('#s-exposure_ev', 1.25);
  $('#next').click();
  check($('#viewer-name').textContent === name, 'photo swapped before drag finished');
  slider.dispatchEvent(new Event('change'));
  await saved();
  await until(() => $('#viewer-name').textContent !== name, 'deferred switch');
  const { state } = await (await test.nativeFetch('/api/photos/' + id)).json();
  check(state.recipe.tone.exposure_ev === 1.25 && state.flag === 'Pick', 'drag landed on wrong photo');
  check(posts.at(-1).photo_id === id && posts.at(-1).kind.SetRecipe, 'unexpected recipe ID');
  key('g');
  return 'H1/M5 upload across page boundary mid-drag, range P, and deferred Next';
}

async function develop() {
  const { $, check, until, sleep, key, input, saved, inspecting, posts } = test;
  test.wasmMissing = false;
  test.search('AAA.png');
  await until(() => $('#selection strong').textContent === 'AAA.png' && !$('#selection').hidden, 'new upload');
  key('d');
  await inspecting();
  await until(() => $('#preview').naturalWidth > 0 && !test.rendering, 'initial preview');
  await until(() => test.wasmMissing && $('#engine').textContent === 'Server', 'missing Wasm fallback');
  test.renderDelay = 85;
  test.maxRenders = test.cancelled = 0;
  test.renders.length = 0;
  const frames = new Set(), initial = $('#preview').src;
  for (let i = 1; i <= 24; i++) {
    input('#s-contrast', i);
    await sleep(20);
    if ($('#preview').src !== initial) frames.add($('#preview').src);
  }
  check(test.renders.length >= 3 && test.renders.length < 24 && frames.size >= 3, 'continuous drag did not paint live frames');
  check(test.maxRenders === 1 && !test.cancelled, 'overlapping or aborted renders');
  const live = frames.size;
  $('#s-contrast').dispatchEvent(new Event('change'));
  await saved();
  test.renderDelay = 0;
  await until(() => !test.rendering, 'render queue idle');
  test.delayWrite = 40;
  input('#s-left', .125, true);
  input('#s-top', .25, true);
  input('#s-right', .75, true);
  input('#s-bottom', .625, true);
  $('[data-tool=flip_h]').click();
  $('[data-tool=cw]').click();
  const crop = () => test.stored().at(-1).kind.SetRecipe[0].crop;
  const box = () => [crop().left, crop().top, crop().right, crop().bottom].join(',');
  check(crop().turns === 3 && crop().flip_h && box() === '0.375,0.25,0.75,0.875', 'mirrored CW crop ' + box());
  await saved();
  const img = $('#preview');
  await until(() => img.complete && Math.abs(img.naturalWidth / img.naturalHeight - .45) < .02, 'rotated preview');
  // Flip H followed by a visual clockwise turn sends bottom-right yellow
  // to top-left and top-left red to bottom-right. Check the actual JPEG.
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.drawImage(img, 0, 0, 100, 100);
  const corners = [[10, 10], [90, 10], [10, 90], [90, 90]].map(([x, y]) =>
    [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3).map(v => Number(v > 128)).join(''));
  check(corners.join() === '110,010,001,100', 'wrong visual rotation: ' + corners);
  $('[data-tool=ccw]').click();
  check(crop().turns === 0 && box() === '0.25,0.25,0.875,0.625', 'CCW crop');
  $('[data-tool=flip_v]').click();
  check(box() === '0.25,0.375,0.875,0.75', 'V crop');
  $('[data-tool=cw]').click();
  check(crop().turns === 1, 'two flips should preserve CW direction');
  await saved();
  check(test.maxWrites === 1 && !$('#toast').textContent.includes('precedence'), 'posts arrived out of order');
  $('#reset').click();
  check($('#s-contrast').value === '0' && $('#s-left').value === '0', 'reset did not immediately update controls');
  input('#s-vibrance', 12, true);
  await saved();
  const recipe = posts.at(-1).kind.SetRecipe[0];
  check(recipe.version === 1 && recipe.tone.contrast === 0 && recipe.crop.turns === 0 &&
    !recipe.crop.flip_h && recipe.color.vibrance === 12, 'old recipe leaked through reset');
  test.delayWrite = 0;
  key('g');
  return 'M1–M4/L3 mirrored CW pixels, all crop mappings, ' + live + ' frames during drag, ordered edits and immediate reset';
}

async function offlineRetry() {
  const { $, check, until, key, stored, saved, posts, sleep, search } = test;
  search('AAA.png');
  await until(() => !$('#selection').hidden, 'offline target');
  test.offline = true;
  $('#size').focus();
  key('p');
  key('3');
  await until(() => !$('#write-retry').hidden, 'persistent Retry');
  const ops = stored();
  check(ops.length === 2 && ops[0].kind.SetFlag[0] === 'Pick', 'missing queued flag or rating');
  test.readError = true;
  search('AAA.png');
  await until(() => $('#toast span').textContent === 'fixture read failure', 'read error message');
  await until(() => $('.tile[aria-selected=true]')?.dataset.flag === 'Pick', 'optimistic flag after refresh');
  check(!$('#write-retry').hidden && $('.tile[aria-selected=true] .tile-rating').textContent.length === 3,
    'read error hid Retry or dropped rating');
  test.readError = test.offline = false;
  $('#write-retry button').click();
  await saved();
  check(posts.at(-2).op_id === ops[0].op_id && posts.at(-1).op_id === ops[1].op_id, 'retry changed operation IDs');
  test.offline = true;
  key('x');
  await until(() => !$('#write-retry').hidden, 'second failure');
  const before = stored()[0];
  test.offline = false;
  await test.reconnect();
  await saved();
  check(posts.at(-1).op_id === before.op_id && $('#write-retry').hidden, 'reconnect did not replay the same operation');
  await sleep(150);
  sessionStorage.offline = '1';
  key('5');
  await until(() => !$('#write-retry').hidden, 'offline before reload');
  sessionStorage.retryId = stored()[0].op_id;
  const foreign = { ...stored()[0], op_id: 'foreign' };
  localStorage.setItem('soret.outbox.other-epoch.foreign', JSON.stringify(foreign));
  return 'H2/M5 thumbnail slider P, optimistic overlay, read-error isolation, FIFO Retry and SSE reconnect';
}

async function restoredOutbox() {
  const { $, check, until, stored, saved, ready, search } = test;
  await ready();
  await until(() => !$('#write-retry').hidden, 'recovered failed queue');
  check(!test.posts.some(op => op.op_id === 'foreign'), 'replayed another catalog’s edits');
  localStorage.removeItem('soret.outbox.other-epoch.foreign');
  check(stored()[0]?.op_id === sessionStorage.retryId, 'pending intent lost across reload');
  search('AAA.png');
  await until(() => $('.tile[aria-selected=true] .tile-rating')?.textContent.length === 5, 'restored optimistic rating');
  delete sessionStorage.offline;
  await test.reconnect();
  await saved();
  const last = test.posts.at(-1);
  const { state } = await (await test.nativeFetch('/api/photos/' + last.photo_id)).json();
  check(last.op_id === sessionStorage.retryId && state.rating === 5 && state.flag === 'Reject', 'durable retry failed');
  return 'H2 durable outbox retained original op_id and rating across a real page reload';
}

async function acknowledgements() {
  const { $, check, until, key, stored, saved, posts, search } = test;
  test.loseAck = true;
  key('6');
  await until(() => !$('#write-retry').hidden, 'lost acknowledgement');
  const [pending] = stored();
  check(test.status === 'applied' && pending.op_id === posts.at(-1).op_id, 'lost acknowledged edit');
  test.loseAck = false;
  $('#write-retry button').click();
  await saved();
  check(test.status === 'duplicate' && posts.at(-1).op_id === pending.op_id, 'expected idempotent retry');
  test.reject = true;
  key('1');
  await saved();
  test.reject = false;
  check(test.status === 'rejected' && $('#write-retry').hidden, 'HTTP 400 rejection treated as retryable');
  await until(() => $('.tile[aria-selected=true] .tile-rating')?.textContent.length === 5, 'rejection reconciled');
  const normal = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new Error('storage quota exceeded'); };
  test.offline = true;
  key('u');
  await until(() => !$('#write-retry').hidden, 'in-memory retry');
  Storage.prototype.setItem = normal;
  check(!stored().length && $('#write-retry span').textContent.includes('tab open'), 'missing memory-only warning');
  const id = posts.at(-1).op_id;
  search('AAA.png');
  await until(() => $('.tile[aria-selected=true]')?.dataset.flag === 'None', 'in-memory overlay');
  test.offline = false;
  $('#write-retry button').click();
  await saved();
  check(posts.at(-1).op_id === id && test.status === 'applied', 'memory-only retry lost edit');
  check(!test.failures.length, test.failures);
  return 'H2 epoch isolation, lost acknowledgement → duplicate, HTTP 400 rejection, memory-only Retry';
}

async function streaming() {
  const { $, check, until, sleep, externalEdit } = test;
  await until(() => test.source?.readyState === EventSource.OPEN && test.pages === 1, 'SSE + held snapshot');
  await externalEdit();
  await sleep(180);
  check(test.sync.length === 1 && test.pages === 1 && !test.aborted, 'sync ran before first snapshot');
  test.release = true;
  let seq;
  for (let i = 0; i < 24; i++) {
    seq = await externalEdit();
    await sleep(52);
  }
  check(test.completed >= 3 && $('.tile[aria-selected=true] .tile-name')?.textContent, 'starved grid during stream');
  const started = test.pages;
  await until(() => $('#connection').textContent.includes(seq.toLocaleString()), 'sync caught up');
  await sleep(850);
  check(!test.aborted && test.completed === test.pages && test.pages <= started + 1,
    'page coalescing: ' + JSON.stringify([started, test.pages, test.completed, test.aborted]));
  check(!test.failures.length, test.failures);
  test.slow = false;
  return 'H3 25 concurrent updates, ' + test.completed + ' slow pages completed, zero aborts, ' +
    (test.pages - started) + ' trailing refresh';
}

async function facetsAndReset() {
  const { $, check, until, sleep, key, externalEdit } = test;
  const sections = [...document.querySelectorAll('#facets details')];
  const cameras = sections.find(el => el.querySelector('summary').textContent === 'Cameras');
  const lenses = sections.find(el => el.querySelector('summary').textContent === 'Lenses');
  const summary = sections[0].querySelector('summary');
  summary.focus();
  check(key(' ') && key('Enter') && $('#loupe').hidden, 'summary keys opened Loupe');
  summary.click();
  cameras.querySelector('button[title="Show more"]').click();
  lenses.querySelector('button[title="Show more"]').click();
  const focused = cameras.querySelectorAll('button')[45];
  focused.focus();
  const before = test.facets;
  await externalEdit();
  await until(() => test.facets > before, 'facet update');
  await sleep(180);
  check(!sections[0].open && document.activeElement === focused && focused.isConnected, 'lost sidebar focus or details state');
  check([cameras, lenses].every(el => el.querySelectorAll('button small').length === 60), 'lost Show more state');
  const requests = test.sync.length;
  test.reset = true;
  await externalEdit();
  await until(() => test.sync.length >= requests + 2 && $('#connection').classList.contains('live'), 'reset and reprobe');
  await sleep(200);
  const after = test.sync.slice(requests);
  check(after.length === 2 && after[0].includes('epoch=') && after[1] === '/api/sync?since=0&limit=1',
    'reset should perform exactly one fresh probe: ' + after.join(', '));
  check(!test.failures.length, test.failures);
  return 'M6/L2/H4 retained 60 cameras and 60 lenses, focus, summary controls, one probe after reset_required';
}

async function recoveryAndTrash() {
  const { $, ready, until, check, search, key, saved, sleep, posts } = test;
  await ready();
  await until(() => $('.tile.unavailable'), 'failed thumbnail');
  test.thumbError = false;
  await test.reconnect();
  await until(() => !$('.tile.unavailable') && $('.tile img')?.naturalWidth, 'thumbnail recovery');
  search('AAA.png');
  await until(() => !$('#selection').hidden, 'trash target');
  key('Delete');
  await saved();
  check(!$('#undo').hidden, 'missing Undo');
  const before = posts.length;
  for (const mode of ['only', 'true']) {
    search('deleted:' + mode);
    await until(() => !$('#selection').hidden && $('#selection strong').textContent === 'AAA.png', 'trash grid');
    key('Delete');
    key('Backspace');
    await sleep(120);
    check(posts.length === before, 'deleted twice in ' + mode);
  }
  test.offline = test.readError = true;
  key('2');
  search('deleted:only');
  await until(() => !$('#write-retry').hidden && $('#toast span').textContent === 'fixture read failure', 'all three notices');
  check(!$('#undo').hidden, 'lost Undo during errors');
  test.offline = test.readError = false;
  $('#undo button').click();
  $('#write-retry button').click();
  await saved();
  const undo = posts.at(-1);
  check(undo.kind.SetDeleted[0] === false && undo.photo_id === posts[0].photo_id, 'wrong undo target');
  check(!test.failures.length, test.failures);
  return 'L5/L8/H2 thumbnail reconnect, both Trash filters, independent read error, Retry and Undo';
}

async function virtualScroll() {
  const { $, check, until, input, search, sleep } = test;
  test.large = true;
  const grid = $('#grid');
  grid.style.width = '360px';
  input('#size', 400);
  search('');
  await until(() => $('#count').textContent === (250000).toLocaleString(), 'large catalog');
  await sleep(150);
  check($('#canvas').offsetHeight === 12000000, 'canvas not capped');
  grid.scrollTop = grid.scrollHeight;
  await until(() => $('#photo-249999 .tile-name')?.textContent, 'last row');
  const last = $('#photo-249999').getBoundingClientRect(), viewport = grid.getBoundingClientRect();
  check(last.bottom <= viewport.bottom + 2 && last.bottom >= viewport.bottom - 25, 'last photo clipped');
  const above = $('#photo-249998').getBoundingClientRect();
  check(Math.abs(above.bottom + 9 - last.top) < 1, 'scaled tiles no longer line up');
  grid.scrollTop = grid.scrollHeight / 2;
  await until(() => [...document.querySelectorAll('.tile')].some(el =>
    Math.abs(Number(el.dataset.index) - 125000) < 8 && el.querySelector('.tile-name').textContent), 'middle row');
  check(!test.failures.length, test.failures);
  return 'L1 250,000 simulated rows, 12,000,000px canvas, full-size middle and last tiles reachable';
}


async function firstEdit() {
  const { $, check, ready, search, until, input, inspecting, key, sleep, saved } = test;
  await ready();
  test.holdWorker = true;
  test.advertiseSmart = false;
  search('alignment.png');
  await until(() => $('#count').textContent === '1' && $('#selection strong').textContent === 'alignment.png', 'large photo');
  key('d');
  await inspecting();
  const img = $('#preview');
  await until(() => test.startWorker && img.complete && img.naturalWidth === 2048, 'saved preview and stalled worker');
  const original = img.src;
  const read = CanvasRenderingContext2D.prototype.getImageData;
  let failed = false;
  CanvasRenderingContext2D.prototype.getImageData = function (...args) {
    if (this.canvas.width === 1200) {
      failed = true;
      throw new DOMException('pixel readback disabled', 'SecurityError');
    }
    return read.apply(this, args);
  };
  try {
    input('#s-exposure_ev', 1);
    await sleep(50);
    check(test.renders.length === 1 && test.renders[0].tone.exposure_ev === 1 && !test.proxy,
      'first edit waited for the Wasm worker');
    await until(() => img.src !== original && img.complete && img.naturalWidth === 1200, 'fallback JPEG');
    const copy = new Image();
    copy.src = img.src;
    await copy.decode();
    check(failed && !img.hidden && copy.naturalWidth === 1200, 'histogram error revoked the displayed image');
  } finally {
    CanvasRenderingContext2D.prototype.getImageData = read;
  }
  $('#s-exposure_ev').dispatchEvent(new Event('change'));
  await saved();
  await until(() => img.complete && img.naturalWidth === 2048, 'saved exposure');
  test.startWorker();
  await until(() => $('#engine').textContent === 'WASM · SDR', 'delayed worker');
  check(!test.failures.length, test.failures);
  return 'M-5/L-5 immediate server edit with stalled Wasm and failed JPEG histogram readback';
}

async function compareUpgrade() {
  const { $, check, until, key, workers } = test;
  const img = $('#preview'), canvas = $('#live-preview');
  const rect = el => {
    const { width, height, x, y } = el.getBoundingClientRect();
    return [width, height, x, y].join();
  };
  const pixel = () => canvas.getContext('2d').getImageData(0, 0, 1, 1).data[0];
  for (const scale of [1, 2]) {
    $('#zoom').click();
    const after = rect(img);
    check(img.getBoundingClientRect().width === 2048 * scale, 'wrong saved zoom');
    key('\\');
    await until(() => !canvas.hidden && canvas.width === 1200, 'zoomed Before proxy');
    check(rect(canvas) === after, 'Before moved at ' + scale * 100 + '% ' + rect(canvas) + ' vs ' + after);
    if (scale === 1) {
      const initial = pixel(), count = test.frames.length;
      test.advertiseSmart = true;
      await test.externalEdit();
      await until(() => workers[1]?.proxy && test.frames.length > count, 'replacement proxy while comparing');
      check(workers[0].closed && !$('#before-label').hidden && $('#compare').getAttribute('aria-pressed') === 'true',
        'upgrade dropped Before state');
      check(!canvas.hidden && pixel() === initial && rect(canvas) === after && !workers[1].recipes.at(-1).tone,
        'upgrade replaced Before with the saved exposure');
    }
    key('\\');
    await until(() => canvas.hidden && !img.hidden && img.complete, 'return to saved image');
    check(rect(img) === after && $('#before-label').hidden, 'After moved at ' + scale * 100 + '%');
  }
  check(!test.failures.length, test.failures);
  key('g');
  return 'M-3/M-4 upgrade retains Before pixels and label, 1200/2048 layouts match at 100% and 200%';
}

async function dragUpgrade() {
  const { $, check, until, search, key, inspecting, input, workers, saved } = test;
  test.advertiseSmart = false;
  search('alignment.png');
  await until(() => $('#count').textContent === '1' && !$('#selection').hidden, 'reopen JPEG photo');
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent === 'WASM · SDR', 'first proxy');
  const active = workers.at(-1), canvas = $('#live-preview');
  const slider = $('#s-exposure_ev');
  slider.dispatchEvent(new PointerEvent('pointerdown'));
  input('#s-exposure_ev', -1);
  await until(() => !canvas.hidden && active.recipes.length > 0, 'live draft');
  test.advertiseSmart = true;
  await test.externalEdit();
  await until(() => workers.at(-1) !== active && workers.at(-1).proxy, 'pending proxy mid-drag');
  const next = workers.at(-1);
  check(!active.closed && !next.recipes.length && !canvas.hidden && slider.value === '-1', 'premature engine swap');
  const count = test.frames.length;
  input('#s-exposure_ev', -1.5);
  await until(() => test.frames.length > count, 'last drag frame');
  check(active.recipes.at(-1).tone.exposure_ev === -1.5, 'drag switched engines');
  test.holdWrite = true;
  slider.dispatchEvent(new Event('change'));
  await until(() => active.closed && next.recipes.length && test.frames.length > count + 1, 'deferred proxy swap');
  check(next.recipes.at(-1).tone.exposure_ev === -1.5 && !canvas.hidden && slider.value === '-1.5',
    'replacement lost the pending draft');
  test.holdWrite = false;
  await saved();
  check(test.posts.at(-1).kind.SetRecipe[0].tone.exposure_ev === -1.5 && !test.failures.length, test.failures);
  key('g');
  return 'M-3 proxy swap waits for drag completion and re-renders the latest draft before save acknowledgement';
}

async function localDevelop() {
  const { $, check, ready, search, until, input, inspecting, key, sleep } = test;
  const hdr = location.search === '?hdr';
  const name = hdr ? 'DSC01459.ARW' : 'local.png';
  const engine = hdr ? 'WASM · HDR' : 'WASM · SDR';
  await ready();
  search(name);
  await until(() => $('#count').textContent === '1' && !$('#selection').hidden && $('#selection strong').textContent === name, 'local photo');
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent !== 'Loading…', 'worker start');
  check($('#engine').textContent === engine, 'expected ' + engine + ' ' + test.failures.join());
  const { width, height, ms } = test.proxy;
  check(test.proxy.hdr === hdr && Math.max(width, height) === (hdr ? 1200 : 512), 'wrong proxy');
  const chart = $('#histogram'), canvas = $('#live-preview');
  const start = performance.now(), histograms = new Set();
  const slider = $('#s-exposure_ev');
  slider.dispatchEvent(new PointerEvent('pointerdown'));
  for (let i = 0; i < 30; i++) {
    input('#s-exposure_ev', -1 + i / 10);
    await sleep(20);
    if (!canvas.hidden) histograms.add(chart.toDataURL());
  }
  await until(() => test.frames.length >= 3, 'local frames');
  check(histograms.size >= 3 && !canvas.hidden && canvas.width === width && canvas.height === height,
    'histogram or preview did not update');
  check(!test.renders.length, '/develop requested during ' + engine + ' drag');
  const times = test.frames.map((frame, i, frames) => frame.time - (i ? frames[i - 1].time : start));
  const first = times[0], median = times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
  const count = test.frames.length;
  if (hdr) check($('#clip-highlights').classList.contains('clipped') &&
    test.frames.at(-1).clipped > test.frames[0].clipped, 'highlight clipping indicator');
  slider.dispatchEvent(new Event('change'));
  await test.saved();
  check($('#s-sharpen_radius').value === '1' && $('#s-luma_detail').value === '50' &&
    $('#s-sharpen_masking').value === '0', 'invalid detail defaults');
  let exported = '';
  if (hdr) {
    // Intercept only the OS save dialog. Verify the exact bytes offered to the browser.
    const urls = new Map(), create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); urls.set(url, blob); return url; };
    URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
    let download;
    HTMLAnchorElement.prototype.click = function () { download = { url: this.href, name: this.download }; };
    $('#full-export').click();
    const then = performance.now();
    $('#download').click();
    await until(() => download, 'full-resolution export');
    const elapsed = performance.now() - then;
    const blob = urls.get(download.url);
    check(download.name === 'DSC01459.jpg' && blob.type === 'image/jpeg', 'invalid export');
    const image = await createImageBitmap(blob);
    check(image.width === 9504 && image.height === 6336, 'RAW export resolution');
    image.close();
    await until(() => !urls.has(download.url), 'export URL revocation');
    exported = ', 9504×6336 JPEG ' + blob.size + ' bytes in ' + elapsed.toFixed(1) + ' ms';
  }
  check(!test.failures.length, test.failures);
  key('g');
  return engine + ' ready in ' + ms.toFixed(1) + ' ms, ' + count + ' frames, ' + histograms.size +
    ' distinct histograms, first ' + first.toFixed(1) + ' ms, median interval ' + median.toFixed(1) +
    ' ms, zero /develop requests' + exported;
}

try {
  await seed();
  const { navigate, run } = await launch();
  await navigate();
  await run(coldStart);
  await run(filteredCulling);
  await run(uploadDuringDrag);
  await run(develop);
  await run(offlineRetry);
  await navigate('?reload');
  await run(restoredOutbox);
  await run(acknowledgements);
  await navigate('?slow');
  await run(streaming);
  await run(facetsAndReset);
  await navigate('?thumb');
  await run(recoveryAndTrash);
  await run(virtualScroll);
  await copyFile(new URL('../soret.wasm', import.meta.url), join(web, 'soret.wasm'));
  const upload = (name, body) => fetch(base + '/api/upload?filename=' + name, {
    method: 'POST', body, headers: { 'X-Soret-Client': '1' },
  });
  assert.ok((await upload('alignment.png', png(115, 2048, 1365))).ok);
  await navigate('?upgrade');
  await run(firstEdit);
  await run(compareUpgrade);
  await run(dragUpgrade);
  assert.ok((await upload('local.png', png(99))).ok);
  await navigate('?sdr');
  await run(localDevelop);
  if (process.env.SORET_RAWS_DIR) {
    const name = 'DSC01459.ARW';
    const raw = await upload(name, await readFile(join(process.env.SORET_RAWS_DIR, name)));
    assert.ok(raw.ok && (await raw.json()).meta.smart_preview_key);
    await navigate('?hdr');
    await run(localDevelop);
  }
} finally {
  socket?.close();
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
    const stopped = once(browser, 'exit');
    browser.kill();
    await stopped;
  }
  await stop();
  await rm(temp, { recursive: true, force: true });
}
