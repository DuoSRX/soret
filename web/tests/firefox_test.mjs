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
    const errors = await send('script.evaluate', { target: { context }, expression: 'JSON.stringify(test.failures)', awaitPromise: false });
    assert.equal(errors.result.value, '[]', fn.name + ' browser errors');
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
    sync: [], pages: 0, completed: 0, aborted: 0, facets: 0, posts: [], batches: [], writes: 0, maxWrites: 0,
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
      const requests = new Map();
      this.requests = requests;
      const start = performance.now();
      this.addEventListener('message', ({ data }) => {
        if (data.error === 'Wasm unavailable') t.wasmMissing = true;
        else if (data.error) t.failures.push(data.error);
        else if (data.result.histogram) {
          if (t.capture) t.capture.push({ ...data.result, crop: requests.get(data.token)?.crop });
          const { histogram, width, height } = data.result;
          for (const key of ['r', 'g', 'b', 'luma']) {
            const bins = histogram[key];
            check(bins.length === 256 && bins.reduce((a, b) => a + b, 0) === width * height, 'invalid ' + key + ' bins');
          }
          t.frames.push({ time: performance.now(), clipped: histogram.clipped_highlights });
        } else if (data.result.tone) t.autoResult = data.result;
        else if ('temp' in data.result || data.result.unusable) t.pick = data.result;
        else this.proxy = t.proxy = { ...data.result, ms: performance.now() - start };
      });
    }
    postMessage(message) {
      if (message.url && t.holdWorker) {
        t.holdWorker = false;
        t.startWorker = () => super.postMessage(message);
        return;
      }
      if (message.recipe) { this.recipes.push(message.recipe); this.requests.set(message.token, message.recipe); }
      super.postMessage(message);
    }
    terminate() {
      this.closed = true;
      super.terminate();
    }
  };
  addEventListener('securitypolicyviolation', event => t.failures.push('CSP: ' + event.violatedDirective + ' ' + event.blockedURI));
  const consoleError = console.error;
  console.error = (...args) => { t.failures.push(args.join(' ')); consoleError.apply(console, args); };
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
  t.externalEdit = async (photo_id = '2'.padStart(64, '0'), kind = { SetDeleted: { 0: false } }, timestamp_ms = Date.now()) => {
    const op = {
      op_id: crypto.randomUUID(), client_id: 'fixture', timestamp_ms, photo_id, kind,
    };
    const res = await nativeFetch('/api/ops', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [op] }),
    });
    check(res.ok, 'external edit rejected');
    const result = await res.json();
    check(result.results[0].status === 'applied', 'external edit did not apply');
    return result.seq;
  };
  window.fetch = async (path, options = {}) => {
    if (path.endsWith('/wb-pick')) t.serverPick = JSON.parse(options.body);
    if (path === '/api/export/batch') t.batchOptions = JSON.parse(options.body);
    if (path === '/api/stacks/auto') t.stackOptions = JSON.parse(options.body);
    if (path.endsWith('/auto')) t.autoCalls = (t.autoCalls || 0) + 1;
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
      t.batches.push(JSON.parse(options.body).ops);
      const [op] = t.batches.at(-1);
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

async function virtualCopyEvent() {
  const { $, check, ready, until, nativeFetch } = test;
  await ready();
  const { total, items } = await (await nativeFetch('/api/photos?limit=1')).json();
  check($('#count').textContent === total.toLocaleString(), 'unexpected initial grid count');
  const op = {
    op_id: crypto.randomUUID(), client_id: 'other-client', timestamp_ms: Date.now(),
    photo_id: 'f'.repeat(64), kind: { CreateVirtualCopy: { source_id: items[0].id, copy_label: 'Variant' } },
  };
  const response = await nativeFetch('/api/ops', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [op] }),
  });
  check(response.ok, 'virtual copy rejected');
  await until(() => $('#count').textContent === (total + 1).toLocaleString(), 'SSE virtual copy');
  return 'SSE refreshes the unfiltered grid for a new virtual copy';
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
  key('f');
  await until(() => $('#filmstrip button:nth-child(2)'), 'detached strip');
  const target = $('#filmstrip button:nth-child(2)');
  const filename = target.title;
  target.click();
  await until(() => $('#viewer-name').textContent === filename, 'detached filmstrip click');
  key('g');
  key('e');
  await inspecting();
  check(!$('#filmstrip').hidden, 'forgot strip preference');
  key('f');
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
  $('#auto-tone').click();
  await until(() => test.autoCalls > 0 && posts.at(-1).kind.SetRecipe?.[0].color.vibrance !== 12, 'Auto server fallback');
  await saved();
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

