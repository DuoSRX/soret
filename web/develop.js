import { exportPhoto } from './api.js';

// [wire key, label, minimum, maximum, step]. Unspecified ranges are signed.
const groups = [
  ['wb', 'White balance', [['temp', 'Temp'], ['tint', 'Tint']]],
  ['tone', 'Tone', [
    ['exposure_ev', 'Exposure', -5, 5, .05], ['contrast', 'Contrast'],
    ['highlights', 'Highlights'], ['shadows', 'Shadows'], ['whites', 'Whites'], ['blacks', 'Blacks'],
  ]],
  ['color', 'Color', [['vibrance', 'Vibrance'], ['saturation', 'Saturation']]],
  ['detail', 'Detail', [
    ['clarity', 'Clarity'], ['dehaze', 'Dehaze'], ['sharpen_amount', 'Sharpen', 0, 150],
    ['sharpen_radius', 'Radius', .5, 3, .1], ['sharpen_masking', 'Masking', 0], ['vignette', 'Vignette'],
  ]],
  ['denoise', 'Denoise', [['luma', 'Luma', 0], ['luma_detail', 'Detail', 0], ['chroma', 'Chroma', 0]]],
  ['crop', 'Transform & crop', [
    ['angle_deg', 'Straighten', -45, 45, .1], ['left', 'Left', 0, 1, .001],
    ['top', 'Top', 0, 1, .001], ['right', 'Right', 0, 1, .001], ['bottom', 'Bottom', 0, 1, .001],
  ]],
];
const edges = { left: 0, top: 0, right: 1, bottom: 1 };
const cropDefaults = { ...edges, turns: 0, angle_deg: 0, flip_h: false, flip_v: false };
const defaults = defaultRecipe();

// Mirror Recipe v1, including defaults for fields without a slider.
export function defaultRecipe() {
  const wheel = () => ({ hue_deg: 0, saturation: 0, luminance: 0 });
  const bands = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];
  return {
    version: 1, wb: { temp: 0, tint: 0 },
    tone: { exposure_ev: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 },
    curves: { master: [], red: [], green: [], blue: [] },
    color: {
      vibrance: 0, saturation: 0, lut_strength: 1,
      hsl: Object.fromEntries(bands.map(b => [b, { hue: 0, saturation: 0, luminance: 0 }])),
      grade: { shadows: wheel(), midtones: wheel(), highlights: wheel(), balance: 0, blending: 50 },
    },
    denoise: { luma: 0, chroma: 0, luma_detail: 50 },
    detail: { clarity: 0, dehaze: 0, sharpen_amount: 0, sharpen_radius: 1, sharpen_masking: 0, vignette: 0 },
    crop: { ...cropDefaults },
  };
}

function transformCrop(c, tool) {
  const { left, top, right, bottom } = c;
  if (tool === 'cw' || tool === 'ccw') {
    // The server turns first, then mirrors. One reflection reverses rotation.
    const mirrored = Boolean(c.flip_h) !== Boolean(c.flip_v);
    c.turns = (c.turns + ((tool === 'cw') !== mirrored ? 1 : 3)) % 4;
    Object.assign(c, tool === 'cw'
      ? { left: 1 - bottom, top: left, right: 1 - top, bottom: right }
      : { left: top, top: 1 - right, right: bottom, bottom: 1 - left });
  } else if (tool === 'flip_h') {
    Object.assign(c, { flip_h: !c.flip_h, left: 1 - right, right: 1 - left });
  } else if (tool === 'flip_v') {
    Object.assign(c, { flip_v: !c.flip_v, top: 1 - bottom, bottom: 1 - top });
  } else if (tool === 'reset') Object.assign(c, cropDefaults);
}

function centeredCrop(meta, turns, ratio) {
  let source = meta.width / meta.height;
  // The catalog already reports auto-oriented dimensions.
  if (turns % 2) source = 1 / source;
  const w = Math.min(1, ratio / source), h = Math.min(1, source / ratio);
  return { left: (1 - w) / 2, top: (1 - h) / 2, right: (1 + w) / 2, bottom: (1 + h) / 2 };
}

