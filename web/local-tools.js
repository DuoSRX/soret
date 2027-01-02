import { clamp } from './darkroom.js';
import { adjustments, axes, brushDefaults, component, defaultAdjustments, limits, maskName, newMask,
  pointCount, shapeNames, spotDefaults } from './local-edits.js';
import { LocalOverlay } from './local-overlay.js';

const $ = selector => document.querySelector(selector);
const pressed = (button, value) => button.setAttribute('aria-pressed', Boolean(value));
const radius = ['radius', 'Size (radius)', .002, .25, .001];
const feather = ['feather', 'Feather', 0];
const opacity = ['opacity', 'Opacity', 0];
const shapeSliders = {
  Raster: [['refine', 'Refine Edges', 0], feather],
  Radial: [['angle_deg', 'Rotation', -180, 180, .1], feather],
  Brush: [radius, feather, ['flow', 'Flow', 0]],
  LumaRange: [['low', 'Low', 0, 1, .01], ['high', 'High', 0, 1, .01], feather],
  ColorRange: [['range', 'Range', 0], feather],
};
const hints = {
  Raster: 'Refine the saved selection against the photo edges.',
  Linear: 'Drag either end to change the gradient, or drag the middle pin to move it.',
  Radial: 'Drag the center to move, the edges to resize, or the rotation pin to rotate.',
  Brush: 'Paint on the photo. Hold Alt / Option to subtract. Use [ and ] to resize.',
  LumaRange: 'High at 1.00 includes HDR highlights.',
  ColorRange: 'Click the photo to sample a color.',
};

function button(label, click, title = label) {
  const el = document.createElement('button');
  el.textContent = label;
  el.title = title;
  el.onclick = click;
  return el;
}

export class LocalTools {
  defaults = { ...spotDefaults };
  brush = { ...brushDefaults };
  pins = true;
  ruby = true;
  sliders = [];

  constructor(loupe) {
    this.loupe = loupe;
    this.dev = loupe.develop;
    this.notify = loupe.events.notify;
    this.overlay = new LocalOverlay(this);
    $('#develop .selective').before($('#local-controls').content.cloneNode(true));
    for (const b of document.querySelectorAll('[data-local]')) b.onclick = () => loupe.toggleLocal(b.dataset.local);
    $('#local-done').onclick = () => this.close();
    this.spotControls();
    this.maskControls();
  }

  get engine() { return this.loupe.local || this.loupe.pendingEngine.engine; }
  get recipe() { return this.dev.recipe; }
  get spot() { return this.recipe.spots[this.spotIndex]; }
  get mask() { return this.recipe.masks[this.maskIndex]; }
  get current() { return this.pendingBrush || this.mask?.components[this.componentIndex]; }
  get kind() { return this.current && Object.keys(this.current.shape)[0]; }
  get shape() { return this.current?.shape[this.kind]; }
  get size() { return axes(this.dev.meta); }
  get needsBrushOperation() {
    // Repeating either operation with a separate stroke can erase or fill the mask.
    const prev = this.mask?.components[this.componentIndex];
    return this.kind === 'Brush' && Boolean(prev?.shape.Brush && (prev.op === 'Intersect' || prev.invert));
  }

  open(mode) {
    this.mode = mode;
    this.session = new AbortController();
    const { signal } = this.session;
    window.addEventListener('keyup', e => this.releaseKey(e.key, e.code), { signal });
    window.addEventListener('blur', () => this.releaseKey(), { signal });
    this.spotIndex = this.recipe.spots.length - 1;
    this.selectMask(this.recipe.masks.length - 1);
    this.showPanel();
    this.sync();
    this.dev.root.scrollTop = 0;
  }

  close() {
    if (!this.mode) return;
    this.session.abort();
    this.mode = null;
    this.radiusKey = null;
    this.overlay.clear();
    this.showPanel();
    this.dev.finishDrag();
  }

  showPanel() {
    for (const b of document.querySelectorAll('[data-local]')) pressed(b, b.dataset.local === this.mode);
    this.dev.root.classList.toggle('local-mode', !!this.mode);
    $('#local-done').hidden = !this.mode;
    $('#spot-panel').hidden = this.mode !== 'spots';
    $('#mask-panel').hidden = this.mode !== 'masks';
  }