async function geometryPixels() {
  const { $, until, key, check, search, input, saved, inspecting, nativeFetch } = test;
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const ctx = canvas.getContext('2d'), image = ctx.createImageData(640,480);
  for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) {
    const border = !x || !y || x === 639 || y === 479;
    image.data.set(border ? [255,255,255,255] : [12+x/4,10+y/3,15+(x+y)/7,255], (640*y+x)*4);
  }
  ctx.putImageData(image, 0, 0);
  const body = await new Promise(resolve => canvas.toBlob(resolve));
  const res = await nativeFetch('/api/upload?filename=coordinates.png', {
    method: 'POST', body, headers: { 'X-Soret-Client': '1' },
  });
  check(res.ok, 'gradient upload');
  search('coordinates.png');
  await until(() => $('#selection strong').textContent === 'coordinates.png' && !$('#selection').hidden, 'coordinates');
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent.startsWith('WASM'), 'gradient worker');
  const layer = $('#crop-overlay');
  const drag = (handle, dx, dy) => {
    const el = $('[data-handle="' + handle + '"]'), rect = layer.getBoundingClientRect();
    for (const [type, u, v] of [['pointerdown',0,0],['pointermove',dx,dy],['pointerup',dx,dy]]) {
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 13, button: 0,
        clientX: rect.left + layer.clientWidth*u, clientY: rect.top + layer.clientHeight*v }));
    }
  };
  const frame = async (action, match) => {
    test.capture = [];
    test.holdWrite = true;
    action();
    for (let n = 0; n < 130 && !test.capture.some(f => match(f)); n++) await test.sleep(20);
    check(test.capture.some(f => match(f)), 'Missing ' + match + ' from ' + JSON.stringify(test.capture.map(f => [f.width, f.height, f.crop])) + ' errors ' + test.failures);
    const f = test.capture.find(f => match(f));
    test.capture = null;
    test.holdWrite = false;
    return f;
  };
  for (const angle of [4.5,10,30]) {
    key('c');
    $('#crop-reset').click();
    await until(() => layer.clientWidth > 0 && $('#live-preview').width === 640, 'frame size');
    // Starting from the whole frame, a clamped sample would streak the
    // white border into the developed crop. Allow for JPEG ringing.
    await frame(() => input('#straighten', angle), f => f.crop.angle_deg === angle && f.width === 640);
    const fitted = await frame(() => key('Enter'), f => f.width < 640 && f.crop.angle_deg === angle);
    for (let p = 0; p < fitted.rgba.length; p += 4) {
      check(Math.min(fitted.rgba[p], fitted.rgba[p+1], fitted.rgba[p+2]) < 205, 'smeared border ' + angle);
    }
    await saved();
    key('c');
    $('#crop-reset').click();
    await until(() => layer.clientWidth > 0 && $('#live-preview').width === 640, 'reset frame');
    drag('nw', .30, .175);
    drag('se', -.30, -.475);
    const full = await frame(() => input('#straighten', angle), f => f.crop.angle_deg === angle && f.width === 640);
    const box = $('#crop-box').style;
    const left = Math.round(6.4 * parseFloat(box.left)), top = Math.round(4.8 * parseFloat(box.top));
    check(Math.abs(left-192) < 3 && Math.abs(top-84) < 3, 'off-center coordinates ' + left + ' ' + top);
    const before = test.posts.length;
    for (const k of ['ArrowLeft','ArrowRight','Backspace','Delete']) key(k);
    check(test.posts.length === before && !layer.hidden, 'draft lost or photo trashed');
    const after = await frame(() => key('Enter'), f => f.width < 400 && f.crop.angle_deg === angle);
    await saved();
    let worst = 0, total = 0;
    for (let y = 0; y < after.height; y++) for (let x = 0; x < after.width; x++) for (let ch = 0; ch < 3; ch++) {
      const delta = Math.abs(after.rgba[4*(y*after.width+x)+ch]-full.rgba[4*((y+top)*640+x+left)+ch]);
      worst = Math.max(worst, delta);
      total += delta;
    }
    check(worst <= 5 && total/(3*after.width*after.height) < .65, 'overlay mismatch ' + angle + '° ' + worst);
    key('c');
    check(Math.abs(6.4 * parseFloat(box.left)-left) < 1 && Math.abs(4.8 * parseFloat(box.top)-top) < 1, 'reopen shifted');
    key('Escape');
    for (const tool of ['flip_h','flip_v']) {
      const flip = await frame(() => $('[data-tool="' + tool + '"]').click(), f => f.crop[tool] && f.crop.angle_deg === -angle);
      for (let y = 0; y < after.height; y++) for (let x = 0; x < after.width; x++) {
        const u = tool === 'flip_h' ? after.width-x-1 : x, v = tool === 'flip_v' ? after.height-y-1 : y;
        for (let ch = 0; ch < 3; ch++) check(Math.abs(after.rgba[4*(y*after.width+x)+ch] -
          flip.rgba[4*(v*after.width+u)+ch]) <= 1, 'wrong flip at ' + angle);
      }
      $('[data-tool="' + tool + '"]').click();
      await saved();
    }
  }
  $('[data-tool="reset"]').click();
  input('#s-vertical', 60, true);
  await saved();
  const base = await frame(() => input('#s-horizontal', 60, true), f => f.crop.horizontal === 60 && f.crop.vertical === 60);
  await saved();
  const { width: w, height: h } = base;
  for (const [tool, inverse, map] of [
    ['flip_h', 'flip_h', (x, y) => [w-1-x, y]],
    ['flip_v', 'flip_v', (x, y) => [x, h-1-y]],
    ['cw', 'ccw', (x, y) => [h-1-y, x]],
    ['ccw', 'cw', (x, y) => [y, w-1-x]],
  ]) {
    const turn = tool === 'cw' || tool === 'ccw';
    const result = await frame(() => $('[data-tool="' + tool + '"]').click(),
      f => turn ? f.crop.turns === (tool === 'cw' ? 1 : 3) : f.crop[tool]);
    check(result.width === (turn ? h : w) && result.height === (turn ? w : h), 'keystone dimensions ' + tool);
    let worst = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const [u, v] = map(x, y);
      for (let ch = 0; ch < 3; ch++) {
        const delta = Math.abs(base.rgba[4*(y*w+x)+ch] - result.rgba[4*(v*result.width+u)+ch]);
        worst = Math.max(worst, delta);
      }
    }
    check(worst <= 1, 'keystone ' + tool + ' max error ' + worst + '/255');
    $('[data-tool="' + inverse + '"]').click();
    await saved();
  }
  input('#s-distortion', 17, true);
  key('c');
  $('#crop-reset').click();
  key('Enter');
  await saved();
  check($('#s-distortion').value === '17' && $('#s-vertical').value === '0' && $('#s-horizontal').value === '0',
    'crop reset changed distortion or retained perspective');
  key('g');
  return 'Wasm pixels for keystone flips and turns (≤1/255), straightening, draft protection and crop reset';
}

async function gradingPixels() {
  const { $, key, check, until, nativeFetch, search, inspecting, saved } = test;
  const chart = document.createElement('canvas'), ctx = chart.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, chart.width, chart.height);
  const body = await new Promise(resolve => chart.toBlob(resolve));
  check((await nativeFetch('/api/upload?filename=neutral.png', {
    method: 'POST', body, headers: { 'X-Soret-Client': '1' },
  })).ok, 'upload neutral');
  search('neutral.png');
  await until(() => $('#selection strong').textContent === 'neutral.png' && !$('#selection').hidden, 'gray target');
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent.startsWith('WASM'), 'gray worker');
  $('#grading [data-name="midtones"]').click();
  const hue = values => {
    const [r,g,b] = [...values].slice(0,3).map(v => v/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
    const l = Math.cbrt(.41222147*r+.53633254*g+.05144599*b);
    const m = Math.cbrt(.21190350*r+.68069955*g+.10739696*b);
    const s = Math.cbrt(.08830246*r+.28171884*g+.62997870*b);
    return Math.atan2(.02590404*l+.78277177*m-.80867577*s, 1.97799850*l-2.42859221*m+.45059371*s)*180/Math.PI;
  };
  const disk = $('#wheel'), rect = disk.getBoundingClientRect();
  const bitmap = $('#wheel canvas').getContext('2d');
  for (let step = 0; step < 12; step++) {
    const x = .65*Math.cos(step*Math.PI/6), y = .65*Math.sin(step*Math.PI/6);
    const u = (x+1)/2, v = (y+1)/2;
    const painted = hue(bitmap.getImageData(u*300, v*300, 1, 1).data);
    test.capture = [];
    test.holdWrite = true;
    for (const type of ['pointerdown','pointerup']) disk.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 3, button: 0, clientX: rect.left + rect.width*u, clientY: rect.top + rect.height*v,
    }));
    await until(() => test.capture.length, 'graded pixels');
    const rendered = hue(test.capture.at(-1).rgba.subarray(0,3));
    const d = Math.abs(painted-rendered);
    check(Math.min(d,360-d) < 3.5, 'wheel ' + painted + ' vs ' + rendered);
    test.holdWrite = false;
    await saved();
  }
  test.capture = null;
  key('g');
  return 'Wasm gray tint agrees with painted OKLCH at 12 hues';
}