export class Develop {
  controls = [];
  get dragging() { return Boolean(this.dragPhotoId); }

  constructor(root, { preview, commit, notify, finished }) {
    this.root = root;
    this.preview = preview;
    this.commit = commit;
    this.finished = finished;
    root.innerHTML = `
      <div class="develop-header">
        <div class="engine-bar"><span id="engine">Loading…</span>
          <button id="full-export"><svg><use href="#i-download"/></svg><span>Full-Res Export</span></button>
        </div>
        <div class="scope">
          <canvas id="histogram" width="768" height="216" role="img" aria-label="RGB and luma histogram"></canvas>
          <i id="clip-shadows" title="Shadow clipping"></i><i id="clip-highlights" title="Highlight clipping"></i>
        </div>
        <div class="recipe-bar"><button id="copy">Copy recipe</button><button id="paste" disabled>Paste</button><button id="reset">Reset all</button></div>
      </div>`;
    this.exportControls(notify);
    root.querySelector('#copy').onclick = () => {
      this.clipboard = structuredClone(this.recipe);
      root.querySelector('#paste').disabled = false;
      notify('Recipe copied');
    };
    root.querySelector('#paste').onclick = () => {
      this.recipe = structuredClone(this.clipboard);
      this.save();
    };
    root.querySelector('#reset').onclick = () => {
      const id = this.dragPhotoId || this.meta.id;
      this.dragPhotoId = null;
      this.changed = false;
      this.preview(id, defaultRecipe(), true);
      this.commit(id, 'ResetRecipe');
      this.finished();
    };
    for (const [section, title, sliders] of groups) {
      const group = document.createElement('details');
      group.open = true;
      group.innerHTML = `<summary>${title}</summary>`;
      if (section === 'crop') this.transforms(group);
      for (const spec of sliders) this.slider(group, section, ...spec);
      root.append(group);
    }
  }

  exportControls(notify) {
    const dialog = document.querySelector('#export');
    const button = this.root.querySelector('#full-export');
    const format = dialog.querySelector('#export-format');
    const quality = dialog.querySelector('#export-quality');
    format.onchange = () => { quality.disabled = format.value === 'png'; };
    button.onclick = () => {
      const { id, filename, mime } = this.meta;
      const recipe = structuredClone(this.recipe);
      dialog.querySelector('#export-name').textContent = filename +
        (mime === 'image/x-adobe-dng' ? ' · Embedded DNG preview' : '');
      dialog.showModal();
      dialog.querySelector('form').onsubmit = async event => {
        event.preventDefault();
        const type = format.value;
        const ext = type === 'jpeg' ? 'jpg' : type;
        dialog.close();
        button.disabled = true;
        const label = button.querySelector('span');
        label.textContent = 'Exporting…';
        try {
          const blob = await exportPhoto(id, recipe, type, quality.disabled ? 92 : quality.valueAsNumber);
          const link = document.createElement('a');
          link.download = filename.replace(/\.[^.]*$/, '') + '.' + ext;
          link.href = URL.createObjectURL(blob);
          // Firefox consumes the URL asynchronously after the click.
          try { link.click(); }
          finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
        } catch (error) {
          notify('Export failed. ' + error.message);
        } finally {
          label.textContent = 'Full-Res Export';
          button.disabled = false;
        }
      };
    };
    dialog.onclose = () => { dialog.querySelector('form').onsubmit = null; };
  }

