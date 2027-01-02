import { fetchPhotos, fetchThumb } from './api.js';
import { paintThumbHash } from './thumbhash.js';

const PAGE = 200, MAX_PAGES = 15, MAX_URLS = 240, GAP = 9;
const MAX_HEIGHT = 12_000_000;
// Firefox can keep ~425 KB of decoded pixels per 400 × 267 JPEG, even
// after its <img> leaves the document. Keep only a small warm set on a
// typical display, allowing larger viewports to pin up to the hard limit.
const WARM_URLS = 48;
const pageOf = index => Math.floor(index / PAGE);

// Keep only compressed blobs and object URLs here, never Image elements. A
// mounted tile pins its URL until the image source has been detached.
class ThumbCache {
  entries = new Map();
  bytes = 0;

  acquire(key, blob) {
    let entry = this.entries.get(key);
    if (!entry) {
      if (!blob) return;
      this.trim(MAX_URLS - 1);
      if (this.entries.size >= MAX_URLS) return;
      entry = { url: URL.createObjectURL(blob), size: blob.size, users: 0 };
      this.bytes += entry.size;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.users++;
    return entry.url;
  }

  release(key) {
    const entry = this.entries.get(key);
    if (entry) entry.users--;
    this.trim(WARM_URLS);
  }

  trim(limit) {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= limit && this.bytes <= 16 * 1024 ** 2) break;
      if (entry.users) continue;
      URL.revokeObjectURL(entry.url);
      this.entries.delete(key);
      this.bytes -= entry.size;
    }
  }
}

class Tile {
  constructor() {
    this.el = document.querySelector('#tile').content.firstElementChild.cloneNode(true);
    this.img = this.el.querySelector('img');
    this.placeholder = this.el.querySelector('canvas');
    this.img.onload = () => { if (this.img.naturalWidth) this.placeholder.hidden = true; };
    this.name = this.el.querySelector('.tile-name');
    this.exif = this.el.querySelector('.tile-exif');
    this.rating = this.el.querySelector('.tile-rating');
    this.stack = this.el.querySelector('.stack-count');
    this.copy = this.el.querySelector('.copy-badge');
  }

  detach(cache) {
    this.cancel();
    this.img.removeAttribute('src');
    this.placeholder.hidden = true;
    if (this.pinned) cache.release(this.key);
    this.pinned = false;
    this.key = this.photo = null;
    this.el.classList.remove('unavailable');
  }

  cancel() {
    this.request?.abort();
    this.request = null;
  }

  bind(photo, cache) {
    const key = photo && `${photo.id}:${photo.recipe_rev}:${photo.has_smart_preview}`;
    if (key !== this.key) {
      this.detach(cache);
      this.key = key;
      if (photo) {
        const url = cache.acquire(key);
        if (url) this.show(url);
        else this.placeholder.hidden = !paintThumbHash(this.placeholder, photo.thumbhash_b64);
      }
    }
    this.photo = photo;
    this.el.classList.toggle('pending', !photo);
    if (!photo) {
      this.el.setAttribute('aria-label', 'Loading photo');
      return;
    }
    const { filename, rating, flag, color_label, is_raw, recipe_rev, model, iso, width, height } = photo;
    this.el.dataset.flag = flag;
    this.el.dataset.color = color_label;
    this.el.classList.toggle('raw', is_raw);
    this.el.classList.toggle('edited', recipe_rev > 0);
    this.el.setAttribute('aria-label', `${filename}, ${rating} stars, flag ${flag}, label ${color_label}`);
    this.name.textContent = filename;
    this.stack.hidden = !photo.stack_id || (photo.stack_count ?? 0) < 2;
    this.stack.querySelector('b').textContent = photo.stack_count || '';
    this.stack.title = 'Open stack of ' + photo.stack_count + (photo.stack_cover ? ' · Cover' : '');
    this.stack.setAttribute('aria-label', this.stack.title);
    this.stack.classList.toggle('cover', !!photo.stack_cover);
    this.copy.hidden = !photo.source_id;
    this.copy.querySelector('span').textContent = photo.copy_label;
    this.exif.textContent = [model, iso && 'ISO ' + iso, `${width} × ${height}`].filter(Boolean).join(' · ');
    this.rating.textContent = '★'.repeat(rating);
  }

  show(url) {
    this.img.src = url;
    this.pinned = true;
  }
}

