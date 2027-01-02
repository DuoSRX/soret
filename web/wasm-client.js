import * as api from './api.js';

// A worker lifetime is the cancellation boundary for a fetch, a synchronous
// Wasm decode/render, and the retained linear proxy, even mid-render.
class WorkerChannel {
  #worker;
  #token = 0;
  #pending = new Map();

  constructor() {
    try {
      this.#worker = new Worker(new URL('./wasm-worker.js', import.meta.url), { type: 'module' });
      this.#worker.onerror = event => {
        event.preventDefault();
        this.close();
      };
      this.#worker.onmessageerror = () => this.close();
      this.#worker.onmessage = ({ data: { token, result, error, recoverable } }) => {
        if (error && !recoverable) return this.close();
        this.#pending.get(token)?.(error ? null : result);
        this.#pending.delete(token);
      };
    } catch {
      this.close();
    }
  }

  get active() { return Boolean(this.#worker); }

  send(message) {
    if (!this.#worker) return Promise.resolve(null);
    return new Promise(resolve => {
      const token = ++this.#token;
      const timer = setTimeout(() => this.close(), 30000);
      this.#pending.set(token, result => { clearTimeout(timer); resolve(result); });
      try { this.#worker.postMessage({ token, ...message }); }
      catch { this.close(); }
    });
  }

  close() {
    this.#worker?.terminate();
    this.#worker = null;
    for (const resolve of this.#pending.values()) resolve(null);
    this.#pending.clear();
  }
}

export class LocalDeveloper {
  #image = new WorkerChannel();
  #geometry;
  #geometryRestarts = 0;
  #initialized = false;

  constructor(photo) {
    this.id = photo.id;
    this.ready = this.#image.send({ url: api.photoPath(photo.id) + '/smart-preview' }).then(meta => {
      this.#initialized = Boolean(this.#image.active && meta);
      return this.#initialized ? meta : null;
    });
  }

  async pickWB(recipe, x, y) {
    if (!await this.ready) return null;
    return this.#image.send({ recipe, mode: 'pick', x, y });
  }

  async auto(recipe, mode) {
    if (!await this.ready) return null;
    return this.#image.send({ recipe, mode });
  }

  async render(recipe, signal) {
    // The server owns imported LUTs. Use /develop for these drafts.
    if (recipe.color?.lut_key || !this.#initialized || signal.aborted) return null;
    return this.#image.send({ recipe });
  }

  async #local(message, signal, fallback) {
    if (this.#initialized && this.#image.active) {
      let worker = this.#image;
      if (message.mode === 'map') {
        if (!this.#geometry) this.#geometry = new WorkerChannel();
        else if (!this.#geometry.active && this.#geometryRestarts < 3) {
          this.#geometryRestarts++;
          this.#geometry = new WorkerChannel();
        }
        worker = this.#geometry;
      }
      const result = await worker.send(message);
      if (result) return result;
    }
    signal?.throwIfAborted();
    return fallback();
  }

  suggestSpotSource(recipe, x, y, radius, signal) {
    return this.#local({ mode: 'spot', recipe, x, y, radius }, signal,
      () => api.suggestSpotSource(this.id, recipe, x, y, radius, signal));
  }

  renderMaskOverlay(recipe, maskIndex, signal) {
    return this.#local({ mode: 'overlay', recipe, maskIndex }, signal,
      async () => createImageBitmap(await api.renderMaskOverlay(this.id, recipe, maskIndex, signal)));
  }

  pickColorRange(recipe, x, y, maskIndex, signal) {
    return this.#local({ mode: 'color', recipe, x, y, maskIndex }, signal,
      () => api.pickColorRange(this.id, recipe, x, y, maskIndex, signal));
  }

  mapCoords(crop, srcW, srcH, x, y, toSource, signal) {
    return this.#local({ mode: 'map', crop, srcW, srcH, x, y, toSource }, signal,
      () => api.mapCoords(this.id, crop, x, y, toSource, signal));
  }

  close() {
    this.#initialized = false;
    this.#geometry?.close();
    this.#image.close();
  }
}