async function rangeAndMembership() {
  const { $, until, key, check, search, saved, sleep } = test;
  search('frame-0');
  await until(() => $('#photo-0 .tile-name')?.textContent && $('#count').textContent === (99998).toLocaleString(), 'range catalog');
  $('#photo-0').click();
  const grid = $('#grid');
  const cols = [...grid.querySelectorAll('.tile')].filter(el =>
    el.getBoundingClientRect().top === $('.tile').getBoundingClientRect().top).length;
  grid.scrollTop = Math.floor(620 / cols) * ($('.tile').offsetHeight + 9);
  await until(() => $('#photo-620 .tile-name')?.textContent && !$('#photo-620').classList.contains('pending'), 'far tile');
  $('#photo-620').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
  await until(() => $('#batch-actions').textContent.includes('621 selected'), 'unloaded pages selected');
  key('p');
  await saved();
  const ids = new Set(test.batches.at(-1).map(op => op.photo_id));
  check(ids.size === 621, 'partial range');
  search('frame-0 flag:pick');
  await until(() => $('#photo-1 .tile-name')?.textContent && !$('#photo-1').classList.contains('pending'), 'pick filter');
  $('#photo-0').click();
  $('#photo-1').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
  key('u');
  await saved();
  const removed = test.batches.at(-1);
  check(removed.length === 2 && $('#batch-actions').hidden, 'stale marks');
  await sleep(350);
  const n = test.posts.length;
  key('4');
  await saved();
  check(test.posts.slice(n).every(op => removed.every(p => p.photo_id !== op.photo_id)), 'mutated hidden photos');
  return '621-photo range across unloaded pages and filtered selection pruning';
}