  transforms(group) {
    group.insertAdjacentHTML('beforeend', `
      <div class="transforms">
        <button data-tool="ccw" title="Rotate 90° counterclockwise">↶ 90°</button>
        <button data-tool="cw" title="Rotate 90° clockwise">↷ 90°</button>
        <button data-tool="flip_h">Flip H</button><button data-tool="flip_v">Flip V</button>
        <select aria-label="Crop aspect preset">
          <option value="">Crop aspect</option><option value="full">Full frame</option>
          <option value="1">1 × 1</option><option value="1.5">3 × 2</option>
          <option value="0.6666666667">2 × 3</option><option value="1.3333333333">4 × 3</option>
          <option value="0.8">4 × 5</option><option value="1.7777777778">16 × 9</option>
        </select>
        <button data-tool="reset">Reset crop</button>
      </div>`);
    this.tools = group.querySelector('.transforms');
    this.tools.onclick = event => {
      const tool = event.target.dataset.tool;
      if (!tool) return;
      transformCrop(this.recipe.crop, tool);
      this.save();
    };
    const aspect = group.querySelector('select');
    aspect.onchange = () => {
      if (!aspect.value) return;
      const crop = this.recipe.crop;
      Object.assign(crop, aspect.value === 'full' ? edges : centeredCrop(this.meta, crop.turns, +aspect.value));
      aspect.value = '';
      this.save();
    };
  }

  slider(group, section, key, name, min = -100, max = 100, step = 1) {
    const row = document.createElement('div');
    row.className = 'slider';
    row.title = 'Double-click to reset ' + name.toLowerCase();
    row.innerHTML = `<label for="s-${key}">${name}</label>
      <input id="s-${key}" type="range" min="${min}" max="${max}" step="${step}">
      <output for="s-${key}"></output>`;
    const input = row.querySelector('input'), output = row.querySelector('output');
    const neutral = defaults[section][key];
    const redraw = () => {
      const v = this.recipe[section][key];
      input.value = v;
      const percent = n => (n - min) / (max - min) * 100 + '%';
      input.style.setProperty('--start', percent(Math.min(v, neutral)));
      input.style.setProperty('--end', percent(Math.max(v, neutral)));
      output.value = key in edges ? (v * 100).toFixed(1) + '%'
        : key === 'angle_deg' ? v.toFixed(1) + '°' : v.toFixed(step === 1 ? 0 : 2);
      row.classList.toggle('changed', v !== neutral);
    };
    input.onpointerdown = event => {
      if (event.button === 0) this.dragPhotoId = this.meta.id;
    };
    input.oninput = () => {
      this.dragPhotoId ??= this.meta.id; // Keyboard adjustments have no pointerdown.
      this.changed = true;
      const c = this.recipe.crop;
      let value = input.valueAsNumber;
      if (key === 'left') value = Math.max(0, Math.min(value, c.right - .001));
      if (key === 'top') value = Math.max(0, Math.min(value, c.bottom - .001));
      if (key === 'right') value = Math.min(1, Math.max(value, c.left + .001));
      if (key === 'bottom') value = Math.min(1, Math.max(value, c.top + .001));
      this.recipe[section][key] = value;
      redraw();
      this.preview(this.dragPhotoId, this.recipe);
    };
    input.onchange = input.onpointerup = input.onpointercancel = input.onblur = () => this.finishDrag();
    row.ondblclick = event => {
      event.preventDefault();
      this.recipe[section][key] = neutral;
      this.save();
    };
    this.controls.push(redraw);
    group.append(row);
  }

  bind({ meta, state }) {
    if (this.dragging) return;
    this.meta = meta;
    // Clone the entire saved recipe, including curves, HSL, grade and detail defaults.
    this.recipe = structuredClone(state.recipe);
    this.redraw();
  }

  redraw() {
    for (const draw of this.controls) draw();
    for (const key of ['flip_h', 'flip_v']) {
      this.tools.querySelector(`[data-tool="${key}"]`).setAttribute('aria-pressed', this.recipe.crop[key]);
    }
  }

  finishDrag() {
    if (!this.dragging) return;
    if (this.changed) this.save(false);
    else {
      this.dragPhotoId = null;
      this.finished();
    }
  }

  save(preview = true) {
    const id = this.dragPhotoId || this.meta.id;
    this.dragPhotoId = null;
    this.changed = false;
    this.redraw();
    const recipe = structuredClone(this.recipe);
    if (preview) this.preview(id, recipe);
    this.commit(id, 'SetRecipe', recipe);
    this.finished();
  }
}
