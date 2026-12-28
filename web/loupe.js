import { fetchPhoto, fetchPreview, photoPath, renderDevelop } from './api.js';
import { LocalDeveloper } from './wasm-client.js';
import { jpegHistogram, paintHistogram } from './histogram.js';
import { Develop } from './develop.js';

const $ = selector => document.querySelector(selector);
const labels = ['None', 'Red', 'Yellow', 'Green', 'Blue', 'Purple'];
const format = new Intl.NumberFormat();

export function culling(root, edit) {
  const controls = [];
  let photoId;
  function group(name, field, values, titles, content) {
    const row = document.createElement('div');
    row.className = field;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', field.replace('_', ' '));
    values.forEach((value, i) => {
      const button = document.createElement('button');
      button.innerHTML = content[i];
      button.title = titles[i];
      button.setAttribute('aria-label', titles[i]);
      button.dataset.color = value;
      button.onclick = () => edit(photoId, name, value);
      controls.push(state => {
        const active = state[field] === value;
        button.setAttribute('aria-pressed', active);
        button.classList.toggle('filled', field === 'rating' && value && value <= state.rating);
      });
      row.append(button);
    });
    root.append(row);
  }
  group('SetFlag', 'flag', ['Pick', 'None', 'Reject'], ['Pick (P)', 'Unflag (U)', 'Reject (X)'],
    ['<svg><use href="#i-flag"/></svg><span>Pick</span>', '<span>None</span><i>–</i>', '<svg><use href="#i-reject"/></svg><span>Reject</span>']);
  group('SetRating', 'rating', [0, 1, 2, 3, 4, 5],
    ['Clear rating (0)', '1 star', '2 stars', '3 stars', '4 stars', '5 stars'],
    ['<svg><use href="#i-close"/></svg>', ...Array(5).fill('<svg><use href="#i-star"/></svg>')]);
  group('SetColorLabel', 'color_label', labels, ['Clear color', 'Red (6)', 'Yellow (7)', 'Green (8)', 'Blue (9)', 'Purple (Shift + 9)'],
    labels.map(() => '<i></i>'));
  return (id, state) => {
    photoId = id;
    controls.forEach(draw => draw(state));
  };
}

function shutter({ exposure_num: n, exposure_den: d }) {
  if (!n || !d) return '—';
  return n < d ? `1/${Math.round(d / n)}s` : parseFloat((n / d).toFixed(2)) + 's';
}

function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}

function membership(title, add, remove, edit) {
  const form = document.createElement('form');
  form.innerHTML = `<h3>${title}</h3><div class="chips"></div><div>
    <input type="text" autocomplete="off" aria-label="Add ${title}" placeholder="Add ${title.toLowerCase()}…" required>
    <button aria-label="Add to ${title}"><svg><use href="#i-plus"/></svg></button></div>`;
  const input = form.querySelector('input');
  $('#memberships').append(form);
  return (id, items, changed) => {
    form.onsubmit = event => {
      event.preventDefault();
      if (input.value.trim()) edit(id, add, input.value.trim());
      input.value = '';
    };
    if (changed) input.value = '';
    const chips = form.querySelector('.chips');
    chips.replaceChildren();
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = item + '  ×';
      button.title = 'Remove ' + item;
      button.onclick = () => edit(id, remove, item);
      chips.append(button);
    }
  };
}

export class Loupe {
  root = $('#loupe');
  img = $('#preview');
  canvas = $('#live-preview');
  stage = $('#stage');
  tab = 'info';
  zoom = 0;
  x = 0;
  y = 0;