async function darkroom() {
  const { $, check, until, key, input, search, saved, inspecting } = test;
  const chord = (key, shiftKey = false) => document.dispatchEvent(
    new KeyboardEvent('keydown', { key, shiftKey, ctrlKey: true, bubbles: true, cancelable: true }));
  const drag = (selector, x, y, dx, dy) => {
    const target = $(selector), rect = target.getBoundingClientRect();
    const emit = (type, u, v) => target.dispatchEvent(new PointerEvent(type, {
      pointerId: 11, button: 0, bubbles: true, cancelable: true,
      clientX: rect.left + x * rect.width + u, clientY: rect.top + y * rect.height + v,
    }));
    emit('pointerdown', 0, 0);
    emit('pointermove', dx, dy);
    emit('pointerup', dx, dy);
  };
  search('local.png');
  await until(() => $('#selection strong').textContent === 'local.png' && !$('#selection').hidden, 'darkroom target');
  key('d');
  await inspecting();
  $('#reset').click();
  await saved();
  const prior = test.posts.length;
  $('#s-contrast').closest('.slider').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await saved();
  check(test.posts.length === prior, 'neutral slider created an edit');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', shiftKey: true, bubbles: true }));
  await until(() => test.posts.length > prior, 'Shift+A');
  await saved();
  const ev = $('#s-exposure_ev').value;
  check(test.autoResult && ev !== '0' && !test.autoCalls && test.posts.length === prior+1, 'local Auto Tone');
  chord('z');
  await saved();
  check($('#s-exposure_ev').value === '0', 'single-step Undo Auto');
  chord('z', true);
  await saved();
  check($('#s-exposure_ev').value === ev, 'redo Auto');
  input('#s-temp', 55, true);
  await saved();
  $('#auto-wb').click();
  await until(() => $('#s-temp').value !== '55', 'Auto WB');
  await saved();
  check(!test.autoCalls && $('#s-exposure_ev').value === ev, 'Auto WB changed exposure or posted to server');
  $('#reset').click();
  await saved();
  key('c');
  await until(() => !$('#crop-overlay').hidden && $('#crop-overlay').clientWidth > 10, 'crop overlay');
  check(document.querySelectorAll('#crop-box i').length === 8, 'eight crop handles');
  $('#aspect [data-ratio="1"]').click();
  const box = () => $('#crop-box').getBoundingClientRect();
  const initial = box();
  drag('[data-handle="se"]', .5, .5, -30, -30);
  check(box().width < initial.width && Math.abs(box().width - box().height) < 2, 'locked crop shape');
  const left = box().left;
  drag('#crop-box', .5, .5, 12, 0);
  check(box().left > left, 'move crop');
  input('#straighten', 7.5);
  key('Enter');
  await saved();
  check($('#crop-overlay').hidden && $('#s-angle_deg').value === '7.5', 'crop apply');
  key('c');
  $('#crop-reset').click();
  $('[data-crop-tool="cw"]').click();
  $('[data-crop-tool="flip_h"]').click();
  check($('[data-crop-tool="flip_h"]').getAttribute('aria-pressed') === 'true', 'draft flip');
  key('Escape');
  check(!$('#loupe').hidden && $('#s-angle_deg').value === '7.5', 'cancel crop reset');
  chord('z');
  await saved();
  check($('#s-angle_deg').value === '0', 'undo crop');
  chord('z', true);
  await saved();
  check($('#s-angle_deg').value === '7.5', 'redo crop');
  $('#curves [data-name="red"]').click();
  drag('#curve', .4, .5, 10, -24);
  $('#mixer [data-name="aqua"]').click();
  input('#s-hsl-hue', 40, true);
  input('#s-hsl-luminance', -15, true);
  $('#grading [data-name="midtones"]').click();
  drag('#wheel', .5, .5, 44, 22);
  input('#s-grade-luminance', 20, true);
  input('#s-balance', -25, true);
  await saved();
  const target = test.posts.at(-1).photo_id;
  const current = async () => (await (await test.nativeFetch('/api/photos/' + target)).json()).state.recipe;
  const r = await current();
  check(r.curves.red.length === 3 && r.curves.red[1].y > .5 && r.color.hsl.aqua.hue === 40 &&
    r.color.hsl.aqua.luminance === -15 && r.color.grade.midtones.saturation > 50 &&
    r.color.grade.midtones.luminance === 20 && r.color.grade.balance === -25, 'advanced controls');
  const knot = r.curves.red[1], count = test.posts.length;
  drag('#curve', knot.x + .01, 1-knot.y, 1, 1);
  await saved();
  check(test.posts.length === count, 'selecting a point moved it');
  const curve = $('#curve'), rect = curve.getBoundingClientRect();
  for (const type of ['dblclick','contextmenu']) {
    curve.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true,
      clientX: rect.left + knot.x * rect.width, clientY: rect.top + (1-knot.y) * rect.height }));
    await saved();
    check((await current()).curves.red.length === 2, type + ' removal');
    chord('z');
    await saved();
  }
  drag('#curve', knot.x, 1-knot.y, 0, 0);
  $('#delete-point').click();
  await saved();
  check((await current()).curves.red.length === 2, 'delete curve knot');
  $('#presets').open = true;
  const shared = [{ name: 'Another window', recipe: r }];
  localStorage.setItem('soret.presets.v1', JSON.stringify(shared));
  $('#preset-name').value = 'Daily test';
  $('#save-preset').click();
  const select = $('#preset');
  check(select.options.length === 8 && select.options[6].text === 'Another window', 'lost another tab preset');
  localStorage.setItem('soret.presets.v1', JSON.stringify(JSON.parse(localStorage['soret.presets.v1']).slice(1)));
  window.dispatchEvent(new StorageEvent('storage', { key: 'soret.presets.v1' }));
  check(select.options.length === 7 && localStorage.getItem('soret.presets.v1').includes('Daily test'), 'custom preset saved');
  select.selectedIndex = 0;
  $('#use-preset').click();
  await saved();
  check($('#s-contrast').value === '16' && $('#s-angle_deg').value === '7.5', 'look preserved crop');
  select.selectedIndex = 6;
  select.dispatchEvent(new Event('change'));
  $('#use-preset').click();
  $('#delete-preset').click();
  await saved();
  check(select.options.length === 6 && (await current()).color.hsl.aqua.hue === 40, 'restore/delete preset');
  key('|');
  await until(() => !$('#split-image').hidden && $('#split-image').width > 0, 'wipe neutral frame');
  const old = $('#wipe').style.left;
  drag('#wipe', .5, .5, 38, 0);
  check($('#wipe').style.left !== old && $('#split-image').style.clipPath, 'drag wipe');
  input('#s-angle_deg', 8);
  check(!$('#split-image').hidden && $('#split-image').width > 0, 'split flickered during drag');
  input('#s-angle_deg', 7.5, true);
  await saved();
  key('|');
  chord('c', true);
  key('g');
  search('frame-00000');
  await until(() => $('#photo-3 .tile-name')?.textContent && $('#count').textContent === '8', 'batch grid');
  key('e');
  await inspecting();
  key('f');
  await until(() => $('#filmstrip img')?.naturalWidth, 'strip thumbnail');
  const name = $('#viewer-name').textContent;
  $('#filmstrip button:nth-child(2)').click();
  await until(() => $('#viewer-name').textContent !== name, 'filmstrip navigation');
  key('g');
  $('#photo-0').click();
  const click = (i, mods) => $('#photo-' + i).dispatchEvent(new MouseEvent('click', { bubbles: true, ...mods }));
  click(3, { shiftKey: true });
  click(1, { ctrlKey: true });
  const selected = () => document.querySelectorAll('.tile[aria-selected=true]').length;
  await until(() => selected() === 3, 'shift range and ctrl toggle');
  key('p');
  await saved();
  check(test.batches.at(-1).length === 3 && test.batches.at(-1).every(op => op.kind.SetFlag[0] === 'Pick'), 'batch pick');
  $('#advance').click();
  key('4');
  await saved();
  check(selected() === 3 && $('#batch-actions').textContent.includes('3 selected') &&
    test.batches.at(-1).length === 3, 'Auto-Advance cleared a batch selection');
  $('#advance').click();
  key('8');
  await saved();
  chord('v', true);
  await until(() => test.batches.at(-1).some(op => op.kind.SetRecipe), 'batch recipe');
  await saved();
  check(test.batches.at(-1).length === 3, 'one paste submission');
  for (const kind of ['AddTag', 'AddToAlbum']) {
    $('#batch-actions').click();
    $('#batch select').value = kind;
    $('#batch input').value = 'Night sky';
    $('#batch form').requestSubmit();
    await saved();
    check(test.batches.at(-1).length === 3 && test.batches.at(-1).every(op => op.kind[kind][0] === 'Night sky'), kind);
  }
  chord('a');
  await until(() => selected() === 8, 'select all loaded');
  key('Escape');
  await until(() => selected() === 1, 'clear multi-selection');
  chord('a');
  $('#batch-actions').click();
  $('#batch-trash').click();
  await saved();
  check(test.batches.at(-1).length === 8 && test.batches.at(-1).every(op => op.kind.SetDeleted[0]), 'batch trash');
  search('deleted:only frame-00000');
  await until(() => $('#count').textContent === '8' && $('#photo-3 .tile-name')?.textContent, 'batch trash view');
  const noDelete = test.posts.length;
  key('Delete');
  chord('a');
  key('Delete');
  check(test.posts.length === noDelete, 'Delete restored trash');
  $('#batch-actions').click();
  $('#batch-trash').click();
  await saved();
  check(test.batches.at(-1).length === 8 && test.batches.at(-1).every(op => !op.kind.SetDeleted[0]), 'batch restore');
  search('frame-00000 tag:"Night sky" album:"Night sky" stars:4 color:green flag:pick');
  await until(() => $('#count').textContent === '3', 'saved batch metadata and restored selection');
  check(!test.failures.length, test.failures);
  return 'Phase 3A crop, history, curves, HSL, grading, presets, split, filmstrip and batch actions';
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
  await navigate('?fallback-pick');
  await run(fallbackPick);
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
  await run(darkroom);
  await run(geometryPixels);
  await run(gradingPixels);
  await run(rangeAndMembership);
  if (process.env.SORET_RAWS_DIR) {
    const name = 'DSC01459.ARW';
    const raw = await upload(name, await readFile(join(process.env.SORET_RAWS_DIR, name)));
    assert.ok(raw.ok && (await raw.json()).meta.smart_preview_key);
    await navigate('?hdr');
    await run(localDevelop);
  }
  await navigate('?copy');
  await run(virtualCopyEvent);
  await navigate('?everyday');
  await run(browsing);
  await run(stackAndDate);
  await run(developTools);
  await run(delivery);
  await run(virtualEdit);
  await navigate('?preferences');
  await run(preferences);
  await run(unusablePick);
  await navigate('?stale');
  await run(stalePasteAndTrash);
  console.log('PASS zero console errors, uncaught exceptions, unhandled rejections or CSP violations');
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

async function fallbackPick() {
  const { $, check, key, ready, inspecting, until, search, saved, input } = test;
  await ready();
  search('frame-087784.png');
  await until(() => $('#count').textContent === '1', 'fallback target');
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent === 'Server' && $('#preview').naturalWidth, 'server preview');
  const sample = () => {
    const rect = $('#preview').getBoundingClientRect();
    $('#stage').dispatchEvent(new PointerEvent('pointerdown', { button: 0,
      clientX: rect.left + rect.width * .6, clientY: rect.top + rect.height * .4 }));
  };
  const width = $('#preview').naturalWidth;
  input('#s-left', .25, true);
  key('w');
  sample();
  check(!test.serverPick && !$('#pick-hint').hidden, 'sampled the previous crop mid-render');
  key('Escape');
  await saved();
  await until(() => $('#preview').naturalWidth === width * .75, 'cropped preview');
  $('#compare').click();
  await until(() => $('#preview').naturalWidth === width, 'uncropped Before');
  const writes = test.posts.length;
  key('w');
  sample();
  check(!test.serverPick && !$('#pick-hint').hidden, 'eyedropper sampled Before');
  await until(() => $('#preview').naturalWidth === width * .75, 'After restored');
  sample();
  await until(() => test.serverPick && test.posts.length > writes, 'HTTP white balance');
  await saved();
  check(Math.abs(test.serverPick.x - .6) < .01 && Math.abs(test.serverPick.y - .4) < .01 &&
    test.serverPick.recipe.crop.left === .25 && test.posts.length === writes + 1 && test.posts.at(-1).kind.SetRecipe,
    'wrong WB server coordinates or undo grouping');
  key('g');
  return 'WB eyedropper ignores stale and Before frames, then samples the cropped HTTP preview';
}