  // Use the same draft, history and deferred navigation as the global controls.
  begin(radiusKey) {
    this.radiusKey = radiusKey;
    this.dev.dragPhotoId = this.dev.meta.id;
  }

  preview(coverage = true) {
    this.dev.changed = true;
    if (coverage) this.overlay.refresh();
    this.dev.preview(this.dev.dragPhotoId, this.recipe);
  }

  // Keep the draft stable across a worker round trip. Apply only to the
  // originating session, even when the user leaves the photo and comes back.
  async request(read, apply) {
    if (this.dev.dragging) return;
    const { signal } = this.session;
    const { recipe, mask, current } = this;
    this.begin();
    try {
      const result = await read(signal);
      if (signal.aborted || recipe !== this.recipe || !this.dev.dragging) return;
      if (mask !== this.mask || current !== this.current) return this.dev.finishDrag();
      apply(result);
      this.dev.save();
    } catch (error) {
      if (signal.aborted || recipe !== this.recipe) return;
      this.dev.finishDrag();
      this.notify(error.message);
    }
  }

  sync() {
    if (!this.mode) return;
    if (this.mode === 'spots') {
      if (!this.spot) this.spotIndex = this.recipe.spots.length - 1;
      if (this.spot) for (const key of Object.keys(spotDefaults)) this.defaults[key] = this.spot[key];
      $('#spot-count').value = this.recipe.spots.length + ' / ' + limits.spots;
      $('#spot-repick').disabled = $('#spot-delete').disabled = !this.spot;
      $('#spot-clear').disabled = !this.recipe.spots.length;
      pressed($('#spot-pins'), this.pins);
      for (const mode of ['Heal', 'Clone']) pressed($('#spot-' + mode.toLowerCase()), (this.spot || this.defaults).mode === mode);
    } else {
      if (!this.mask) this.selectMask(this.recipe.masks.length - 1);
      else if (!this.mask.components.length && !this.pendingBrush) this.armBrush(-1);
      else if (!this.current && this.componentIndex >= 0) this.selectMask(this.maskIndex);
      this.drawMasks();
    }
    this.drawSliders();
    this.overlay.refresh();
  }

  wantsPan(event) {
    return event.shiftKey || this.overlay.layer.classList.contains('pan');
  }

  releaseKey(key, code) {
    if (!key || key === ' ' || code === 'Space') this.overlay.layer.classList.remove('pan');
    if (this.radiusKey && (!key || key === this.radiusKey || (code && code === this.radiusCode))) {
      this.radiusKey = null;
      this.radiusCode = null;
      this.dev.finishDrag();
    }
  }

  shortcut(key, repeat, code = '') {
    if (!this.mode) return false;
    if (key === ' ') {
      this.overlay.layer.classList.add('pan');
      this.overlay.hideCursor();
    } else if (key === 'enter') return true;
    else if (key === 'escape') this.close();
    else if (key === 'delete' || key === 'backspace') {
      // Never send the underlying photo to Trash from a local tool.
      if (!repeat && !this.dev.dragging && this.mode === 'spots') this.removeSpot();
    } else if (key === 'h' && this.mode === 'spots') {
      if (!repeat) $('#spot-pins').click();
    } else if (key === 'o' && this.mode === 'masks') {
      if (!repeat) $('#mask-ruby').click();
    } else if (key === '[' || key === ']') {
      if (this.dev.dragging && key !== this.radiusKey && (!code || code !== this.radiusCode)) return true;
      const spot = this.mode === 'spots';
      if (!spot && this.kind !== 'Brush') return true;
      const value = (spot ? this.spot || this.defaults : this.shape).radius;
      const step = Math.max(.001, Math.round(value * 200) / 1000);
      const next = clamp(+(value + (key === ']' ? step : -step)).toFixed(3), .002, .25);
      if (next === value) return true;
      this.setValue(spot ? 'spot' : 'Brush', 'radius', next);
      this.drawSliders();
      if (spot ? this.spot : !this.pendingBrush) {
        // Treat a held key like a slider drag, including deferred navigation.
        this.radiusCode = code || (key === '[' ? 'BracketLeft' : 'BracketRight');
        this.begin(key);
        this.preview();
      } else this.overlay.refresh();
    } else return false;
    return true;
  }

