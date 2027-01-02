import { operation, submitOps } from './api.js';

export function kindOf(op) {
  return typeof op.kind === 'string' ? op.kind : Object.keys(op.kind)[0];
}

// One storage key per operation lets other tabs enqueue independently. Storage
// is scoped to the origin and each server log has its own epoch.
export class Outbox {
  queues = new Map();
  groups = new Set();
  sending = new Set();
  failed = new Set();
  retry = new Set();
  waiters = new Set();
  controller = new AbortController();

  constructor(epoch, events, { pruneStale = false } = {}) {
    this.epoch = epoch;
    this.prefix = 'soret.outbox.' + epoch + '.';
    this.events = events;
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith('soret.outbox.')) continue;
        if (!key.startsWith(this.prefix)) {
          if (pruneStale) try { localStorage.removeItem(key); } catch {}
          continue;
        }
        try {
          const op = JSON.parse(localStorage.getItem(key));
          if (op?.photo_id && op.kind && key === this.prefix + op.op_id) this.queue(op);
        } catch { /* A damaged entry must not hide the rest. */ }
      }
      for (const list of this.queues.values()) list.sort((a, b) => a.timestamp_ms - b.timestamp_ms);
      // After a restart one head from each independent FIFO can share a request.
      const lists = [...this.queues.values()];
      for (let i = 0; lists.some(list => list[i]); i++) this.group(lists.map(list => list[i]).filter(Boolean));
    } catch { /* Private browsing may disable storage. */ }
  }

  pruneStaleEpochs() {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('soret.outbox.') && !key.startsWith(this.prefix)) {
          try { localStorage.removeItem(key); } catch {}
        }
      }
    } catch { /* Private browsing may disable storage. */ }
  }

  group(ops) {
    const utf8 = new TextEncoder(), limit = 2 * 1024 * 1024;
    let chunk = [], size = 10; // {"ops":[]}
    for (const op of ops) {
      const bytes = utf8.encode(JSON.stringify(op)).length;
      if (chunk.length && size + 1 + bytes > limit) {
        this.groups.add(chunk);
        chunk = [];
        size = 10;
      }
      size += bytes + Number(chunk.length > 0);
      chunk.push(op);
    }
    if (chunk.length) this.groups.add(chunk);
  }

  queue(op) {
    if (!this.queues.has(op.photo_id)) this.queues.set(op.photo_id, []);
    this.queues.get(op.photo_id).push(op);
  }

  pending(id) { return this.queues.get(id) || []; }

  add(id, name, value) { this.addMany([id], name, value); }

  addMany(ids, name, value, after = 0) {
    const ops = ids.map(id => {
      const latest = Math.max(after, this.pending(id).at(-1)?.timestamp_ms ?? 0);
      const op = operation(id, name, value instanceof Map ? value.get(id) : value, latest);
      this.queue(op);
      try { localStorage.setItem(this.prefix + op.op_id, JSON.stringify(op)); }
      catch { this.memoryOnly = true; }
      return op;
    });
    this.group(ops);
    this.events.status(this);
    this.pump();
  }

  // Virtual copies and batch exports snapshot saved edits on the server.
  saved(ids, signal) {
    const cancel = signal ? AbortSignal.any([this.controller.signal, signal]) : this.controller.signal;
    const targets = new Set(ids.filter(id => this.queues.has(id)));
    return new Promise((resolve, reject) => {
      const check = (ops, results) => {
        const rejected = ops?.findIndex((op, i) => targets.has(op.photo_id) && results?.[i]?.status === 'rejected');
        for (const id of targets) if (!this.queues.has(id)) targets.delete(id);
        if (cancel.aborted) reject(cancel.reason);
        else if (rejected >= 0) reject(new Error(results[rejected].error || 'Edit rejected'));
        else if (!targets.size) resolve();
        else if (this.failed.size && (!this.sending.size || [...targets].some(id => this.failed.has(id)))) {
          reject(new Error('Retry unsaved edits first.'));
        } else return;
        cancel.removeEventListener('abort', abort);
        this.waiters.delete(check);
      };
      const abort = () => check();
      this.waiters.add(check);
      cancel.addEventListener('abort', abort);
      check();
    });
  }

  flush() {
    if (this.controller.signal.aborted) return;
    for (const id of this.sending) this.retry.add(id);
    this.failed.clear();
    this.events.status(this);
    this.pump();
  }

  pump() {
    if (this.controller.signal.aborted) return;
    for (const ops of this.groups) {
      if (ops.some(op => this.failed.has(op.photo_id) || this.pending(op.photo_id)[0] !== op)) continue;
      this.groups.delete(ops);
      this.send(ops);
    }
  }

  async send(ops) {
    for (const op of ops) this.sending.add(op.photo_id);
    const { signal } = this.controller;
    let batch;
    try {
      batch = await submitOps(ops, AbortSignal.any([signal, AbortSignal.timeout(45000)]), this.epoch);
    } catch (error) {
      if (error.status === 409) {
        for (const op of ops) {
          this.sending.delete(op.photo_id);
          this.retry.delete(op.photo_id);
        }
        if (signal.aborted) return;
        this.close();
        this.events.epochChanged?.();
        return;
      }
      batch = error.data; // All-rejected batches still carry a final result on HTTP 400.
      if (!batch?.results && [400, 413, 422].includes(error.status)) {
        if (ops.length > 1) {
          const mid = Math.floor(ops.length / 2);
          for (const op of ops) this.sending.delete(op.photo_id);
          this.groups.add(ops.slice(0, mid));
          this.groups.add(ops.slice(mid));
          this.pump();
          return;
        }
        batch = { results: [{ op_id: ops[0].op_id, status: 'rejected', error: error.message }] };
      }
    }
    if (signal.aborted) {
      for (const op of ops) {
        this.sending.delete(op.photo_id);
        this.retry.delete(op.photo_id);
      }
      return;
    }
    const unresolved = [];
    for (const [i, op] of ops.entries()) {
      const result = batch?.results?.[i], id = op.photo_id;
      this.sending.delete(id);
      const retry = this.retry.delete(id);
      if (result?.op_id !== op.op_id ||
          !['applied', 'superseded', 'duplicate', 'rejected'].includes(result.status)) {
        if (!retry) this.failed.add(id);
        unresolved.push(op);
        continue;
      }
      const list = this.pending(id);
      list.shift();
      if (!list.length) this.queues.delete(id);
      try { localStorage.removeItem(this.prefix + op.op_id); }
      catch { /* A replay is idempotent. */ }
      this.events.settled(op, result);
    }
    if (unresolved.length) this.groups.add(unresolved);
    if (!this.queues.size) this.memoryOnly = false;
    this.events.status(this);
    this.pump();
    for (const check of this.waiters) check(ops, batch?.results);
  }

  close() { this.controller.abort(); }
}