async function browsing() {
  const { $, check, ready, search, until, key, saved, inspecting } = test;
  await ready();
  const q = test.pairQuery = 'frame-0880 model:"Camera 25"';
  $('#sort').value = 'name_asc';
  $('#sort').dispatchEvent(new Event('change'));
  const select = test.selectPair = () => {
    $('#photo-0').click();
    $('#photo-1').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
  };
  const two = test.two = () => until(() => $('#count').textContent === '2' && $('#photo-1 .tile-name')?.textContent, 'two camera frames');
  search(q);
  await two();
  select();
  check(!$('#batch-export').hidden, 'missing batch tools');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'C', shiftKey: true, bubbles: true }));
  await until(() => $('#pair').open && [...document.querySelectorAll('#pair img')].filter(img => img.naturalWidth).length === 2, 'compare images');
  const [left, right] = document.querySelectorAll('.pair-pane');
  const a = left.querySelector('img'), b = right.querySelector('img');
  key('x');
  key('3');
  check(left.querySelector('.flag [data-color=Reject]').getAttribute('aria-pressed') === 'true' &&
    left.querySelector('.rating [data-color="3"]').getAttribute('aria-pressed') === 'true', 'default compare shortcuts');
  left.querySelector('.pair-frame').focus();
  right.querySelector('.pair-frame').focus();
  key('p');
  key('5');
  check(right.querySelector('.flag [data-color=Pick]').getAttribute('aria-pressed') === 'true' &&
    right.querySelector('.rating [data-color="5"]').getAttribute('aria-pressed') === 'true', 'focused compare shortcuts');
  key('u');
  key('0');
  check(right.querySelector('.flag [data-color=None]').getAttribute('aria-pressed') === 'true' &&
    right.querySelector('.rating [data-color="0"]').getAttribute('aria-pressed') === 'true', 'clear compare flag/rating');
  await saved();
  left.querySelector('[data-zoom="1"]').click();
  check(a.width === a.naturalWidth && a.width === b.width, '100% zoom');
  right.querySelector('[data-zoom="2"]').click();
  check(a.width === a.naturalWidth * 2 && a.width === b.width, 'locked 200% zoom');
  const frame = left.querySelector('.pair-frame'), origin = a.style.transform;
  for (const [type, x] of [['pointerdown', 100], ['pointermove', 144], ['pointerup', 144]]) {
    frame.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 125, pointerId: 5, button: 0 }));
  }
  check(a.style.transform !== origin && a.style.transform === b.style.transform, 'locked pan ' + a.style.transform);
  // A portrait pane has no horizontal travel, but must retain the shared
  // horizontal center when the next drag is purely vertical.
  const portrait = document.createElement('canvas');
  portrait.width = 100;
  portrait.height = 1000;
  b.src = portrait.toDataURL();
  await until(() => b.naturalWidth === 100 && b.width === 200, 'portrait pane');
  const panX = () => new DOMMatrix(getComputedStyle(a).transform).m41;
  const panned = panX();
  for (const [type, y] of [['pointerdown', 100], ['pointermove', 122], ['pointerup', 122]]) {
    right.querySelector('.pair-frame').dispatchEvent(new PointerEvent(type, { clientX: 125, clientY: y, pointerId: 6, button: 0 }));
  }
  check(panned > 0 && panX() === panned, 'portrait drag reset landscape pan');
  $('#pair-lock').click();
  left.querySelector('[data-zoom="0"]').click();
  check(a.width !== b.width, 'independent zoom');
  $('#pair-swap').click();
  check($('#panes').firstElementChild === right, 'swap');
  left.querySelector('.flag [data-color=Pick]').click();
  right.querySelector('.flag [data-color=Reject]').click();
  left.querySelector('.rating [data-color="4"]').click();
  await saved();
  const records = test.getPair = async () => (await (await test.nativeFetch('/api/photos?' +
    new URLSearchParams({ q, sort: 'name_asc' }))).json()).items.filter(p => !p.source_id);
  const photos = await records();
  check(photos[0].flag === 'Pick' && photos[0].rating === 4 && photos[1].flag === 'Reject' && photos[1].rating === 0,
    'compare edits leaked across selection ' + JSON.stringify(photos));
  $('#pair [data-close]').click();
  $('#photo-0').click();
  $('#advance').click();
  key('5');
  await saved();
  await until(() => $('#selection strong').textContent === photos[1].filename, 'grid auto-advance');
  $('#photo-0').click();
  key('e');
  await inspecting();
  $('#loupe-compare').click();
  await until(() => $('#panes .pair-pane:last-child strong')?.textContent === photos[1].filename, 'Loupe compare next');
  $('#pair [data-close]').click();
  key('p');
  await saved();
  await until(() => $('#viewer-name').textContent === photos[1].filename, 'Loupe auto-advance');
  $('#loupe-advance').click();
  key('g');
  const pill = test.pill = term => $('[data-filter="' + term + '"]').click();
  pill('stars:>=3');
  pill('stars:>=4');
  pill('flag:pick');
  await until(() => $('#count').textContent === '1', 'compound filter');
  const composed = q + ' stars:>=4 flag:pick';
  check($('#search').value === composed, 'clobbered quoted query ' + $('#search').value);
  $('#save-search').click();
  const n = test.posts.length;
  key('x');
  check(test.posts.length === n && $('#naming').open, 'shortcut leaked from naming dialog');
  $('#name-input').value = 'Shortlist';
  $('#name-apply').click();
  await saved();
  await until(() => $('#smart-albums button span')?.textContent === 'Shortlist', 'saved Smart Album');
  check(test.posts.at(-1).photo_id === '0'.repeat(64), 'wrong smart album target');
  search(q);
  await two();
  $('#smart-albums button').click();
  await until(() => $('#count').textContent === '1' && $('#search').value === composed, 'smart album query');
  $('#smart-albums button:last-child').click();
  await saved();
  await until(() => !$('#smart-albums button'), 'deleted Smart Album');
  pill('color:purple');
  pill('edited:true');
  pill('virtual:true');
  check($('#search').value === composed + ' color:purple edited:true virtual:true', 'composing quick filters');
  return 'Compare locked pan/zoom, unlock, swap, independent culling, Grid/Loupe advance, filters and Smart Albums';
}

