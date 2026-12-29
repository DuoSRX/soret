import { photoPath } from './api.js';

// A worker lifetime is the cancellation boundary for a fetch, a synchronous
// Wasm decode/render, and the retained linear proxy, even mid-render.
export class LocalDeveloper {
  #worker;
  #initialized = false;
  #token = 0;
  #pending = new Map();

  constructor(photo) {
    try {
      this.#worker = new Worker(new URL('./wasm-worker.js', import.meta.url), { type: 'module' });
      this.#worker.onerror = event => {
        event.preventDefault();
        this.close();
      };
      this.#worker.onmessageerror = () => this.close();
      this.#worker.onmessage = ({ data: { token, result, error } }) => {
        if (error) return this.close();
        this.#pending.get(token)?.(result);
        this.#pending.delete(token);
      };
      this.ready = this.#send({ url: photoPath(photo.id) + '/smart-preview' }).then(meta => {
        this.#initialized = Boolean(this.#worker && meta);
        return this.#initialized ? meta : null;
      });
    } catch {
      this.close();
      this.ready = Promise.resolve(null);
    }
  }

  #send(message) {
    if (!this.#worker) return Promise.resolve(null);
    return new Promise(resolve => {
      const token = ++this.#token;
      const timer = setTimeout(() => this.close(), 30000);
      this.#pending.set(token, result => { clearTimeout(timer); resolve(result); });
      try { this.#worker.postMessage({ token, ...message }); }
      catch { this.close(); }
    });
  }

  async pickWB(recipe, x, y) {
    if (!await this.ready) return null;
    return this.#send({ recipe, mode: 'pick', x, y });
  }

  async auto(recipe, mode) {
    if (!await this.ready) return null;
    return this.#send({ recipe, mode });
  }

  async render(recipe, signal) {
    if (!this.#initialized || signal.aborted) return null;
    return this.#send({ recipe });
  }

  close() {
    this.#initialized = false;
    this.#worker?.terminate();
    this.#worker = null;
    for (const resolve of this.#pending.values()) resolve(null);
    this.#pending.clear();
  }
}