export class PhotoGrid {
  pages = new Map();
  requests = new Map();
  tiles = new Map();
  pool = [];
  cache = new ThumbCache();
  total = 0;
  index = 0;
  columns = 1;
  size = 260;
  rowHeight = 180;
  activeFetches = 0;
  seq = -1;
  scale = 1;
  padding = 0;
  selected = null;
  marked = new Set();
  invalid = new Set();
  anchor = 0;

  constructor(root, callbacks) {
    this.root = root;
    this.canvas = root.firstElementChild;
    this.events = callbacks;
    root.addEventListener('scroll', () => {
      const start = Math.floor(this.logicalTop / this.rowHeight);
      const end = Math.ceil((this.logicalTop + root.clientHeight) / this.rowHeight);
      // During scrollbar jumps prioritize the new summaries and ThumbHashes.
      // Starting a screenful of JPEG decoders for every skipped viewport
      // leaves large native decode queues even after the requests are aborted.
      if (Math.abs(start - this.top) * this.rowHeight >= root.clientHeight) {
        clearTimeout(this.settle);
        this.settle = setTimeout(() => { this.settle = null; this.pump(); }, 110);
      }
      if (this.scale > 1 || start !== this.top || end !== this.end) this.schedule();
    }, { passive: true });
    root.addEventListener('click', e => {
      const tile = e.target.closest('.tile');
      if (!tile) return;
      const index = +tile.dataset.index;
      const photo = this.tiles.get(index)?.photo;
      if (photo?.stack_id && e.target.closest('.stack-count')) {
        callbacks.expand(photo.stack_id);
        return;
      }
      if (photo && (e.shiftKey || e.ctrlKey || e.metaKey)) this.mark(index, photo, e.shiftKey);
      else this.select(index, photo);
      root.focus({ preventScroll: true });
    });
    root.addEventListener('dblclick', e => {
      if (e.target.closest('.tile') && !e.target.closest('.stack-count')) callbacks.open();
    });
    new ResizeObserver(() => this.resize()).observe(root);
    this.resize();
  }

  get selectedId() { return this.selected?.id; }
  get detached() { return Boolean(this.selected) && this.at(this.index)?.id !== this.selectedId; }
  get logicalTop() { return this.root.scrollTop * this.scale; }

  at(index) { return this.pages.get(pageOf(index))?.items[index % PAGE]; }

  async adjacent(signal) {
    const index = this.index + (this.detached ? 0 : 1);
    const offset = index < this.total ? index : this.index - 1;
    const cached = this.at(offset);
    if (cached) return cached.id;
    const page = await fetchPhotos({ q: this.q, sort: this.sort, collapse_stacks: this.collapse_stacks,
      offset, limit: 1 }, signal);
    return page.items[0]?.id;
  }

  resize(size = this.size) {
    this.size = Math.max(1, size);
    const { clientWidth, clientHeight: height } = this.root;
    const style = getComputedStyle(this.root);
    const width = clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    if (!(width > 0) || !(height > 0)) return;
    const first = Math.floor(this.logicalTop / this.rowHeight) * this.columns;
    this.padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    this.columns = Math.max(1, Math.round((width + GAP) / (this.size + GAP)));
    // Even on very large displays, leave space for both overscan rows on each side.
    while (this.columns > 1 && this.columns * (Math.ceil(height / ((width / this.columns) * .69)) + 6) > MAX_URLS) {
      this.columns--;
    }
    this.tileWidth = (width + GAP) / this.columns - GAP;
    this.rowHeight = Math.round(this.tileWidth * .7) + GAP;
    this.height();
    this.root.scrollTop = Math.floor(first / this.columns) * this.rowHeight / this.scale;
    this.schedule();
  }

  height() {
    // Compress scrollbar travel, never the visible rows. Map both endpoints
    // exactly so even the last row of a very large catalog is reachable.
    const height = Math.max(0, Math.ceil(this.total / this.columns) * this.rowHeight - GAP);
    const viewport = this.root.clientHeight - this.padding;
    const scale = height > MAX_HEIGHT ? (height - viewport) / (MAX_HEIGHT - viewport) : 1;
    this.canvas.style.height = Math.min(MAX_HEIGHT, height) + 'px';
    if (scale !== this.scale) this.root.scrollTop = this.logicalTop / scale;
    this.scale = scale;
  }