async function stackAndDate() {
  const { $, check, key, until, saved, search, input, inspecting, two, getPair, selectPair, pairQuery } = test;
  search(pairQuery);
  await two();
  $('#photo-0').click();
  key('e');
  await inspecting();
  const n = test.posts.length;
  for (const field of ['#title', '#caption', '#captured-at']) {
    $(field).focus();
    for (const k of ['x','p','5','w','v','j','g','i']) key(k);
    $(field).blur();
  }
  check(!$('#loupe').hidden && test.posts.length === n && $('#hud').hidden && $('#pick-hint').hidden, 'metadata shortcut leak');
  input('#title', 'Evening sequence', true);
  input('#caption', 'First exposure', true);
  const date = $('#captured-at');
  date.focus();
  input('#captured-at', '2025-08-31T23:59:55', true);
  input('#captured-at', '2025-08-31T23:59:56', true);
  input('#captured-at', '2025-08-31T23:59:57', true);
  check(!test.stored().some(op => op.kind.SetCapturedAt), 'date steps queued intermediate edits');
  key('Enter');
  date.dispatchEvent(new FocusEvent('blur'));
  await saved();
  check(test.posts.slice(n).filter(op => op.kind.SetCapturedAt).length === 1, 'Enter must commit the date once');
  key('i');
  check(!$('#hud').hidden && $('#hud').textContent.includes('Evening sequence') &&
    $('#hud').textContent.includes('2025-08-31 23:59:57') && $('#hud').textContent.includes('Camera 25'), 'HUD ' + $('#hud').textContent);
  key('i');
  $('#next').click();
  await inspecting();
  date.focus();
  input('#captured-at', '2025-08-31T23:59:59', true);
  date.blur();
  // Headless Firefox can change activeElement without delivering focus events.
  date.dispatchEvent(new FocusEvent('blur'));
  await saved();
  key('g');
  const photos = await getPair();
  check(photos[0].title === 'Evening sequence' && photos[0].caption === 'First exposure' &&
    photos[1].captured_at === '2025-08-31T23:59:59', 'saved metadata');
  await until(() => $('#dates [title="date:2025-08"] small')?.textContent === '2', 'August facet');
  $('#dates [title="2025"]').click();
  await two();
  check($('#search').value.endsWith('date:2025'), 'year query');
  $('#dates [title="date:2025-08"]').click();
  await two();
  check($('#search').value === pairQuery + ' date:2025-08', 'month query');
  search(pairQuery);
  await two();
  selectPair();
  $('#batch-actions').click();
  $('#batch-shift').click();
  $('#hours').value = '1';
  $('#minutes').value = '-59';
  $('#seconds').value = '-55';
  $('#shift form').requestSubmit();
  $('#batch-actions').click();
  $('#batch-shift').click();
  check(!$('#shift').open, 'overlapping date shift allowed');
  await until(async () => (await getPair())[0].captured_at === '2025-09-01T00:00:02', 'batch shift');
  await saved();
  check((await getPair())[1].captured_at === '2025-09-01T00:00:04', 'batch shifts preserve deltas');
  $('#auto-stack').click();
  check($('#threshold').value === '2', 'default burst gap');
  $('#threshold').value = '3';
  $('#bursts form').requestSubmit();
  await until(() => $('#photo-1 .stack-count b')?.textContent === '2', 'auto-stack badge');
  check(test.stackOptions.threshold_secs === 3 && test.stackOptions.client_id, 'stack request');
  $('#collapse-stacks').click();
  await until(() => $('#count').textContent === '1' && $('#photo-0 .stack-count.cover'), 'collapsed cover');
  check($('#photo-0 .tile-name').textContent === photos[0].filename, 'initial highest-rated cover');
  $('#photo-0 .stack-count').click();
  await two();
  check(!$('#stack-banner').hidden && $('#search').value.startsWith('stack:'), 'stack expansion');
  const future = Date.now() + 60000;
  const member = (await getPair())[1];
  await test.externalEdit(member.id, { SetStack: { 0: member.stack_id } }, future);
  $('#photo-1').click();
  $('#make-cover').click();
  await until(() => test.posts.at(-1)?.kind.SetStackCover, 'make cover submitted');
  check(test.posts.at(-1).timestamp_ms > future, 'cover must beat clock-skewed membership');
  await saved();
  $('#stack-back').click();
  await until(() => $('#count').textContent === '1' && $('#photo-0 .tile-name')?.textContent === photos[1].filename, 'new cover');
  check($('#search').value === pairQuery, 'lost original filter');
  $('#photo-0 .stack-count').click();
  await two();
  $('#photo-1').click();
  check($('#batch-actions').hidden, 'unstack fixture should have a single active photo');
  $('#unstack').click();
  await until(() => test.posts.at(-1)?.kind.SetStack, 'unstack submitted');
  await saved();
  check(test.batches.at(-1).length === 2 && test.batches.at(-1).every(op => op.kind.SetStack[0] === null),
    'banner did not unstack all members');
  $('#stack-back').click();
  await two();
  check((await getPair()).every(p => !p.stack_id), 'unstack');
  $('#collapse-stacks').click();
  await two();
  selectPair();
  $('#stack-selected').click();
  await saved();
  await until(() => $('#photo-1 .stack-count b')?.textContent === '2', 'manual stack');
  return 'Editor keyboard guards, Title/Caption/Date, HUD, year/month filters, time shift and burst stack lifecycle';
}

