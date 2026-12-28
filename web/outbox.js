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
      // After a restart one head from each independent FIFO can share a request.
      const lists = [...this.queues.values()];
      for (let i = 0; lists.some(list => list[i]); i++) this.group(lists.map(list => list[i]).filter(Boolean));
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

  addMany(ids, name, value) {
    const ops = ids.map(id => {
      const op = operation(id, name, value, this.pending(id).at(-1)?.timestamp_ms);
      this.queue(op);
      try { localStorage.setItem(this.prefix + op.op_id, JSON.stringify(op)); }
      catch { this.memoryOnly = true; }
      return op;
    });
    this.group(ops);
    this.events.status(this);
    this.pump();
  }

  flush() {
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
      batch = await submitOps(ops, AbortSignal.any([signal, AbortSignal.timeout(45000)]));
    } catch (error) {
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
    if (signal.aborted) return;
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
  }

  close() { this.controller.abort(); }
}