  search(q, sort, collapse_stacks = false) {
    this.collapse_stacks = collapse_stacks;
    this.cancelRange();
    this.invalid.clear();
    this.cancelPages();
    this.pages.clear();
    this.q = q;
    this.sort = sort;
    this.marked.clear();
    this.anchor = 0;
    this.selected = null;
    this.index = this.total = 0;
    this.seq = -1;
    this.root.scrollTop = 0;
    this.height();
    this.paint();
    this.events.selection(null);
  }

  cancelPages() {
    for (const request of this.requests.values()) request.controller.abort();
    this.requests.clear();
  }

  // Search order/filter membership may have changed. Revalidate in place so
  // unaffected images stay pinned. Drop distant pages instead of reloading them.
  refresh(ids = null, through = Infinity) {
    const wanted = this.wantedPages();
    for (const [page, data] of this.pages) {
      if (data.seq >= through) continue;
      if (ids && !data.items.some(p => ids.has(p.id))) continue;
      if (wanted.has(page)) data.stale = true;
      else this.pages.delete(page);
    }
    // A slow page must still paint during continuous imports. Coalesce all
    // invalidations during its request into a single trailing revalidation.
    // An SSE batch may arrive after a new request has already taken a
    // snapshot containing those edits. Compare sequences once it completes.
    for (const request of this.requests.values()) request.dirtyThrough = Math.max(request.dirtyThrough, through);
    this.schedule();
  }

  retryThumbs() {
    for (const tile of this.tiles.values()) tile.el.classList.remove('unavailable');
    this.pump();
  }

  reset() {
    // Don't reuse even identically numbered revisions across epochs.
    this.search(undefined, undefined);
    this.cache.trim(0);
  }

  wantedPages() {
    const wanted = new Set([pageOf(Math.min(this.index, Math.max(0, this.total - 1)))]);
    for (const index of this.tiles.keys()) wanted.add(pageOf(index));
    return wanted;
  }

  load(page) {
    if (this.requests.has(page)) return;
    const request = { controller: new AbortController(), dirtyThrough: 0 };
    const { signal } = request.controller;
    this.requests.set(page, request);
    fetchPhotos({ q: this.q, sort: this.sort, collapse_stacks: this.collapse_stacks, offset: page * PAGE, limit: PAGE }, signal)
      .then(data => {
        if (signal.aborted) return;
        this.pages.delete(page);
        for (const p of data.items) {
          this.events.overlay(p);
          if (!this.events.pending?.(p.id) && data.seq >= this.seq) this.invalid.delete(p.id);
        }
        data.stale = data.seq < request.dirtyThrough;
        this.pages.set(page, data);
        if (data.seq >= this.seq) {
          this.seq = data.seq;
          this.total = data.total;
          if (this.marked.size && !data.stale && !data.offset && data.items.length === data.total) {
            const present = new Set(data.items.map(p => p.id));
            for (const id of this.marked) if (!present.has(id)) this.marked.delete(id);
          }
          this.height();
          this.events.count(data.total, data.seq);
        }
        // The index is a navigation hint. Keep the actual selected summary
        // even if the result set no longer contains it (e.g. stars:0).
        if (this.selected) {
          const pos = data.items.findIndex(item => item.id === this.selectedId);
          if (pos >= 0 && data.seq >= this.selectionSeq) {
            this.index = data.offset + pos;
            this.selected = data.items[pos];
            this.selectionSeq = data.seq;
          }
          this.index = Math.min(this.index, this.total);
        } else {
          this.index = Math.min(this.index, Math.max(0, this.total - 1));
          this.selected = this.at(this.index);
          this.selectionSeq = this.seq;
        }
        const wanted = this.wantedPages();
        for (const key of this.pages.keys()) {
          if (this.pages.size <= MAX_PAGES) break;
          if (!wanted.has(key)) this.pages.delete(key);
        }
        this.events.selection(this.selected);
        this.schedule();
      })
      .catch(error => {
        if (!signal.aborted) this.events.error(error, () => {
          if (this.wantedPages().has(page)) this.load(page);
        });
      })
      .finally(() => {
        if (this.requests.get(page) === request) this.requests.delete(page);
      });
  }

  patch(id, fields) { this.patchMany(new Set([id]), fields); }