async function developTools() {
  const { $, key, check, saved, input, until, inspecting, selectPair, nativeFetch, getPair } = test;
  const current = test.record = async id => (await nativeFetch('/api/photos/' + id)).json();
  const [first, second] = await getPair();
  $('#photo-0').click();
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent.startsWith('WASM') && $('#preview').naturalWidth, 'Wasm preview');
  const layer = $('#clip-layer'), worker = test.workers.at(-1);
  const n = worker.recipes.length, renders = test.renders.length;
  key('j');
  check(!layer.hidden && layer.width === 512 && worker.recipes.length === n && test.renders.length === renders, 'clipping rendered again');
  input('#s-exposure_ev', 5);
  await until(() => !$('#live-preview').hidden, 'live exposure');
  const pixel = () => [...layer.getContext('2d').getImageData(50, 50, 1, 1).data];
  check(pixel().join() === '255,0,0,255', 'live clipped highlight ' + pixel());
  input('#s-exposure_ev', 0, true);
  await until(() => pixel()[3] === 0, 'live overlay cleared');
  key('j');
  check(layer.hidden, 'clipping layer remained');
  input('#wb-preset', 'Cloudy', true);
  await saved();
  check($('#s-temp').value === '18' && $('#s-tint').value === '4', 'WB preset');
  const writes = test.posts.length;
  key('w');
  check(getComputedStyle($('#stage')).cursor === 'crosshair', 'no eyedropper cursor');
  const rect = ($('#live-preview').hidden ? $('#preview') : $('#live-preview')).getBoundingClientRect();
  $('#stage').dispatchEvent(new PointerEvent('pointerdown', { button: 0,
    clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }));
  await until(() => test.pick && test.posts.length > writes, 'Wasm WB pick');
  await saved();
  const wb = (await current(first.id)).state.recipe.wb;
  check(!test.serverPick && test.posts.length === writes + 1 && wb.temp === test.pick.temp && wb.tint === test.pick.tint, 'WB undo grouping');
  $('#undo-edit').click();
  await saved();
  check($('#s-temp').value === '18' && $('#s-tint').value === '4', 'WB undo');
  key('v');
  check(!$('#bw-mixer').hidden && document.querySelectorAll('#bw-mixer input').length === 8, 'B&W mode');
  input('#s-bw-blue', -10, true);
  $('#reset-bw').click();
  check($('#s-bw-blue').value === '0', 'B&W reset');
  for (const [k, value] of Object.entries({
    'bw-orange': -25, contrast: 22, texture: 35, grain_amount: 19, grain_size: 26, grain_roughness: 64,
    defringe_green: 18, defringe_purple: 20, vertical: 24, horizontal: -16, distortion: 12, balance: 11,
  })) input('#s-' + k, value, true);
  $('#s-lens_correction').click();
  $('#s-remove_ca').click();
  await saved();
  const from = (await current(first.id)).state.recipe;
  check(from.color.bw && from.color.bw_mix.orange === -25 && from.color.grade.balance === 11 && from.detail.texture === 35 &&
    from.detail.grain_amount === 19 && from.detail.grain_size === 26 && from.detail.grain_roughness === 64 &&
    from.crop.vertical === 24 && from.crop.horizontal === -16 && from.crop.distortion === 12 &&
    from.color.defringe_green === 18 && from.color.defringe_purple === 20 &&
    !from.optics.lens_correction && !from.optics.remove_ca, 'saved develop controls ' + JSON.stringify(from));
  $('#copy-settings').click();
  check(!$('#modules [name=crop]').checked, 'crop opted in by default');
  $('#settings-none').click();
  $('#modules [name=crop]').click();
  $('#settings-apply').click();
  $('#paste-settings').click();
  check($('#modules [name=crop]').checked && $('#modules [name=tone]').disabled &&
    !$('#settings-apply').disabled, 'crop-only copy left no pasteable settings checked');
  $('#settings [data-close]').click();
  $('#copy-settings').click();
  $('#settings-none').click();
  $('#modules [name=tone]').click();
  $('#settings-apply').click();
  $('#next').click();
  await inspecting();
  input('#s-left', .2, true);
  await saved();
  $('#paste-settings').click();
  check($('#modules [name=crop]').disabled && $('#modules [name=tone]').checked, 'copy choices were lost');
  $('#settings-apply').click();
  await saved();
  const to = (await current(second.id)).state.recipe;
  check(to.crop.left === .2 && to.tone.contrast === 22 && !to.color.bw && to.detail.texture === 0, 'single selective paste');
  input('#s-contrast', 37, true);
  await saved();
  $('#copy').click();
  key('g');
  selectPair();
  $('#batch-actions').click();
  $('#batch-settings').click();
  $('#settings-none').click();
  $('#modules [name=tone]').click();
  const before = test.posts.length;
  $('#settings-apply').click();
  await until(() => test.posts.length > before, 'batch selective settings');
  await saved();
  const after = (await current(first.id)).state.recipe;
  check(test.batches.at(-1).length === 2 && after.crop.vertical === 24 && after.crop.left === 0 &&
    after.tone.contrast === 37 && after.color.bw && (await current(second.id)).state.recipe.crop.left === .2,
    'batch paste replaced destination settings');
  return 'Wasm WB click and Undo, clipping during drags, B&W and grading, optics, grain, perspective and masked single/batch paste';
}

async function delivery() {
  const { $, check, until, input, selectPair, key, saved, sleep } = test;
  const urls = new Map(), create = URL.createObjectURL.bind(URL), click = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = blob => { const url = create(blob); urls.set(url, blob); return url; };
  let download;
  HTMLAnchorElement.prototype.click = function () { download = { name: this.download, blob: urls.get(this.href) }; };
  try {
    selectPair();
    // A cancelled export must not run against a half-saved batch.
    test.holdWrite = true;
    key('8');
    $('#batch-export').click();
    $('#download').click();
    await until(() => $('#export-status').textContent.includes('Waiting'), 'export waits for queue');
    $('#export [data-close]').click();
    await sleep(60);
    test.holdWrite = false;
    await saved();
    check(!test.batchOptions && !download, 'cancelled export reached the server');
    $('#batch-export').click();
    check($('#export').open && $('#export-format [value=tiff]').textContent === '16-bit TIFF', 'TIFF format missing');
    input('#export-preset', 'Print 16-bit TIFF', true);
    check($('#export-format').value === 'tiff' && $('#export-quality').disabled, 'TIFF preset');
    input('#export-edge', 'custom', true);
    $('#edge-pixels').value = '256';
    $('#strip-gps').click();
    $('#strip-metadata').click();
    check($('#strip-gps').disabled, 'strip all metadata must include GPS');
    $('#strip-metadata').click();
    const name = $('#export-preset-name'), remove = $('#delete-export-preset');
    name.focus();
    name.value = 'Temporary';
    check(!key('Enter') && $('#export').open && !$('#download').disabled && !test.batchOptions &&
      $('#export-preset').value === 'Temporary' && !name.value && !remove.disabled, 'Enter should only save a preset');
    remove.click();
    check(remove.disabled && $('#export-preset').value === 'Custom' &&
      !localStorage.getItem('soret.export-presets.v1').includes('Temporary'), 'custom preset deletion');
    name.value = 'Private TIFF';
    $('#save-export-preset').click();
    check($('#export-preset').value === 'Private TIFF', 'custom export preset');
    input('#export-preset', 'Web 2048px JPEG 85 (No GPS)', true);
    check(remove.disabled && $('#export-quality').value === '85' && $('#strip-gps').checked &&
      $('#export-edge').value === '2048', 'Web preset');
    input('#export-preset', 'Private TIFF', true);
    $('#download').click();
    check(!$('#export progress').hidden && $('#download').disabled, 'no export progress');
    await until(() => download || $('#export-status').textContent.includes('failed'), 'ZIP');
    check(download?.name === 'soret-export.zip' && download.blob.type === 'application/zip', 'ZIP ' + $('#export-status').textContent);
    const data = new DataView(await download.blob.arrayBuffer());
    check(data.getUint32(0, true) === 0x04034b50 && data.getUint16(data.byteLength - 12, true) === 2, 'invalid ZIP entries');
    const body = test.batchOptions;
    check(body.strip_gps && !body.strip_metadata && body.max_edge === 256 && body.photo_ids.length === 2 && body.format === 'tiff', 'wrong ZIP settings');
    await until(() => !$('#export').open, 'export closed');
  } finally {
    HTMLAnchorElement.prototype.click = click;
    URL.createObjectURL = create;
  }
  return 'Built-in/custom export presets, 16-bit TIFF, custom max edge, strip GPS, progress and two-entry ZIP download';
}