  spotControls() {
    for (const mode of ['Heal', 'Clone']) {
      $('#spot-' + mode.toLowerCase()).onclick = () => {
        this.defaults.mode = mode;
        if (!this.spot) return this.sync();
        this.spot.mode = mode;
        this.dev.save();
      };
    }
    this.addSliders($('#spot-sliders'), 'spot', [radius, feather, opacity]);
    $('#spot-pins').onclick = () => { this.pins = !this.pins; this.sync(); };
    $('#spot-delete').onclick = () => this.removeSpot();
    $('#spot-clear').onclick = () => { this.recipe.spots = []; this.dev.save(); };
    $('#spot-repick').onclick = () => {
      const { x, y, radius } = this.spot;
      const recipe = structuredClone(this.recipe);
      recipe.spots.splice(this.spotIndex, 1);
      this.request(signal => this.engine.suggestSpotSource(recipe, x, y, radius, signal),
        source => Object.assign(this.spot, source));
    };
  }

  removeSpot() {
    if (!this.spot) return;
    this.recipe.spots.splice(this.spotIndex, 1);
    this.dev.save();
  }

  maskControls() {
    for (const [kind, label] of Object.entries(shapeNames)) {
      const b = button(label, () => this.add(kind, 'Add', true));
      b.dataset.shape = kind;
      $('#mask-add').append(b);
      $('#component-type').add(new Option(label, kind));
    }
    $('#component-type').value = 'Brush';
    $('#component-type').onchange = e => e.target.blur();
    $('#component-actions').onclick = e => {
      if (e.target.dataset.op) this.add($('#component-type').value, e.target.dataset.op, false);
    };
    const name = $('#mask-name');
    const clampName = () => {
      const value = maskName(name.value);
      if (name.value !== value) name.value = value;
    };
    name.oninput = e => { if (!e.isComposing) clampName(); };
    name.addEventListener('compositionend', clampName);
    name.onchange = () => {
      if (!this.mask) return;
      clampName();
      this.mask.name = name.value;
      this.dev.save();
    };
    name.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); name.blur(); }
    };
    $('#mask-invert').onclick = () => { this.mask.invert = !this.mask.invert; this.dev.save(); };
    $('#mask-duplicate').onclick = () => {
      if (this.maskLimit()) return;
      if (pointCount(this.recipe.masks) + pointCount([this.mask]) > limits.points) return this.notify('A recipe can hold 4096 brush points.');
      const copy = structuredClone(this.mask);
      copy.name = maskName(copy.name + ' copy');
      this.recipe.masks.splice(this.maskIndex + 1, 0, copy);
      this.selectMask(this.maskIndex + 1);
      this.dev.save();
    };
    $('#mask-delete').onclick = () => {
      this.recipe.masks.splice(this.maskIndex, 1);
      this.selectMask(Math.min(this.maskIndex, this.recipe.masks.length - 1));
      this.dev.save();
    };
    $('#mask-ruby').onclick = () => { this.ruby = !this.ruby; this.sync(); };
    $('#mask-reset').onclick = () => { this.mask.adjustments = defaultAdjustments(); this.dev.save(); };
    $('#pick-color').onclick = () => {
      pressed($('#pick-color'), true);
      $('#shape-hint').textContent = 'Click a color in the photo to sample it.';
      this.overlay.layer.focus({ preventScroll: true });
    };
    this.addSliders($('#mask-strength'), 'mask', [opacity]);
    for (const [kind, specs] of Object.entries(shapeSliders)) this.addSliders($('#shape-sliders'), kind, specs);
    for (const [label, specs] of Object.entries(adjustments)) {
      const h = document.createElement('h3');
      h.textContent = label;
      $('#mask-adjustments').append(h);
      this.addSliders($('#mask-adjustments'), 'local', specs);
    }
  }

  maskLimit() {
    if (this.recipe.masks.length < limits.masks) return false;
    this.notify('A photo can hold 16 masks.');
    return true;
  }

  selectMask(index) {
    if (this.maskIndex !== index) this.overlay.hideRuby();
    this.maskIndex = index;
    this.pendingBrush = null;
    this.componentIndex = (this.mask?.components.length || 0) - 1;
    // Only an explicit component-row selection edits a saved stroke.
    if (this.mask && (!this.current || this.kind === 'Brush')) this.armBrush(this.componentIndex);
  }

  armBrush(index, op = 'Add') {
    // Empty strokes are invalid in a recipe. Keep the next stroke in the UI.
    this.componentIndex = index;
    const previous = this.mask.components[index];
    const settings = previous?.shape.Brush || this.brush;
    this.pendingBrush = component('Brush', previous?.op ?? op, { ...settings, points: [] });
    this.pendingBrush.invert = previous?.invert ?? false;
  }

  add(kind, op, createMask) {
    if (this.dev.dragging || (createMask && this.maskLimit())) return;
    if (!createMask && this.mask.components.length >= limits.components) return this.notify('A mask can hold 64 components.');
    if (kind === 'Brush' && pointCount(this.recipe.masks) >= limits.points) return this.notify('A recipe can hold 4096 brush points.');
    const apply = data => {
      if (createMask) {
        this.recipe.masks.push(newMask(shapeNames[kind] + ' ' + (this.recipe.masks.length + 1)));
        this.selectMask(this.recipe.masks.length - 1);
      }
      this.pendingBrush = null;
      if (kind === 'Brush') this.armBrush(-1, op);
      else this.componentIndex = this.mask.components.push(component(kind, op, data)) - 1;
    };
    if (kind !== 'Linear' && kind !== 'Radial') {
      apply();
      if (kind === 'Brush' && !createMask) return this.sync();
      return this.dev.save();
    }
    // Place new gradients inside the visible crop, including rotated frames.
    const map = (x, y) => this.overlay.map({ x, y }, true);
    this.request(async () => {
      if (kind === 'Linear') {
        const [a, b] = await Promise.all([map(.5, .25), map(.5, .75)]);
        return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
      }
      const [p, u, v] = await Promise.all([map(.5, .5), map(.74, .5), map(.5, .7)]);
      const { sx, sy } = this.size;
      const length = q => clamp(Math.hypot((q.x-p.x)*sx, (q.y-p.y)*sy), .002, 2);
      return { cx: p.x, cy: p.y, rx: length(u), ry: length(v),
        angle_deg: Math.atan2((u.y-p.y)*sy, (u.x-p.x)*sx) * 180 / Math.PI };
    }, apply);
  }

  drawMasks() {
    const { masks } = this.recipe;
    $('#mask-count').value = masks.length + ' / ' + limits.masks;
    const list = $('#mask-list');
    // Keep the actual buttons during save acknowledgements so a rename
    // field's change event cannot remove the target of the next click.
    while (list.children.length > masks.length) list.lastChild.remove();
    masks.forEach((mask, i) => {
      let row = list.children[i];
      if (!row) {
        row = document.createElement('div');
        const eye = button('', () => {
          const m = this.recipe.masks[i];
          m.enabled = !m.enabled;
          this.dev.save();
        });
        eye.innerHTML = '<svg><use href="#i-eye"/></svg>';
        row.append(eye, button('', () => { this.selectMask(i); this.sync(); }));
        list.append(row);
      }
      const [eye, select] = row.children;
      eye.title = mask.enabled ? 'Disable mask' : 'Enable mask';
      eye.setAttribute('aria-label', eye.title);
      pressed(eye, mask.enabled);
      select.title = select.textContent = mask.name || 'Mask ' + (i + 1);
      pressed(select, i === this.maskIndex);
    });
    $('#active-mask').hidden = !this.mask;
    if (!this.mask) return;
    if (document.activeElement !== $('#mask-name')) $('#mask-name').value = this.mask.name;
    pressed($('#mask-invert'), this.mask.invert);
    pressed($('#mask-ruby'), this.ruby);
    const components = this.mask.components;
    $('#component-count').value = components.length + ' / ' + limits.components;
    const rows = $('#component-list');
    const items = this.pendingBrush ? [...components, this.pendingBrush] : components;
    const status = this.needsBrushOperation ? ' · choose operation' : ' · ready';
    while (rows.children.length > items.length) rows.lastChild.remove();
    for (const [i, c] of items.entries()) {
      let row = rows.children[i];
      if (!row) {
        row = document.createElement('div');
        const remove = button('×', null, 'Delete component');
        remove.setAttribute('aria-label', 'Delete component');
        row.append(button('', null), button('Invert', null), remove);
        rows.append(row);
      }
      const [select, invert, remove] = row.children;
      const kind = Object.keys(c.shape)[0], pending = c === this.pendingBrush;
      const prefix = { Add: '+', Subtract: '−', Intersect: '∩' }[c.op];
      const label = kind === 'Raster' ? (c.shape.Raster.label || 'Raster') : shapeNames[kind];
      select.title = c.op + ' ' + label;
      select.textContent = prefix + ' ' + label + (pending ? status : '');
      select.onclick = () => {
        if (pending) return;
        this.pendingBrush = null;
        this.componentIndex = i;
        this.sync();
      };
      invert.onclick = () => { c.invert = !c.invert; pending ? this.sync() : this.dev.save(); };
      remove.hidden = pending && !components.length;
      remove.onclick = () => {
        if (pending) {
          this.pendingBrush = null;
          this.componentIndex = -1;
          return this.sync();
        }
        components.splice(i, 1);
        if (this.componentIndex === i) this.selectMask(this.maskIndex);
        else if (this.componentIndex > i) this.componentIndex--;
        this.dev.save();
      };
      pressed(select, this.current === c);
      pressed(invert, c.invert);
    }
    $('#shape-hint').textContent = hints[this.kind] || 'Choose a component type and an operation.';
    $('#color-picker').hidden = this.kind !== 'ColorRange';
    if (this.kind === 'ColorRange') {
      const { hue_deg, chroma } = this.shape;
      $('#color-picker i').style.backgroundColor = 'oklch(70% ' + chroma + ' ' + hue_deg + ')';
      $('#color-picker output').value = Math.round(hue_deg) + '° · ' + chroma.toFixed(3);
      pressed($('#pick-color'), false);
    }
  }

  section(group) {
    if (group === 'spot') return this.mode === 'spots' && (this.spot || this.defaults);
    if (this.mode !== 'masks' || !this.mask) return;
    if (group === 'mask') return this.mask;
    if (group === 'local') return this.mask.adjustments;
    if (group === this.kind) return this.shape;
  }

  setValue(group, key, value) {
    const target = this.section(group);
    if (group === 'spot') this.defaults[key] = value;
    if (group === 'Brush') this.brush[key] = value;
    if (key === 'low') value = Math.min(target.high, value);
    if (key === 'high') value = Math.max(target.low, value);
    target[key] = value;
  }

  addSliders(root, group, specs) {
    for (const [key, name, min = -100, max = 100, step = 1] of specs) {
      const row = document.createElement('div'), id = group.toLowerCase() + '-' + key;
      row.className = 'slider';
      row.innerHTML = `<label for="${id}">${name}</label>
        <input type="range" id="${id}" min="${min}" max="${max}" step="${step}"><output for="${id}"></output>`;
      const input = row.querySelector('input');
      input.onpointerdown = e => { if (!e.button) this.begin(); };
      input.oninput = () => {
        this.begin();
        this.setValue(group, key, input.valueAsNumber);
        this.drawSliders();
        if (group === 'spot' && !this.spot || group === 'Brush' && this.pendingBrush) this.overlay.refresh();
        else this.preview(group !== 'local');
      };
      input.onchange = input.onblur = input.onpointercancel = () => this.dev.finishDrag();
      input.onpointerup = () => { this.dev.finishDrag(); input.blur(); };
      this.sliders.push(() => {
        const target = this.section(group);
        row.hidden = !target;
        if (!target) return;
        const value = target[key], neutral = Math.max(0, min);
        input.value = value;
        const percent = v => (v - min) / (max - min) * 100 + '%';
        input.style.setProperty('--start', percent(Math.min(neutral, value)));
        input.style.setProperty('--end', percent(Math.max(neutral, value)));
        row.lastElementChild.value = key === 'angle_deg' ? value.toFixed(1) + '°'
          : value.toFixed(step === 1 ? 0 : step === .001 ? 3 : 2);
        row.classList.toggle('changed', group === 'local' && value !== 0);
      });
      root.append(row);
    }
  }

  drawSliders() {
    for (const draw of this.sliders) draw();
  }
}