  patchMany(ids, fields) {
    const patch = photo => {
      for (const [key, value] of Object.entries(fields)) photo[key] = value instanceof Map ? value.get(photo.id) : value;
    };
    for (const { items } of this.pages.values()) {
      for (const photo of items) if (ids.has(photo.id)) patch(photo);
    }
    for (const tile of this.tiles.values()) {
      if (ids.has(tile.photo?.id)) tile.bind(tile.photo, this.cache);
    }
    if (ids.has(this.selectedId)) {
      patch(this.selected);
      this.events.selection(this.selected);
    }
    this.pump();
  }

  move(step) {
    // When the selection dropped out, its successor moved into its slot.
    this.select(this.index + step - (this.detached && step > 0 ? 1 : 0));
  }

  cancelRange() {
    this.rangeRequest?.abort();
    this.rangeRequest = null;
  }

  // A detached photo may remain open in Loupe, but cannot be a grid target.
  // Invalidate only marks whose membership this edit can change. A fresh
  // server page can confirm that a photo still matches a compound query.
  membershipChanged(ids, kind) {
    const key = { SetFlag: 'flag', SetRating: 'stars|rating', SetColorLabel: 'color', SetStack: 'stack',
      SetCapturedAt: 'date', SetRecipe: 'edited', ResetRecipe: 'edited' }[kind];
    const metadata = this.q && ['UpsertPhoto', 'RemoveTag', 'RemoveFromAlbum', 'SetTitle', 'SetCaption'].includes(kind);
    if (!metadata && kind !== 'SetDeleted' && (!key || !new RegExp('(?:^|\\s)(?:' + key + '):', 'i').test(this.q))) return;
    this.cancelRange();
    let changed = false;
    for (const id of ids) {
      const removed = this.marked.delete(id);
      if (removed) changed = true;
      if (removed || id === this.selectedId || this.events.pending?.(id) ||
          [...this.pages.values()].some(page => page.items.some(p => p.id === id))) this.invalid.add(id);
    }
    if (changed) {
      this.events.selection(this.selected);
      this.schedule();
    }
  }

  clearMarks() {
    this.cancelRange();
    this.marked.clear();
    this.anchor = this.index;
    this.events.selection(this.selected);
    this.schedule();
  }

  async mark(index, photo, range) {
    this.cancelRange();
    if (range) {
      const start = Math.min(this.anchor, index), end = Math.max(this.anchor, index);
      const ids = new Set(), request = this.rangeRequest = new AbortController();
      try {
        // Keep only IDs for intermediate pages, even beyond the page cache.
        for (let page = pageOf(start); page <= pageOf(end); page++) {
          let data = this.pages.get(page);
          // A range within one displayed page has a complete ID snapshot.
          // Keep it synchronous so an immediate Ctrl-click toggles that range.
          if (!data || (data.stale && pageOf(start) !== pageOf(end))) data = await fetchPhotos({
            q: this.q, sort: this.sort, collapse_stacks: this.collapse_stacks, offset: page * PAGE, limit: PAGE,
          }, request.signal);
          if (request.signal.aborted) return;
          for (let i = Math.max(data.offset, start); i <= Math.min(end, data.offset+PAGE-1); i++) {
            const p = data.items[i-data.offset];
            if (!p || (i === index && p.id !== photo.id) || ids.has(p.id)) {
              throw new Error('The results changed. Select the range again.');
            }
            ids.add(p.id);
          }
        }
        this.marked = ids;
        for (const id of this.invalid) this.marked.delete(id);
      } catch (error) {
        if (!request.signal.aborted) this.events.error(error, () => this.mark(index, photo, true));
        return;
      } finally { if (this.rangeRequest === request) this.rangeRequest = null; }
    } else {
      this.anchor = index;
      if (!this.marked.size && this.selectedId && !this.detached && !this.invalid.has(this.selectedId)) this.marked.add(this.selectedId);
      if (this.marked.delete(photo.id)) {
        for (const { items, offset } of this.pages.values()) {
          const i = items.findIndex(p => this.marked.has(p.id));
          if (i >= 0) return this.select(offset + i, items[i], true);
        }
        if (!this.marked.size) return this.clearMarks();
        this.events.selection(this.selected);
        this.schedule();
        return;
      }
      if (!this.invalid.has(photo.id)) this.marked.add(photo.id);
    }
    this.select(index, photo, true);
  }

  markAll() {
    this.cancelRange();
    this.marked.clear();
    for (const { items } of this.pages.values()) for (const p of items) if (!this.invalid.has(p.id)) this.marked.add(p.id);
    this.events.selection(this.selected);
    this.schedule();
  }

