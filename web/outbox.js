import { operation, submitOps } from './api.js';

export function kindOf(op) {
  return typeof op.kind === 'string' ? op.kind : Object.keys(op.kind)[0];
}

// One storage key per operation lets other tabs enqueue independently. Storage
// is scoped to the origin and each server log has its own epoch.
export class Outbox {
  queues = new Map();
  sending = new Set();
  failed = new Set();
  retry = new Set();
  controller = new AbortController();

  constructor(epoch, events) {
    this.prefix = 'soret.outbox.' + epoch + '.';
    this.events = events;
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(this.prefix)) continue;
        try {
          const op = JSON.parse(localStorage.getItem(key));
          if (op?.photo_id && op.kind && key === this.prefix + op.op_id) this.queue(op);
        } catch { /* A damaged entry must not hide the rest. */ }
      }
      for (const list of this.queues.values()) list.sort((a, b) => a.timestamp_ms - b.timestamp_ms);
    } catch { /* Private browsing may disable storage. */ }
  }

  queue(op) {
    if (!this.queues.has(op.photo_id)) this.queues.set(op.photo_id, []);
    this.queues.get(op.photo_id).push(op);
  }

  pending(id) { return this.queues.get(id) || []; }

  add(id, name, value) {
    const op = operation(id, name, value, this.pending(id).at(-1)?.timestamp_ms);
    this.queue(op);
    try { localStorage.setItem(this.prefix + op.op_id, JSON.stringify(op)); }
    catch { this.memoryOnly = true; }
    this.events.status(this);
    if (!this.failed.has(id)) this.send(id);
  }

  flush() {
    this.events.status(this);
    for (const id of this.queues.keys()) {
      // A reconnect may beat the network failure of the original request.
      if (this.sending.has(id)) this.retry.add(id);
      else this.send(id);
    }
  }

  async send(id) {
    if (this.sending.has(id)) return;
    this.sending.add(id);
    const list = this.pending(id);
    const { signal } = this.controller;
    try {
      while (list.length && !signal.aborted) {
        const op = list[0];
        let batch;
        try {
          batch = await submitOps([op], AbortSignal.any([signal, AbortSignal.timeout(45000)]));
        } catch (error) {
          // An all-rejected batch is HTTP 400 but still carries a final result.
          batch = error.data;
        }
        if (signal.aborted) return;
        const result = batch?.results?.[0];
        const retry = this.retry.delete(id);
        if (result?.op_id !== op.op_id ||
            !['applied', 'superseded', 'duplicate', 'rejected'].includes(result.status)) {
          this.failed.add(id);
          if (retry) continue;
          break; // Keep the head and every later edit in order for retry.
        }
        this.failed.delete(id);
        list.shift();
        if (!list.length) this.queues.delete(id);
        try { localStorage.removeItem(this.prefix + op.op_id); }
        catch { /* A replay is idempotent. */ }
        this.events.settled(op, result);
      }
    } finally {
      this.sending.delete(id);
      if (!this.queues.size) this.memoryOnly = false;
      if (!signal.aborted) this.events.status(this);
    }
  }

  close() { this.controller.abort(); }
}
