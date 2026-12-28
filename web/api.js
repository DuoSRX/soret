// Same-origin only. A retry reuses the serialized body, including operation IDs.
/** @typedef {{id:string,filename:string,width:number,height:number,is_raw:boolean,has_smart_preview:boolean,make:string,model:string,iso:number|null,captured_at:string|null,thumbhash_b64:string,rating:number,flag:string,color_label:string,recipe_rev:number}} PhotoSummary */
/** @typedef {{op_id:string,client_id:string,photo_id:string,timestamp_ms:number,kind:object|string,seq?:number}} SyncOp */

const uuid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');

function clientId() {
  const fallback = 'web-' + uuid();
  if (typeof window === 'undefined') return fallback;
  try {
    const key = 'soret.client';
    if (!localStorage.getItem(key)) localStorage.setItem(key, fallback);
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback; // Storage can be disabled in private browsing.
  }
}

const client = clientId();
let lastTime = 0;

/** @returns {SyncOp} */
export function operation(photo_id, name, value, after = 0) {
  lastTime = Math.max(lastTime + 1, after + 1, Date.now());
  return {
    photo_id, client_id: client, op_id: client + '-' + uuid(), timestamp_ms: lastTime,
    kind: name === 'ResetRecipe' ? name : { [name]: { 0: value } },
  };
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function request(url, options = {}, binary = false, send = fetch) {
  for (let attempt = 0; ; attempt++) {
    const res = await send(url, options);
    if (res.status === 503 && attempt < 5) {
      await res.body?.cancel();
      const wait = Number(res.headers.get('Retry-After')) * 1000 || 1000;
      await delay(Math.max(wait, 1000 * 2 ** attempt), options.signal);
      continue;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      const reason = data?.results?.find(r => r.error)?.error ?? data?.errors?.[0]
        ?? data?.detail ?? data?.message ?? data?.error ?? `HTTP ${res.status}`;
      throw Object.assign(new Error(reason), { status: res.status, data });
    }
    return binary ? res.blob() : res.json();
  }
}

const post = (url, data, signal, binary) => request(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data), signal,
}, binary);

export const photoPath = id => '/api/photos/' + encodeURIComponent(id);

/** @returns {Promise<{items:PhotoSummary[], total:number, seq:number, offset:number, limit:number, facets:object}>} */
export function fetchPhotos({ q = '', sort = 'date_desc', offset = 0, limit = 200 } = {}, signal) {
  return request('/api/photos?' + new URLSearchParams({ q, sort, offset, limit }), { signal });
}

export const fetchPhoto = (id, signal) => request(photoPath(id), { signal });
export const fetchFacets = (q = '', signal) =>
  request('/api/facets?' + new URLSearchParams({ q }), { signal });
export const fetchThumb = (id, rev, signal) =>
  request(`${photoPath(id)}/thumb?rev=${rev}`, { signal }, true);
export const fetchPreview = (id, rev, signal) =>
  request(`${photoPath(id)}/preview?rev=${rev}`, { signal }, true);
export const autoPhoto = (id, recipe, mode, signal) => post(photoPath(id) + '/auto', { recipe, mode }, signal);
export const renderDevelop = (id, recipe, signal, max_edge = 1200) =>
  post(photoPath(id) + '/develop', { recipe, max_edge }, signal, true);
export const exportPhoto = (id, recipe, format, quality, signal) =>
  post(photoPath(id) + '/export', { recipe, format, quality, max_edge: 0 }, signal, true);
export const importFolder = (path, recursive = true, signal) =>
  post('/api/import/folder', { path, recursive }, signal);

/** @param {SyncOp[]} ops */
export const submitOps = (ops, signal) => post('/api/ops', { ops }, signal);

/** @returns {Promise<{epoch:string, reset_required:boolean, seq:number, has_more:boolean, ops:SyncOp[]}>} */
export function fetchSync(since, epoch, signal, limit = 500) {
  const params = new URLSearchParams({ since });
  if (epoch) params.set('epoch', epoch);
  params.set('limit', limit);
  const timeout = AbortSignal.timeout(30000);
  return request('/api/sync?' + params, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
}

// Fetch has no upload progress event. Use the same retry and error handling for XHR.
function withProgress(onProgress) {
  return (url, { headers, body, signal }) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('POST', url);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = e => onProgress(e.loaded);
    xhr.onload = () => resolve(new Response(xhr.responseText, {
      status: xhr.status, headers: { 'Retry-After': xhr.getResponseHeader('Retry-After') || '1' },
    }));
    xhr.onerror = () => reject(new Error('Upload connection failed'));
    xhr.onabort = () => reject(signal?.reason || new DOMException('Cancelled', 'AbortError'));
    xhr.onloadend = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    xhr.send(body);
  });
}

export function uploadFile(file, onProgress, signal) {
  if (file.size > 256 * 1024 ** 2) throw new Error('File exceeds the 256 MiB upload limit');
  return request('/api/upload?' + new URLSearchParams({ filename: file.name }), {
    method: 'POST', headers: { 'X-Soret-Client': '1' }, body: file, signal,
  }, false, onProgress ? withProgress(onProgress) : fetch);
}

export function subscribeEvents(onChange, onDisconnect) {
  let source, retry;
  function connect() {
    source = new EventSource('/api/events');
    for (const type of ['connected', 'sync']) {
      source.addEventListener(type, e => onChange(JSON.parse(e.data).seq, type));
    }
    source.onerror = () => {
      onDisconnect();
      // Browsers reconnect a broken stream, but may close permanently on HTTP 503.
      if (source.readyState === EventSource.CLOSED) retry = setTimeout(connect, 2000);
    };
  }
  connect();
  return () => { clearTimeout(retry); source.close(); };
}