  constructor(events) {
    this.events = events;
    this.updateCulling = culling($('#info .culling'), events.edit);
    this.tags = membership('Tags', 'AddTag', 'RemoveTag', events.edit);
    this.albums = membership('Albums', 'AddToAlbum', 'RemoveFromAlbum', events.edit);
    this.develop = new Develop($('#develop'), {
      preview: (id, recipe, reset) => {
        if (this.id !== id) return;
        if (reset) this.cancelRender();
        this.setBefore(false);
        this.render('draft', recipe);
      },
      commit: events.edit, notify: events.notify,
      finished: () => {
        if (this.deferred) this.show(...this.deferred);
        this.activateEngine();
      },
    });
    $('#back').onclick = events.back;
    $('#next').onclick = () => events.move(1);
    $('#prev').onclick = () => events.move(-1);
    $('#similar').onclick = () => events.search('similar:' + this.id);
    $('#delete').onclick = () => events.trash(this.id, !this.record.state.deleted);
    $('#compare').onclick = () => this.compare();
    $('#zoom').onclick = () => this.cycleZoom();
    $('#toggle-inspector').onclick = () => this.inspector($('#inspector').hidden);
    for (const name of ['info', 'develop']) {
      $('#tab-' + name).onclick = () => this.setTab(name);
      $('#tab-' + name).onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        this.setTab(name === 'info' ? 'develop' : 'info');
        $('#tab-' + this.tab).focus();
      };
    }
    this.panEvents();
    new ResizeObserver(() => this.place()).observe(this.stage);
  }

  get open() { return !this.root.hidden; }

  inspector(visible) {
    $('#inspector').hidden = !visible;
    $('#toggle-inspector').setAttribute('aria-expanded', visible);
  }

  setTab(tab) {
    this.tab = tab;
    for (const name of ['info', 'develop']) {
      const active = tab === name;
      $('#' + name).hidden = !active;
      $('#tab-' + name).setAttribute('aria-selected', active);
      $('#tab-' + name).tabIndex = active ? 0 : -1;
    }
    this.inspector(true);
  }

  show(photo, index, total, detached, tab) {
    if (this.develop.dragging && photo?.id !== this.id) {
      this.deferred = [photo, index, total, detached, tab];
      return;
    }
    this.deferred = null;
    if (!this.open) {
      this.root.hidden = false;
      this.setTab(tab || 'info');
    } else if (tab) this.setTab(tab);
    $('#position').textContent = `${detached ? '–' : format.format(index + 1)} / ${format.format(total)}`;
    $('#prev').disabled = index === 0;
    $('#next').disabled = index + (detached ? 0 : 1) >= total;
    if (photo && this.id === photo.id) {
      if (this.smart !== photo.has_smart_preview) this.startEngine(photo, true);
      if (this.record && this.record.state.recipe_rev < photo.recipe_rev && !this.metadata) this.reload();
      return;
    }
    this.clear();
    $('#viewer-name').textContent = photo?.filename || 'Loading…';
    if (!photo) return;
    this.id = photo.id;
    // Both the 1200px proxy and the server JPEG occupy the same logical pixels.
    const scale = Math.min(1, 2048 / Math.max(photo.width, photo.height));
    this.baseWidth = Math.max(1, Math.round(photo.width * scale));
    this.baseHeight = Math.max(1, Math.round(photo.height * scale));
    this.img.alt = photo.filename;
    this.canvas.setAttribute('aria-label', photo.filename);
    this.startEngine(photo);
    this.render(photo.recipe_rev);
    this.reload();
  }

  startEngine(photo, upgrade = false) {
    this.pendingEngine?.engine.close();
    this.smart = photo.has_smart_preview;
    const engine = new LocalDeveloper(photo);
    const pending = this.pendingEngine = { engine, upgrade, rev: photo.recipe_rev };
    if (!upgrade) this.engineLabel('Loading…');
    engine.ready.then(meta => {
      if (this.pendingEngine !== pending) return;
      pending.meta = meta;
      this.activateEngine();
    });
  }

  activateEngine() {
    const pending = this.pendingEngine;
    if (!pending || pending.meta === undefined || this.develop.dragging) return;
    const { engine, meta, upgrade, rev } = pending;
    this.pendingEngine = null;
    this.local?.close();
    this.local = engine;
    this.engineLabel(meta ? (meta.hdr ? 'WASM · HDR' : 'WASM · SDR') : 'Server');
    // Choose the mode at swap time. A user may have compared, edited, or
    // saved while the replacement worker was preparing its proxy.
    if (!upgrade && (!meta || typeof this.renderKey === 'number')) return;
    this.cancelRender();
    if (this.before) this.render('before', { version: 1 }, 2048);
    else if (this.renderKey === 'draft') this.render('draft', this.develop.recipe);
    else this.render(this.record?.state.recipe_rev ?? rev);
  }

  engineLabel(text) {
    const pill = $('#engine');
    pill.textContent = text;
    pill.classList.toggle('local', text.startsWith('WASM'));
  }

  clear() {
    this.pendingEngine?.engine.close();
    this.pendingEngine = null;
    this.local?.close();
    this.local = null;
    this.img.hidden = false;
    this.canvas.hidden = true;
    this.canvas.width = this.canvas.height = 0;
    paintHistogram(null);
    this.metadata?.abort();
    this.cancelRender();
    this.img.removeAttribute('src');
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = this.record = this.id = this.renderKey = this.drag = null;
    this.setBefore(false);
    this.zoom = this.x = this.y = 0;
    $('#zoom').textContent = 'Fit';
    $('#loading').hidden = true;
    $('#inspector').classList.add('waiting');
  }

  close() {
    this.deferred = null;
    this.develop.finishDrag();
    this.clear();
    this.root.hidden = true;
  }

  async reload() {
    if (!this.id) return;
    this.metadata?.abort();
    const request = this.metadata = new AbortController();
    try {
      const record = await fetchPhoto(this.id, request.signal);
      if (request.signal.aborted) return;
      const changed = !this.record;
      this.events.overlay(record.state, this.id);
      this.record = record;
      this.info(record.meta);
      this.update(changed);
      $('#inspector').classList.remove('waiting');
      const rev = record.state.recipe_rev;
      if (!this.before && !this.develop.dragging) {
        if (this.events.savingRecipe(this.id)) {
          if (this.renderKey !== 'draft') this.render('draft', record.state.recipe);
        } else if (this.renderKey !== rev) this.render(rev);
      }
      this.events.revision(this.id, record.state);
    } catch (error) {
      if (!request.signal.aborted) this.events.error(error, () => this.reload());
    } finally {
      if (this.metadata === request) this.metadata = null;
    }
  }

  info(meta) {
    const { filename, is_raw, make, model, lens, captured_at, byte_size, width, height, focal_length_mm, f_number, iso } = meta;
    $('.info-title strong').textContent = filename;
    $('.format').textContent = is_raw ? 'RAW' : meta.mime.split('/').at(-1).toUpperCase();
    const exposure = $('.exposure');
    exposure.replaceChildren();
    for (const value of [focal_length_mm && focal_length_mm + ' mm', f_number && 'ƒ/' + f_number, shutter(meta), iso && 'ISO ' + iso]) {
      const span = document.createElement('span');
      span.textContent = value || '—';
      exposure.append(span);
    }
    const list = $('#metadata');
    list.replaceChildren();
    const date = captured_at?.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace('T', ' ');
    for (const [key, value] of Object.entries({
      Camera: [make, model].filter(Boolean).join(' '), Lens: lens, Captured: date,
      Dimensions: `${width} × ${height}`, 'File size': fileSize(byte_size),
    })) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = key;
      dd.textContent = value || '—';
      list.append(dt, dd);
    }
    const path = photoPath(this.id);
    $('#original').href = path + '/original';
    $('#original').download = filename;
    for (const ext of ['xmp', 'json']) {
      $('#' + ext).href = path + '/sidecar?format=' + ext;
      $('#' + ext).download = filename.replace(/\.[^.]+$/, '') + '.' + ext;
    }
  }

  update(changed = false) {
    const { state } = this.record;
    this.updateCulling(this.id, state);
    this.tags(this.id, state.tags, changed);
    this.albums(this.id, state.albums, changed);
    $('#delete').textContent = state.deleted ? 'Restore photo' : 'Move to trash';
    this.develop.bind(this.record);
  }

  setBefore(value) {
    this.before = value;
    $('#compare').setAttribute('aria-pressed', value);
    $('#compare span').textContent = value ? 'After' : 'Before';
    $('#before-label').hidden = !value;
  }

  compare() {
    if (!this.record) return;
    this.setBefore(!this.before);
    if (this.before) this.render('before', { version: 1 }, 2048);
    else if (this.events.savingRecipe(this.id)) this.render('draft', this.record.state.recipe);
    else this.render(this.record.state.recipe_rev);
  }

  cancelRender() {
    this.pendingRender = null;
    this.rendering?.abort();
    this.rendering = null;
    $('#loading').hidden = true;
  }

  async render(key, recipe, edge) {
    // A fresh drag may preempt a saved JPEG fetch, but never another drag frame.
    if (key === 'draft' && typeof this.renderKey === 'number' && this.rendering) this.cancelRender();
    this.renderKey = key;
    // Finish and display the current frame, then render just the latest
    // input. A continuous drag must never starve the preview.
    if (this.rendering) {
      this.pendingRender = [key, structuredClone(recipe), edge];
      return;
    }
    const request = this.rendering = new AbortController();
    const loading = $('#loading');
    const timer = setTimeout(() => {
      if (request.signal.aborted) return;
      loading.textContent = 'Rendering…';
      loading.hidden = false;
    }, 200);
    let next;
    try {
      if (recipe) {
        const local = await this.local?.render(structuredClone(recipe), request.signal);
        if (request.signal.aborted) return;
        if (local) {
          const { width, height, rgba, histogram } = local;
          if (this.canvas.width !== width) this.canvas.width = width;
          if (this.canvas.height !== height) this.canvas.height = height;
          this.canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
          this.frameSize(width, height, recipe.crop);
          this.img.hidden = true;
          this.canvas.hidden = false;
          paintHistogram(histogram);
          this.place();
          return;
        }
        this.engineLabel('Server');
      }
      const blob = recipe ? await renderDevelop(this.id, recipe, request.signal, edge)
        : await fetchPreview(this.id, key, request.signal);
      if (request.signal.aborted) return;
      next = URL.createObjectURL(blob);
      const decoded = new Image();
      decoded.src = next;
      await decoded.decode();
      if (request.signal.aborted) return;
      let histogram = null;
      try { histogram = jpegHistogram(decoded); }
      catch { /* Pixel readback can be unavailable even for a displayable JPEG. */ }
      const previous = this.url;
      this.img.src = this.url = next;
      this.canvas.hidden = true;
      this.img.hidden = false;
      if (previous) URL.revokeObjectURL(previous);
      this.frameSize(decoded.naturalWidth, decoded.naturalHeight, recipe ? recipe.crop : this.record?.state.recipe.crop);
      paintHistogram(histogram);
      this.place();
    } catch (error) {
      if (!request.signal.aborted && !this.pendingRender) {
        this.renderKey = null;
        const id = this.id;
        this.events.error(error, () => {
          if (this.id === id && this.renderKey === null) this.render(key, recipe, edge);
        });
      }
    } finally {
      clearTimeout(timer);
      if (next && next !== this.url) URL.revokeObjectURL(next);
      if (this.rendering === request) {
        loading.hidden = true;
        this.rendering = null;
        const nextRender = this.pendingRender;
        this.pendingRender = null;
        if (nextRender) this.render(...nextRender);
      }
    }
  }

  frameSize(width, height, crop) {
    let w = this.baseWidth, h = this.baseHeight;
    if (crop?.turns % 2) [w, h] = [h, w];
    if (crop) {
      w = Math.max(1, Math.round(w * crop.right) - Math.round(w * crop.left));
      h = Math.max(1, Math.round(h * crop.bottom) - Math.round(h * crop.top));
    }
    // An initial saved JPEG can arrive before its crop metadata. Preserve
    // that frame's own aspect until the recipe is known.
    const matches = Math.abs(width * h - height * w) <= 2 * Math.max(w, h);
    this.width = matches ? w : width;
    this.height = matches ? h : height;
  }

  place() {
    if (!this.url && this.canvas.hidden) return;
    const { clientWidth: w, clientHeight: h } = this.stage;
    this.scale = this.zoom || Math.min(w / this.width, h / this.height);
    const width = this.width * this.scale, height = this.height * this.scale;
    const dx = Math.max(0, (width - w) / 2), dy = Math.max(0, (height - h) / 2);
    this.x = Math.max(-dx, Math.min(this.x, dx));
    this.y = Math.max(-dy, Math.min(this.y, dy));
    const frame = this.canvas.hidden ? this.img : this.canvas;
    frame.style.width = width + 'px';
    frame.style.height = height + 'px';
    frame.style.transform = `translate(${this.x}px, ${this.y}px)`;
    this.stage.classList.toggle('zoomed', Boolean(this.zoom));
  }

  cycleZoom(px = 0, py = 0) {
    if (!this.url && this.canvas.hidden) return;
    this.zoom = (this.zoom + 1) % 3;
    this.x = px - (px - this.x) * this.zoom / this.scale;
    this.y = py - (py - this.y) * this.zoom / this.scale;
    $('#zoom').textContent = this.zoom ? this.zoom * 100 + '%' : 'Fit';
    this.place();
  }

  panEvents() {
    this.stage.onpointerdown = e => {
      if (e.button !== 0 || (!this.url && this.canvas.hidden)) return;
      this.stage.setPointerCapture(e.pointerId);
      this.drag = { px: e.clientX, py: e.clientY, x: this.x, y: this.y };
    };
    this.stage.onpointermove = e => {
      const drag = this.drag;
      if (!drag) return;
      const dx = e.clientX - drag.px, dy = e.clientY - drag.py;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (!this.zoom || !drag.moved) return;
      this.x = drag.x + dx;
      this.y = drag.y + dy;
      this.place();
    };
    this.stage.onpointerup = e => {
      if (this.drag && !this.drag.moved) {
        const rect = this.stage.getBoundingClientRect();
        this.cycleZoom(e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
      }
      this.drag = null;
    };
    this.stage.onlostpointercapture = () => { this.drag = null; };
  }
}