  select(index, photo, retain = false) {
    this.cancelRange();
    if (!retain) { this.marked.clear(); this.anchor = Math.max(0, Math.min(index, this.total - 1)); }
    if (!this.total) return;
    this.index = Math.max(0, Math.min(index, this.total - 1));
    this.selected = photo || this.at(this.index);
    this.selectionSeq = this.pages.get(pageOf(this.index))?.seq ?? this.seq;
    const top = Math.floor(this.index / this.columns) * this.rowHeight;
    const bottom = top + this.rowHeight - GAP;
    if (top < this.logicalTop) this.root.scrollTop = Math.floor(top / this.scale);
    else if (bottom > this.logicalTop + this.root.clientHeight) {
      this.root.scrollTop = Math.ceil((bottom - this.root.clientHeight) / this.scale);
    }
    this.events.selection(this.selected);
    this.schedule();
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  paint() {
    const { clientHeight } = this.root;
    const scrollTop = this.logicalTop;
    const offset = scrollTop - this.root.scrollTop;
    const top = Math.floor(scrollTop / this.rowHeight);
    const end = Math.ceil((scrollTop + clientHeight) / this.rowHeight);
    this.top = top;
    this.end = end;
    const first = Math.max(0, top - 2) * this.columns;
    const last = Math.min(this.total, (end + 2) * this.columns);
    this.root.removeAttribute('aria-activedescendant');
    for (const [index, tile] of this.tiles) {
      if (index >= first && index < last) continue;
      tile.detach(this.cache);
      tile.el.remove();
      this.tiles.delete(index);
      if (this.pool.length < MAX_URLS) this.pool.push(tile);
    }
    for (let index = first; index < last; index++) {
      const row = Math.floor(index / this.columns);
      let tile = this.tiles.get(index);
      if (!tile) {
        tile = this.pool.pop() || new Tile();
        tile.el.id = 'photo-' + index;
        tile.el.dataset.index = index;
        this.tiles.set(index, tile);
        this.canvas.append(tile.el);
      }
      tile.visible = row >= top && row < end;
      if (!tile.visible) tile.cancel();
      const x = (index % this.columns) * (this.tileWidth + GAP);
      const el = tile.el;
      el.style.transform = `translate(${x}px, ${row * this.rowHeight - offset}px)`;
      el.style.width = this.tileWidth + 'px';
      el.style.height = this.rowHeight - GAP + 'px';
      const photo = this.at(index);
      const selected = index === this.index && photo?.id === this.selectedId;
      el.setAttribute('aria-selected', String(this.marked.size ? this.marked.has(photo?.id) : selected));
      el.setAttribute('aria-posinset', index + 1);
      el.setAttribute('aria-setsize', this.total);
      if (selected) this.root.setAttribute('aria-activedescendant', el.id);
      if (tile.photo !== photo || !photo) tile.bind(photo, this.cache);
    }
    if (this.q == null) return; // Wait for the catalog epoch before fetching.
    const wanted = this.wantedPages();
    for (const [page, request] of this.requests) {
      if (!wanted.has(page)) {
        request.controller.abort();
        this.requests.delete(page);
      }
    }
    for (const page of wanted) {
      const data = this.pages.get(page);
      if (!data || data.stale) this.load(page);
    }
    this.pump();
  }

  pump() {
    this.events.stats(this.tiles.size, this.cache.entries.size, MAX_URLS);
    if (this.settle) return;
    for (const tile of this.tiles.values()) {
      if (this.activeFetches >= 8) break;
      if (!tile.visible || !tile.photo || tile.request || tile.pinned || tile.el.classList.contains('unavailable')) continue;
      const request = new AbortController();
      tile.request = request;
      this.activeFetches++;
      fetchThumb(tile.photo.id, tile.photo.recipe_rev, request.signal)
        .then(blob => {
          if (request.signal.aborted) return;
          const url = this.cache.acquire(tile.key, blob);
          if (url) tile.show(url);
          else tile.el.classList.add('unavailable');
        })
        .catch(() => {
          if (!request.signal.aborted) tile.el.classList.add('unavailable');
        })
        .finally(() => {
          if (tile.request === request) tile.request = null;
          this.activeFetches--;
          this.pump();
        });
    }
  }
}
