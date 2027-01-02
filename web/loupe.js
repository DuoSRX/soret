import { shiftCapture } from './dates.js';
import { autoPhoto, pickWB, fetchPhoto, fetchPreview, photoPath, renderDevelop } from './api.js';
import { LocalTools } from './local-tools.js';
import { LocalDeveloper } from './wasm-client.js';
import { jpegHistogram, paintHistogram } from './histogram.js';
import { aspect, centered, clamp, clippingPixels, constrainCrop, cropSpace, dragCrop, edges } from './darkroom.js';
import { Develop, transformCrop } from './develop.js';

const $ = selector => document.querySelector(selector);
const labels = ['None', 'Red', 'Yellow', 'Green', 'Blue', 'Purple'];
const format = new Intl.NumberFormat();

export function cullingShortcut(key, shift = false, code = '') {
  if (/^[0-5]$/.test(key)) return ['SetRating', +key];
  if (/^[pxu]$/.test(key)) return ['SetFlag', { p: 'Pick', x: 'Reject', u: 'None' }[key]];
  if (shift && (key === '(' || key === '9' || code === 'Digit9')) return ['SetColorLabel', 'Purple'];
  if (/^[6-9]$/.test(key)) return ['SetColorLabel', labels[+key - 5]];
}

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
  warnings = $('#clip-layer');
  splitWarnings = $('#split-clip-layer');
  tab = 'info';
  total = 0;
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
      auto: mode => this.auto(mode), undo: events.undo, crop: () => this.toggleCrop(),
      commit: events.edit, notify: events.notify, settings: events.settings, exportCurrent: events.exportCurrent,
      pick: () => this.eyedropper(), clip: () => this.toggleClipping(),
      finished: () => {
        if (this.deferred) this.show(...this.deferred);
        this.activateEngine();
      },
    });
    this.tools = new LocalTools(this);
    $('#overlay-info').onclick = () => {
      this.hud = !this.hud;
      $('#overlay-info').setAttribute('aria-pressed', this.hud);
      $('#hud').hidden = !this.hud || !this.record;
    };
    $('#title').onchange = e => events.edit(this.id, 'SetTitle', e.target.value);
    $('#caption').onchange = e => events.edit(this.id, 'SetCaption', e.target.value);
    const captured = $('#captured-at');
    const commitDate = () => {
      const date = captured.value;
      if (!this.record || date === this.captureValue || !captured.validity.valid) return;
      this.captureValue = date;
      const suffix = shiftCapture(this.record.state.captured_at ?? this.record.meta.captured_at)?.slice(19) || '';
      events.edit(this.id, 'SetCapturedAt', date ? date + (date.length === 16 ? ':00' : '') + suffix : null);
    };
    captured.onblur = commitDate;
    captured.onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      commitDate();
      captured.blur();
    };
    $('#restore-date').onclick = () => events.edit(this.id, 'SetCapturedAt', null);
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
    this.overlayEvents();
    new ResizeObserver(() => this.place()).observe(this.stage);
  }

  get open() { return !this.root.hidden; }

  inspector(visible) {
    $('#inspector').hidden = !visible;
    $('#toggle-inspector').setAttribute('aria-expanded', visible);
  }

  setTab(tab) {
    if (tab !== 'develop') this.tools.close();
    this.tab = tab;
    for (const name of ['info', 'develop']) {
      const active = tab === name;
      $('#' + name).hidden = !active;
      $('#tab-' + name).setAttribute('aria-selected', active);
      $('#tab-' + name).tabIndex = active ? 0 : -1;
    }
    if (tab === 'develop') this.develop.show();
    this.inspector(true);
  }

  show(photo, index, total, detached, tab) {
    if (this.develop.dragging && photo?.id !== this.id) {
      this.deferred = [photo, index, total, detached, tab];
      return;
    }
    this.deferred = null;
    this.total = total;
    if (!this.open) {
      this.root.hidden = false;
      this.setTab(tab || 'info');
      try { this.film = localStorage.getItem('soret.film') === 'true'; } catch {}
    } else if (tab) this.setTab(tab);
    $('#position').textContent = `${detached ? '–' : format.format(index + 1)} / ${format.format(total)}`;
    $('#prev').disabled = index === 0;
    $('#next').disabled = index + (detached ? 0 : 1) >= total;
    if (this.film) this.filmstrip(true);
    if (photo && this.id === photo.id) {
      if (this.smart !== photo.has_smart_preview) this.startEngine(photo, true);
      if (this.record && this.record.state.recipe_rev < photo.recipe_rev && !this.metadata) this.reload();
      return;
    }
    this.clear();
    $('#viewer-name').textContent = photo ? [photo.filename, photo.copy_label].filter(Boolean).join(' · ') : 'Loading…';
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
    this.localMeta = meta;
    this.engineLabel(meta ? (meta.hdr ? 'WASM · HDR' : 'WASM · SDR') : 'Server');
    // Choose the mode at swap time. A user may have compared, edited, or
    // saved while the replacement worker was preparing its proxy.
    if (!upgrade && (!meta || typeof this.renderKey === 'number')) return;
    this.cancelRender();
    if (this.crop) this.drawCrop(true);
    else if (this.before) this.render('before', { version: 1 }, 2048);
    else if (this.renderKey === 'draft') this.render('draft', this.develop.recipe);
    else this.render(this.record?.state.recipe_rev ?? rev);
  }

  engineLabel(text) {
    const pill = $('#engine');
    pill.textContent = text;
    pill.classList.toggle('local', text.startsWith('WASM'));
  }

  clear() {
    this.tools.close();
    this.wantLocal = null;
    this.eyedropper(false);
    this.previewImage = null;
    this.frameCrop = this.frameRevision = this.savedCrop = null;
    this.warnings.hidden = true;
    this.warnings.width = this.warnings.height = 0;
    $('#hud').hidden = true;
    this.autoRequest?.abort();
    this.autoRequest = null;
    this.crop = null;
    this.wantCrop = false;
    this.cropUI(false);
    this.setSplit(false);
    this.pendingEngine?.engine.close();
    this.pendingEngine = null;
    this.local?.close();
    this.local = null;
    this.localMeta = null;
    this.engineLabel('');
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
    $('#filmstrip').hidden = true;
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
      const rev = record.state.recipe_rev;
      // A saved JPEG can precede its metadata. Associate the revision with
      // its server crop before pending local edits overlay the record.
      this.savedCrop = record.state.recipe.crop;
      if (this.frameRevision === rev) this.frameCrop = this.savedCrop;
      this.events.overlay(record.state, this.id);
      this.record = record;
      this.update(changed);
      $('#inspector').classList.remove('waiting');
      if (this.wantLocal) this.toggleLocal(this.wantLocal);
      if (this.wantCrop) { this.wantCrop = false; this.toggleCrop(); }
      if (!this.before && !this.develop.dragging && !this.crop) {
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

  info(meta, state, changed) {
    const { filename, is_raw, make, model, lens, byte_size, width, height, focal_length_mm, f_number, iso } = meta;
    const title = [filename, meta.copy_label].filter(Boolean).join(' · ');
    $('.info-title strong').textContent = title;
    const captured = state.captured_at ?? meta.captured_at;
    for (const [field, value] of [['title', state.title], ['caption', state.caption],
      ['captured-at', shiftCapture(captured)?.slice(0, 19)]]) {
      const input = $('#' + field);
      if (changed || input !== document.activeElement) {
        input.value = value || '';
        if (field === 'captured-at') this.captureValue = input.value;
      }
    }
    $('#restore-date').disabled = !state.captured_at;
    $('#shift-date').disabled = !shiftCapture(captured);
    $('#info-copy').disabled = state.deleted;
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
    const date = captured?.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace('T', ' ');
    for (const [key, value] of Object.entries({
      Camera: [make, model].filter(Boolean).join(' '), Lens: lens, Captured: date,
      Dimensions: `${width} × ${height}`, 'File size': fileSize(byte_size),
    })) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = key;
      dd.textContent = value || '—';
      list.append(dt, dd);
    }
    $('#hud').textContent = [title, state.title, [make, model].filter(Boolean).join(' '), lens,
      Array.from(exposure.children, el => el.textContent).filter(v => v !== '—').join('   '),
      [width + ' × ' + height, date].filter(Boolean).join('   ')].filter(Boolean).join('\n');
    $('#hud').hidden = !this.hud;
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
    this.info(this.record.meta, state, changed);
    this.updateCulling(this.id, state);
    this.tags(this.id, state.tags, changed);
    this.albums(this.id, state.albums, changed);
    $('#delete').textContent = state.deleted ? 'Restore photo' : 'Move to trash';
    $('#loupe-compare').disabled = Boolean(this.crop) || this.total < 2 || !this.record;
    this.develop.bind(this.record);
    if (!this.develop.dragging) this.tools.sync();
  }

  setBefore(value) {
    this.before = value;
    $('#compare').setAttribute('aria-pressed', value);
    $('#compare span').textContent = value ? 'After' : 'Before';
    $('#before-label').hidden = !value;
  }

  compare() {
    if (!this.record || this.crop) return;
    this.tools.close();
    if (!this.record) return;
    this.eyedropper(false);
    this.setSplit(false);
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
    if (this.split) this.splitFrame((recipe || this.record.state.recipe).crop);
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
        // Sliders can mutate the draft again before either renderer finishes.
        recipe = structuredClone(recipe);
        const local = await this.local?.render(recipe, request.signal);
        if (request.signal.aborted) return;
        if (local) {
          this.engineLabel(this.localMeta?.hdr ? 'WASM · HDR' : 'WASM · SDR');
          const { width, height, rgba, histogram } = local;
          if (this.canvas.width !== width) this.canvas.width = width;
          if (this.canvas.height !== height) this.canvas.height = height;
          this.canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
          this.frameSize(width, height, key, recipe.crop);
          this.img.hidden = true;
          this.canvas.hidden = false;
          this.previewImage = null;
          this.drawClipping(this.warnings, this.canvas, local);
          paintHistogram(histogram);
          this.place();
          return;
        }
        this.engineLabel('Server');
      } else if (this.localMeta && !this.record?.state.recipe.color?.lut_key) {
        this.engineLabel(this.localMeta.hdr ? 'WASM · HDR' : 'WASM · SDR');
      }
      const blob = recipe ? await renderDevelop(this.id, recipe, request.signal, edge)
        : await fetchPreview(this.id, key, request.signal);
      if (request.signal.aborted) return;
      next = URL.createObjectURL(blob);
      const decoded = new Image();
      decoded.src = next;
      await decoded.decode();
      if (request.signal.aborted) return;
      let histogram = null, clipped = false;
      try {
        histogram = jpegHistogram(decoded, this.clipping ? this.warnings : null);
        clipped = Boolean(this.clipping);
      } catch {
        // Pixel readback can be unavailable even for a displayable JPEG.
        if (this.clipping) this.clippingUnavailable();
      }
      const previous = this.url;
      this.img.src = this.url = next;
      this.previewImage = decoded;
      this.canvas.hidden = true;
      this.img.hidden = false;
      if (clipped) this.warnings.hidden = false;
      else this.drawClipping();
      if (previous) URL.revokeObjectURL(previous);
      this.frameSize(decoded.naturalWidth, decoded.naturalHeight, key, recipe?.crop);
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

  frameSize(width, height, key, crop) {
    this.frameRevision = typeof key === 'number' ? key : null;
    if (this.frameRevision === this.record?.state.recipe_rev) crop = this.savedCrop;
    this.frameCrop = crop;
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
    const split = $('#split-image');
    for (const overlay of [this.warnings, $('#crop-overlay'), split, this.splitWarnings]) {
      if (overlay.hidden) continue;
      overlay.style.width = frame.style.width;
      overlay.style.height = frame.style.height;
      overlay.style.transform = frame.style.transform;
    }
    if (this.tools.mode) this.tools.overlay.place(frame);
    if (this.split) {
      const x = (this.divider ?? .5) * w;
      $('#wipe').style.left = x + 'px';
      split.style.clipPath = this.splitWarnings.style.clipPath =
        'inset(0 ' + Math.max(0, (width+w)/2 + this.x - x) + 'px 0 0)';
    }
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

  overlayEvents() {
    const box = $('#crop-box'), layer = $('#crop-overlay');
    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      const dot = document.createElement('i');
      dot.dataset.handle = handle;
      dot.style.left = handle.includes('w') ? '0' : handle.includes('e') ? '100%' : '50%';
      dot.style.top = handle.includes('n') ? '0' : handle.includes('s') ? '100%' : '50%';
      dot.style.cursor = handle + '-resize';
      box.append(dot);
    }
    let start;
    layer.onpointerdown = e => {
      if (e.button || !e.target.dataset.handle) return;
      start = { x: e.clientX, y: e.clientY, handle: e.target.dataset.handle, crop: { ...this.crop } };
      if (e.isTrusted) layer.setPointerCapture(e.pointerId);
    };
    layer.onpointermove = e => {
      if (!start || !this.crop) return;
      Object.assign(this.crop, dragCrop(start.crop, start.handle, (e.clientX - start.x) / layer.clientWidth,
        (e.clientY - start.y) / layer.clientHeight, this.ratio));
      this.drawCrop();
    };
    layer.onpointerup = layer.onlostpointercapture = layer.onpointercancel = () => { start = null; };
    $('#aspect').onclick = e => {
      if (e.target.dataset.ratio == null) return;
      this.ratio = aspect(this.record.meta, this.crop.turns, e.target.dataset.ratio);
      for (const b of $('#aspect').children) b.setAttribute('aria-pressed', b === e.target);
      if (this.ratio) Object.assign(this.crop, centered(this.ratio));
      this.drawCrop();
    };
    $('#crop-transforms').onclick = e => {
      const tool = e.target.dataset.cropTool;
      if (!tool) return;
      transformCrop(this.crop, tool);
      if (tool === 'cw' || tool === 'ccw') $('#aspect button').click();
      this.drawCrop(true);
    };
    $('#straighten').oninput = e => {
      this.crop = { ...this.angleBase, angle_deg: e.target.valueAsNumber };
      this.drawCrop(true, true);
    };
    $('#crop-reset').onclick = () => {
      transformCrop(this.crop, 'reset');
      $('#aspect button').click();
      this.drawCrop(true);
    };
    $('#crop').onclick = () => this.toggleCrop();
    $('#crop-apply').onclick = () => this.endCrop(true);
    $('#crop-cancel').onclick = () => this.endCrop(false);
    $('#split').onclick = () => this.toggleSplit();
    $('#film').onclick = () => this.toggleFilm();
    const wipe = $('#wipe');
    let moving = false;
    wipe.onpointerdown = e => {
      if (e.button) return;
      moving = true;
      if (e.isTrusted) wipe.setPointerCapture(e.pointerId);
    };
    wipe.onpointermove = e => {
      if (!moving) return;
      const rect = this.stage.getBoundingClientRect();
      this.divider = clamp((e.clientX - rect.left) / rect.width, .02, .98);
      this.place();
    };
    wipe.onpointerup = wipe.onpointercancel = wipe.onlostpointercapture = () => { moving = false; };
  }

  toggleClipping() {
    this.clipping = !this.clipping;
    $('#clipping').setAttribute('aria-pressed', this.clipping);
    this.drawClipping();
    if (this.split) this.drawClipping(this.splitWarnings, $('#split-image'));
    this.place();
  }

  clippingUnavailable() {
    this.clipping = false;
    this.warnings.hidden = this.splitWarnings.hidden = true;
    $('#clipping').setAttribute('aria-pressed', false);
    this.events.notify('Clipping warnings need canvas pixel access.');
  }

  drawClipping(layer = this.warnings, source = this.previewImage || this.canvas, pixels = null) {
    layer.hidden = true;
    if (!this.clipping || (!pixels && source.hidden)) return;
    const width = pixels ? pixels.width : (source.naturalWidth || source.width);
    const height = pixels ? pixels.height : (source.naturalHeight || source.height);
    if (!width || !height) return;
    if (layer.width !== width) layer.width = width;
    if (layer.height !== height) layer.height = height;
    const ctx = layer.getContext('2d', { willReadFrequently: true });
    try {
      let image;
      if (pixels) {
        const data = new Uint8ClampedArray(pixels.rgba);
        clippingPixels(data);
        image = new ImageData(data, width, height);
      } else {
        ctx.drawImage(source, 0, 0);
        image = ctx.getImageData(0, 0, width, height);
        clippingPixels(image.data);
      }
      ctx.putImageData(image, 0, 0);
      layer.hidden = false;
    } catch {
      this.clippingUnavailable();
    }
  }

  eyedropper(active = !this.picking) {
    if (active && (!this.record || this.crop || this.autoRequest)) return;
    if (active) {
      this.tools.close();
      if (!this.record) return;
      if (this.before) this.compare();
      this.setSplit(false);
    }
    this.picking = active;
    this.stage.classList.toggle('picking', active);
    $('#eyedropper').setAttribute('aria-pressed', active);
    $('#pick-hint').hidden = !active;
  }

  async auto(mode, point) {
    if (!this.record || this.crop || this.autoRequest) return;
    this.develop.finishDrag();
    if (!this.record) return;
    const id = this.id, base = structuredClone(this.record.state.recipe);
    const f32Json = r => JSON.stringify(r, (_, v) => typeof v === 'number' ? Math.fround(v) : v);
    const baseKey = f32Json(base);
    const request = this.autoRequest = new AbortController();
    try {
      const local = this.local || this.pendingEngine?.engine;
      let result;
      if (point) {
        const { x, y } = point;
        const wb = await local?.pickWB(base, x, y) ?? await pickWB(id, base, x, y, request.signal);
        if (wb.unusable) throw Object.assign(new Error(), { status: 400 });
        result = { ...base, wb };
      } else result = await local?.auto(base, mode);
      if (request.signal.aborted) return;
      const recipe = result ?? (await autoPhoto(id, base, mode, request.signal)).recipe;
      if (request.signal.aborted || this.id !== id || this.crop || this.develop.dragging ||
          baseKey !== f32Json(this.record.state.recipe)) return;
      if (mode === 'wb' && recipe.wb.temp === base.wb.temp && recipe.wb.tint === base.wb.tint &&
          base.wb.temp === 0 && base.wb.tint === 0) {
        this.events.notify('No neutral reference found for Auto WB');
        return;
      }
      this.develop.recipe = recipe;
      this.develop.save();
    } catch (error) {
      if (!request.signal.aborted) this.events.notify(point && error.status === 400
        ? 'Patch is clipped or too dark. Sample a neutral midtone.'
        : (point ? 'White balance failed. ' : 'Auto failed. ') + error.message);
    } finally {
      if (this.autoRequest === request) this.autoRequest = null;
    }
  }

  toggleLocal(mode) {
    if (this.tools.mode === mode) return this.tools.close();
    this.wantCrop = false;
    this.tools.close();
    this.develop.finishDrag();
    // Finishing the previous edit may have started a deferred photo switch.
    if (!this.record) { this.wantLocal = mode; return; }
    this.wantLocal = null;
    this.autoRequest?.abort();
    this.autoRequest = null;
    this.endCrop(true);
    this.eyedropper(false);
    this.setSplit(false);
    if (this.before) this.compare();
    this.setTab('develop');
    this.tools.open(mode);
    this.place();
  }

  toggleCrop() {
    this.wantLocal = null;
    this.tools.close();
    if (this.crop) return this.endCrop(true);
    this.develop.finishDrag();
    if (!this.record) { this.wantCrop = true; return; }
    this.eyedropper(false);
    this.setSplit(false);
    this.setBefore(false);
    this.zoom = this.x = this.y = 0;
    $('#zoom').textContent = 'Fit';
    this.inspector(true);
    this.crop = cropSpace(this.record.state.recipe.crop, this.record.meta, true);
    this.cropUI(true);
    $('#aspect button').click();
    this.cancelRender();
    this.drawCrop(true);
    this.place();
  }

  cropUI(active) {
    this.root.classList.toggle('cropping', active);
    $('#crop-overlay').hidden = $('#crop-panel').hidden = !active;
    for (const id of ['back', 'delete', 'prev', 'next', 'similar']) $('#'+id).inert = active;
    $('#zoom').disabled = $('#compare').disabled = $('#split').disabled = active;
    $('#loupe-compare').disabled = active || this.total < 2 || !this.record;
    $('#crop').setAttribute('aria-pressed', active);
  }

  drawCrop(render = false, straightening = false) {
    if (!straightening) this.angleBase = { ...this.crop };
    this.crop = constrainCrop(this.crop, this.record.meta);
    $('#crop-overlay').style.setProperty('--angle', this.crop.angle_deg + 'deg');
    const { left, top, right, bottom, angle_deg } = this.crop;
    Object.assign($('#crop-box').style, { left: left*100 + '%', top: top*100 + '%',
      width: (right-left)*100 + '%', height: (bottom-top)*100 + '%' });
    for (const flip of ['flip_h', 'flip_v']) {
      $('[data-crop-tool="' + flip + '"]').setAttribute('aria-pressed', this.crop[flip]);
    }
    $('#straighten').value = angle_deg;
    $('#crop-panel output').value = angle_deg.toFixed(1) + '°';
    if (render) this.render('crop', { ...this.record.state.recipe, crop: { ...this.crop, ...edges } });
  }

  endCrop(apply) {
    if (!this.crop) return;
    const crop = cropSpace(this.crop, this.record.meta);
    this.crop = null;
    this.cropUI(false);
    this.cancelRender();
    if (apply && Object.keys(crop).some(key => Math.abs(Number(crop[key]) - Number(this.record.state.recipe.crop[key])) > 1e-7)) {
      this.develop.recipe.crop = crop;
      this.develop.save();
    } else if (this.events.savingRecipe(this.id)) this.render('draft', this.record.state.recipe);
    else this.render(this.record.state.recipe_rev);
  }

  toggleSplit() {
    if (!this.record || this.crop) return;
    this.tools.close();
    if (!this.record) return;
    if (this.before) this.compare();
    this.eyedropper(false);
    this.setSplit(!this.split);
  }

  setSplit(active) {
    this.split = active;
    $('#split').setAttribute('aria-pressed', active);
    $('#wipe').hidden = !active;
    if (active) this.splitFrame(this.record.state.recipe.crop);
    else {
      this.splitRequest?.abort();
      this.splitKey = null;
      for (const canvas of [$('#split-image'), this.splitWarnings]) {
        canvas.hidden = true;
        canvas.width = canvas.height = 0;
      }
    }
    this.place();
  }

  async splitFrame(crop) {
    const key = JSON.stringify(crop);
    if (!this.split || this.splitKey === key) return;
    this.splitKey = key;
    this.splitRequest?.abort();
    const { signal } = this.splitRequest = new AbortController();
    const canvas = $('#split-image');
    // Match the After geometry so details align across the wipe, even at 1:1.
    const neutral = { version: 1, crop };
    try {
      const local = await this.local?.render(neutral, signal);
      if (signal.aborted) return;
      const frame = local ? new ImageData(local.rgba, local.width, local.height)
        : await createImageBitmap(await renderDevelop(this.id, neutral, signal, 2048));
      try {
        if (signal.aborted) return;
        canvas.width = frame.width;
        canvas.height = frame.height;
        const ctx = canvas.getContext('2d');
        if (local) ctx.putImageData(frame, 0, 0);
        else ctx.drawImage(frame, 0, 0);
        canvas.hidden = false;
        this.drawClipping(this.splitWarnings, canvas, local);
        this.place();
      } finally { frame.close?.(); }
    } catch (error) {
      if (!signal.aborted) { this.setSplit(false); this.events.error(error); }
    }
  }

  toggleFilm() {
    this.filmstrip(!this.film);
    try { localStorage.setItem('soret.film', this.film); } catch {}
  }

  filmstrip(active) {
    this.film = active;
    $('#film').setAttribute('aria-pressed', active);
    const strip = $('#filmstrip');
    strip.hidden = !active;
    const items = active ? this.events.nearby() : [];
    const key = this.events.current() + ':' + items.map(([i, p]) => [i, p.id, p.recipe_rev, p.has_smart_preview].join('/')).join(',');
    if (this.stripKey === key) return;
    this.stripKey = key;
    strip.replaceChildren();
    for (const [index, photo] of items) {
      const button = document.createElement('button'), thumb = new Image();
      thumb.alt = button.title = photo.filename;
      thumb.src = photoPath(photo.id) + '/thumb?rev=' + photo.recipe_rev;
      button.append(thumb);
      button.setAttribute('aria-pressed', photo.id === this.events.current());
      button.onclick = () => { if (!this.crop) this.events.choose(index, photo.id); };
      strip.append(button);
    }
    const selected = strip.querySelector('[aria-pressed=true]');
    if (selected) strip.scrollLeft = selected.offsetLeft - (strip.clientWidth - selected.offsetWidth) / 2;
  }


  panEvents() {
    this.stage.onpointerdown = e => {
      if ((this.tools.mode && !this.tools.wantsPan(e)) || this.crop || e.target.closest('#wipe') || e.button !== 0 || (!this.url && this.canvas.hidden)) return;
      if (this.picking) {
        const crop = this.record.state.recipe.crop;
        if (this.develop.dragging || !this.frameCrop || Object.keys(crop).some(k => this.frameCrop[k] !== crop[k])) {
          this.events.notify('Wait for the updated preview, then click again.');
          return;
        }
        const rect = (this.canvas.hidden ? this.img : this.canvas).getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
        if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
          this.eyedropper(false);
          this.auto('pick', { x, y });
        }
        return;
      }
      if (e.isTrusted) this.stage.setPointerCapture(e.pointerId);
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
      if (!this.tools.mode && this.drag && !this.drag.moved) {
        const rect = this.stage.getBoundingClientRect();
        this.cycleZoom(e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
      }
      this.drag = null;
    };
    this.stage.onlostpointercapture = () => { this.drag = null; };
  }
}