async function virtualEdit() {
  const { $, check, key, until, saved, input, inspecting, getPair, record, search } = test;
  const [first] = await getPair();
  $('#photo-0').click();
  $('#grid-copy').click();
  $('#name-input').value = 'Monochrome';
  $('#name-apply').click();
  await until(() => test.posts.at(-1)?.kind.CreateVirtualCopy, 'copy submit');
  await saved();
  const op = test.posts.at(-1);
  check(/^[a-f0-9]{64}$/.test(op.photo_id) && op.kind.CreateVirtualCopy.source_id === first.id, 'bad virtual copy payload');
  search('virtual:true ' + first.filename);
  await until(() => $('#count').textContent === '1' && $('#photo-0 .copy-badge span')?.textContent === 'Monochrome', 'VC badge');
  check(!$('#photo-0 .copy-badge').hidden, 'VC badge hidden');
  key('d');
  await inspecting();
  check($('#s-contrast').value === '37' && $('#bw').getAttribute('aria-pressed') === 'true', 'VC did not inherit settings');
  input('#s-contrast', -48, true);
  await saved();
  check((await record(first.id)).state.recipe.tone.contrast === 37 &&
    (await record(op.photo_id)).state.recipe.tone.contrast === -48, 'master edited with copy');
  key('g');
  $('#advance').click();
  return 'VC label, random target, inherited recipe and independent development';
}

async function preferences() {
  const { $, check, ready } = test;
  await ready();
  check($('#advance').getAttribute('aria-pressed') === 'true', 'auto-advance did not persist');
  $('#advance').click();
  check(JSON.parse(localStorage.getItem('soret.export-presets.v1'))[0].strip_gps === true, 'export preference did not persist');
  return 'Auto-Advance and export preferences survive reload';
}

async function unusablePick() {
  const { $, check, key, search, until, inspecting, nativeFetch } = test;
  const patch = document.createElement('canvas');
  patch.width = 240;
  patch.height = 120;
  const ctx = patch.getContext('2d');
  ctx.fillRect(0, 0, 120, 120);
  ctx.fillStyle = 'white';
  ctx.fillRect(120, 0, 120, 120);
  const upload = await nativeFetch('/api/upload?filename=extremes.png', {
    method: 'POST', headers: { 'X-Soret-Client': '1' }, body: await new Promise(resolve => patch.toBlob(resolve)),
  });
  check(upload.ok, 'clipped patch upload');
  search('extremes.png');
  await until(() => $('#count').textContent === '1', 'clipped sample');
  key('d');
  await inspecting();
  await until(() => $('#engine').textContent.startsWith('WASM') && $('#preview').naturalWidth, 'sample preview');
  $('#clipping').click();
  const layer = $('#clip-layer'), pixels = layer.getContext('2d');
  check([...pixels.getImageData(40, 40, 1, 1).data].join() === '0,0,255,255' &&
    [...pixels.getImageData(200, 40, 1, 1).data].join() === '255,0,0,255', 'shadow and highlight pixels');
  key('|');
  const split = $('#split-image'), warnings = $('#split-clip-layer');
  await until(() => !warnings.hidden && warnings.width === split.width, 'Before clipping warnings');
  check(warnings.style.clipPath && warnings.style.clipPath === split.style.clipPath &&
    [...warnings.getContext('2d').getImageData(40, 40, 1, 1).data].join() === '0,0,255,255', 'Before shadow warning');
  key('j');
  check(layer.hidden && warnings.hidden, 'split clipping toggle');
  key('j');
  check(!layer.hidden && !warnings.hidden, 'split clipping restore');
  key('|');
  check(warnings.hidden && !warnings.width, 'Before warning layer retained');
  const before = test.posts.length;
  $('#eyedropper').click();
  const rect = $('#preview').getBoundingClientRect();
  $('#stage').dispatchEvent(new PointerEvent('pointerdown', { button: 0,
    clientX: rect.left + rect.width * .75, clientY: rect.top + rect.height * .5 }));
  await until(() => test.pick?.unusable && $('#toast span').textContent.includes('clipped'), 'unusable WB patch notice');
  check(test.posts.length === before && !test.workers.at(-1).closed && !test.serverPick, 'unusable patch changed edits or engine');
  key('g');
  return 'Crushed shadows in blue, clipped highlights in red, unusable sample leaves recipe and worker intact';
}

async function stalePasteAndTrash() {
  const { $, check, key, ready, search, until, saved, inspecting, nativeFetch, externalEdit } = test;
  await ready();
  // Keep the loaded page at revision zero while a second client crops a
  // previously untouched destination. No local history or pending edits.
  test.source.close();
  const q = 'frame-09440';
  search(q);
  await until(() => $('#count').textContent === '10' && $('#photo-1 .tile-name')?.textContent, 'fresh targets');
  const { items } = await (await nativeFetch('/api/photos?q=' + q)).json();
  const [first, second] = items;
  const record = async id => (await nativeFetch('/api/photos/' + id)).json();
  check(second.recipe_rev === 0 && !$('#photo-1').classList.contains('edited'), 'expected a neutral grid summary');
  $('#photo-0').click();
  key('d');
  await inspecting();
  $('#copy-settings').click();
  $('#settings-none').click();
  $('#modules [name=tone]').click();
  $('#settings-apply').click();
  key('g');
  const recipe = (await record(second.id)).state.recipe;
  recipe.crop.left = .25;
  recipe.tone.contrast = 45;
  await externalEdit(second.id, { SetRecipe: { 0: recipe } });
  $('#photo-1').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
  $('#batch-actions').click();
  $('#batch-paste').click();
  await until(() => test.batches.at(-1)?.length === 2, 'paste to stale page');
  await saved();
  const after = (await record(second.id)).state.recipe;
  check(after.crop.left === .25 && after.tone.contrast === 0, 'selective paste erased the remote crop');

  const stack = crypto.randomUUID();
  await externalEdit(first.id, { SetStack: { 0: stack } });
  await externalEdit(second.id, { SetStack: { 0: stack } });
  await externalEdit(second.id, { SetDeleted: { 0: true } });
  search(first.filename);
  await until(() => $('#count').textContent === '1' && $('#photo-0 .stack-count b')?.textContent === '1', 'single visible member');
  check($('#photo-0 .stack-count').hidden, 'singleton stack badge');
  search(q + ' deleted:only');
  await until(() => $('#count').textContent === '1' && $('#photo-0 .stack-count b')?.textContent === '2', 'trashed member');
  $('#photo-0 .stack-count').click();
  await until(() => $('#count').textContent === '2', 'expanded stack from Trash');
  check($('#search').value.includes('deleted:all'), 'trashed member omitted from expanded stack');
  search('stack:' + stack + ' ' + first.filename);
  await until(() => $('#count').textContent === '1' && !$('#unstack').disabled, 'filtered stack');
  $('#unstack').click();
  await until(() => test.posts.at(-1)?.kind.SetStack, 'unstack filtered results');
  await saved();
  check(!(await record(first.id)).state.stack_id && !(await record(second.id)).state.stack_id,
    'unstack left a filtered or trashed member behind');
  return 'Zero-revision selective paste preserves remote crops, singleton badges, Trash expansion and filtered unstack';
}
