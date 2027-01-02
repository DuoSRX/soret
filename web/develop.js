import { aspect, centered, clamp, constrainCrop, cropSpace, edges, identity, interpolator, looks, movePoint, pointAt, polar, wheelRGB } from './darkroom.js';
const whiteBalances = {
  'As Shot': [0, 0], Daylight: [5, 0], Cloudy: [18, 4], Shade: [32, 6],
  Tungsten: [-45, -4], Fluorescent: [-18, 22], Flash: [10, 2],
};

// [wire key, label, minimum, maximum, step]. Unspecified ranges are signed.
const groups = [
  ['wb', 'White balance', [['temp', 'Temp'], ['tint', 'Tint']]],
  ['tone', 'Tone', [
    ['exposure_ev', 'Exposure', -5, 5, .05], ['contrast', 'Contrast'],
    ['highlights', 'Highlights'], ['shadows', 'Shadows'], ['whites', 'Whites'], ['blacks', 'Blacks'],
  ]],
  ['color', 'Color', [['vibrance', 'Vibrance'], ['saturation', 'Saturation']]],
  ['detail', 'Detail', [
    ['texture', 'Texture'], ['clarity', 'Clarity'], ['dehaze', 'Dehaze'], ['sharpen_amount', 'Sharpen', 0, 150],
    ['sharpen_radius', 'Radius', .5, 3, .1], ['sharpen_masking', 'Masking', 0], ['vignette', 'Vignette'],
  ]],
  ['detail', 'Grain', [
    ['grain_amount', 'Amount', 0], ['grain_size', 'Size', 0], ['grain_roughness', 'Roughness', 0],
  ]],
  ['color', 'Defringe & optics', [['defringe_purple', 'Purple', 0], ['defringe_green', 'Green', 0]]],
  ['denoise', 'Denoise', [['luma', 'Luma', 0], ['luma_detail', 'Detail', 0], ['chroma', 'Chroma', 0]]],
  ['crop', 'Transform & crop', [
    ['vertical', 'Vertical'], ['horizontal', 'Horizontal'],
    ['angle_deg', 'Straighten', -45, 45, .1], ['left', 'Left', 0, 1, .001],
    ['top', 'Top', 0, 1, .001], ['right', 'Right', 0, 1, .001], ['bottom', 'Bottom', 0, 1, .001],
  ]],
];
const framingDefaults = { ...edges, turns: 0, angle_deg: 0, flip_h: false, flip_v: false, vertical: 0, horizontal: 0 };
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
      bw: false, bw_mix: Object.fromEntries(bands.map(b => [b, 0])),
      defringe_purple: 0, defringe_green: 0,
      hsl: Object.fromEntries(bands.map(b => [b, { hue: 0, saturation: 0, luminance: 0 }])),
      grade: { shadows: wheel(), midtones: wheel(), highlights: wheel(), balance: 0, blending: 50 },
    },
    denoise: { ai_strength: 0, ai_model: '', luma: 0, chroma: 0, luma_detail: 50 },
    detail: { clarity: 0, dehaze: 0, sharpen_amount: 0, sharpen_radius: 1, sharpen_masking: 0, vignette: 0,
      texture: 0, grain_amount: 0, grain_size: 25, grain_roughness: 50 },
    optics: { lens_correction: true, remove_ca: true },
    crop: { ...framingDefaults, distortion: 0 },
    spots: [], masks: [],
  };
}

export function transformCrop(c, tool) {
  const { left, top, right, bottom, horizontal, vertical } = c;
  if (tool === 'flip_h' || tool === 'flip_v') c.angle_deg = -c.angle_deg || 0;
  if (tool === 'cw' || tool === 'ccw') {
    // The server turns first, then mirrors. One reflection reverses rotation.
    const mirrored = Boolean(c.flip_h) !== Boolean(c.flip_v);
    c.turns = (c.turns + ((tool === 'cw') !== mirrored ? 1 : 3)) % 4;
    // Keystone axes follow the displayed frame, even after a reflection.
    Object.assign(c, tool === 'cw'
      ? { left: 1 - bottom, top: left, right: 1 - top, bottom: right, horizontal: -vertical || 0, vertical: horizontal }
      : { left: top, top: 1 - right, right: bottom, bottom: 1 - left, horizontal: vertical, vertical: -horizontal || 0 });
  } else if (tool === 'flip_h') {
    Object.assign(c, { flip_h: !c.flip_h, left: 1 - right, right: 1 - left, horizontal: -horizontal || 0 });
  } else if (tool === 'flip_v') {
    Object.assign(c, { flip_v: !c.flip_v, top: 1 - bottom, bottom: 1 - top, vertical: -vertical || 0 });
  } else if (tool === 'reset') Object.assign(c, framingDefaults);
}

// Film is sparse on the wire. Validate a saved module without adding it to
// recipes that predate Film or changing the canonical default recipe.
function validFilm(f) {
  if (!f || typeof f.enabled !== 'boolean' ||
      !['Portrait400', 'Daylight200', 'Cinema500T', 'Halation800T', 'VividSlide50', 'NeutralSlide100', 'ClassicMono400', 'FineMono100'].includes(f.stock) ||
      !['LabScanWarm', 'LabScanNeutral', 'PrintWarm', 'PrintCool', 'Theater23', 'SilverGelatin', 'DirectSlide'].includes(f.process) ||
      !['Cine16', 'Mm35', 'Medium120', 'Large4x5'].includes(f.format)) return false;
  const ranges = {
    push_ev: [-2, 3], print_exposure: [-2, 2], printer_c: [-1, 1], printer_m: [-1, 1], printer_y: [-1, 1],
    halation_radius: [.5, 4], halation_threshold: [0, 4], paper_grade: [0, 5], tone_warmth: [-100, 100],
  };
  for (const key of ['halation', 'bloom', 'grain', 'grain_size', 'grain_color', 'preflash', 'dir_strength', 'glare', 'acutance']) {
    ranges[key] = [0, 100];
  }
  return Object.keys(f).length === Object.keys(ranges).length + 4 &&
    Object.entries(ranges).every(([key, [lo, hi]]) => Number.isFinite(f[key]) && f[key] >= lo && f[key] <= hi);
}

// Custom presets live outside the catalog. Reject damaged or incompatible
// entries before they can replace a validated recipe or reach the renderer.
function validPreset(r) {
  function matches(value, shape) {
    if (typeof shape === 'string') return typeof value === 'string' && value.length <= 128;
    if (typeof shape === 'number') return Number.isFinite(value);
    if (typeof shape === 'boolean') return typeof value === 'boolean';
    if (Array.isArray(shape)) return Array.isArray(value) && value.length !== 1 && value.every((p, i) =>
      matches(p, { x: 0, y: 0 }) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 &&
      (!i || Math.fround(p.x) > Math.fround(value[i-1].x)));
    return value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).length === Object.keys(shape).length &&
      Object.keys(shape).every(key => matches(value[key], shape[key]));
  }
  if (!r?.denoise || typeof r.denoise !== 'object' || Array.isArray(r.denoise)) return false;
  r.denoise = { ai_strength: 0, ai_model: '', ...r.denoise };
  if (r.denoise.ai_strength < 0 || r.denoise.ai_strength > 100) return false;
  const { film, ...base } = r;
  if (film !== undefined && !validFilm(film)) return false;
  if (r.version !== 1 || !matches({ spots: [], masks: [], ...base }, defaults)) return false;
  for (const [section, , specs] of groups) {
    for (const [key, , min = -100, max = 100] of specs) {
      if (r[section][key] < min || r[section][key] > max) return false;
    }
  }
  const grade = r.color.grade;
  return Math.abs(r.crop.distortion) <= 100 && Object.values(r.color.bw_mix).every(v => Math.abs(v) <= 100) &&
    Object.values(r.color.hsl).every(b => Object.values(b).every(v => Math.abs(v) <= 100)) &&
    [grade.shadows, grade.midtones, grade.highlights].every(w => w.hue_deg >= 0 && w.hue_deg <= 360 &&
      w.saturation >= 0 && w.saturation <= 100 && Math.abs(w.luminance) <= 100) &&
    grade.blending >= 0 && grade.blending <= 100 && Math.abs(grade.balance) <= 100;
}

export class Develop {
  controls = [];
  get dragging() { return Boolean(this.dragPhotoId); }

  constructor(root, { preview, commit, notify, finished, crop, undo, auto, pick, clip, settings, exportCurrent }) {
    this.root = root;
    this.preview = preview;
    this.commit = commit;
    this.finished = finished;
    this.crop = crop;
    root.innerHTML = `
      <div class="develop-header">
        <div class="engine-bar"><span id="engine">Loading…</span>
          <button id="full-export"><svg><use href="#i-download"/></svg><span>Export…</span></button>
          <button id="clipping" aria-pressed="false" title="Show clipped shadows in blue and highlights in red (J)">Clipping</button></div>
        <div class="scope">
          <canvas id="histogram" width="768" height="216" role="img" aria-label="RGB and luma histogram"></canvas>
          <i id="clip-shadows" title="Shadow clipping"></i><i id="clip-highlights" title="Highlight clipping"></i>
        </div>
        <div class="recipe-bar"><button id="undo-edit" title="Undo">↶</button><button id="redo-edit" title="Redo">↷</button><button id="copy">Copy recipe</button><button id="paste" disabled>Paste</button><button id="reset">Reset all</button></div>
      </div>`;
    root.querySelector('#clipping').onclick = clip;
    root.querySelector('#full-export').onclick = () => exportCurrent(this.meta, structuredClone(this.recipe));
    root.insertAdjacentHTML('beforeend', `<div class="panel-actions selective">
      <button id="copy-settings">Copy Settings…</button><button id="paste-settings">Paste Settings…</button></div>`);
    root.querySelector('#copy-settings').onclick = () => settings('copy');
    root.querySelector('#paste-settings').onclick = () => settings('paste');
    this.presets(notify);
    root.querySelector('#undo-edit').onclick = () => undo(false);
    root.querySelector('#redo-edit').onclick = () => undo(true);
    root.querySelector('#copy').onclick = () => settings('quick-copy');
    root.querySelector('#paste').onclick = () => settings('quick-paste');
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
      if (section === 'wb') this.whiteBalance(group, pick);
      if (title === 'Defringe & optics') this.optics(group);
      if (section === 'tone' || section === 'wb') {
        const button = document.createElement('button');
        button.className = 'auto';
        button.id = 'auto-' + section;
        button.textContent = section === 'tone' ? 'Auto' : 'Auto WB';
        button.title = section === 'tone' ? 'Auto Tone (Shift+A)' : 'Auto White Balance';
        button.onclick = event => { event.preventDefault(); auto(section); };
        group.querySelector('summary').append(button);
      }
      for (const spec of sliders) this.slider(group, section, ...spec);
      root.append(group);
      if (section === 'tone') this.curves();
      if (title === 'Color') { this.blackWhite(group); this.mixer(); this.grading(); }
    }
  }

  panel(title, id, html, open = true) {
    const group = document.createElement('details');
    group.id = id;
    group.open = open;
    group.innerHTML = '<summary>' + title + '</summary>' + html;
    this.root.append(group);
    return group;
  }

  presets(notify) {
    const group = this.panel('Presets', 'presets', `
      <div class="preset-row"><select id="preset" aria-label="Preset"></select>
      <button id="use-preset">Apply</button><button id="delete-preset">Delete</button></div>
      <form class="preset-row"><input id="preset-name" placeholder="New preset name" required maxlength="64" aria-label="Preset name">
      <button id="save-preset">Save</button></form>`, false);
    const select = group.querySelector('select'), remove = group.querySelector('#delete-preset');
    const storage = 'soret.presets.v1';
    const builtins = Object.keys(looks);
    let custom = [];
    function read() {
      try {
        return JSON.parse(localStorage.getItem(storage) || '[]').filter(p =>
          typeof p?.name === 'string' && validPreset(p.recipe));
      } catch { notify('Custom presets unavailable'); return custom; }
    }
    custom = read();
    window.addEventListener('storage', e => {
      if (e.key !== storage && e.key !== null) return;
      const name = select.value;
      custom = read();
      fill(Math.max(0, [...builtins, ...custom.map(p => p.name)].indexOf(name)));
    });
    function fill(index) {
      select.replaceChildren(...[...builtins, ...custom.map(p => p.name)].map(name => new Option(name)));
      select.selectedIndex = index;
      remove.disabled = index < builtins.length;
    }
    function write(items, index) {
      try {
        localStorage.setItem(storage, JSON.stringify(items));
        custom = items;
        fill(index);
      } catch { notify('Could not save presets on this device'); }
    }
    fill(0);
    select.onchange = () => { remove.disabled = select.selectedIndex < builtins.length; };
    group.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const input = group.querySelector('input'), name = input.value.trim();
      if (!name) return;
      const items = read().filter(p => p.name !== name);
      const recipe = structuredClone({ ...this.recipe, spots: [], masks: [] });
      // These browser presets can span catalogs. LUT blobs belong to one catalog.
      delete recipe.color.lut_key;
      delete recipe.color.lut_name;
      items.push({ name, recipe });
      write(items, builtins.length + items.length - 1);
      input.value = '';
    };
    remove.onclick = () => write(read().filter(p => p.name !== select.value), 0);
    group.querySelector('#use-preset').onclick = () => {
      const i = select.selectedIndex;
      const recipe = i < builtins.length ? defaultRecipe() : structuredClone(custom[i - builtins.length].recipe);
      if (i < builtins.length) looks[builtins[i]](recipe);
      // A look changes development, leaving framing and external LUT settings alone.
      recipe.crop = this.recipe.crop;
      recipe.spots = this.recipe.spots ?? [];
      recipe.masks = this.recipe.masks ?? [];
      for (const key of ['lut_strength', 'lut_key', 'lut_name']) {
        if (key in this.recipe.color) recipe.color[key] = this.recipe.color[key];
      }
      this.recipe = recipe;
      this.save();
    };
  }

  tabs(group, names, change) {
    const tabs = group.querySelector('.segments');
    names.forEach(name => {
      const button = document.createElement('button');
      button.textContent = name;
      button.dataset.name = name;
      button.setAttribute('aria-pressed', name === names[0]);
      button.onclick = () => {
        this.finishDrag();
        for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab === button);
        change(name);
        this.redraw();
      };
      tabs.append(button);
    });
  }

  gesture(el, change) {
    const update = (e, start) => {
      const rect = el.getBoundingClientRect();
      const changed = change(clamp((e.clientX - rect.left) / rect.width), clamp((e.clientY - rect.top) / rect.height), start);
      this.redraw();
      if (changed === false) return;
      this.changed = true;
      this.preview(this.dragPhotoId, this.recipe);
    };
    let pointer, origin;
    el.onpointerdown = e => {
      if (e.button || this.dragging) return;
      e.preventDefault();
      pointer = e.pointerId;
      origin = e;
      if (e.isTrusted) el.setPointerCapture(pointer);
      this.dragPhotoId = this.meta.id;
      update(e, true);
    };
    el.onpointermove = e => {
      if (pointer !== e.pointerId || !this.dragging) return;
      if (origin && Math.hypot(e.clientX-origin.clientX, e.clientY-origin.clientY) < 3) return;
      origin = null;
      update(e, false);
    };
    el.onpointerup = el.onpointercancel = el.onlostpointercapture = e => {
      if (pointer !== e.pointerId) return;
      pointer = null;
      this.finishDrag();
    };
  }

  curves() {
    const group = this.panel('Tone curves', 'curves', `
      <div class="segments"></div>
      <canvas id="curve" width="560" height="400" aria-label="Click to add or drag a point. Double-click or right-click to remove."></canvas>
      <div class="panel-actions"><button id="delete-point">Delete point</button><button id="reset-curve">Reset channel</button></div>`);
    const canvas = group.querySelector('canvas'), ctx = canvas.getContext('2d');
    const colors = { master: '#eee', red: '#ff7f75', green: '#67db9c', blue: '#76acff' };
    let channel = 'master', selected = -1;
    const points = () => this.recipe.curves[channel];
    this.clearPoint = () => { selected = -1; };
    this.tabs(group, Object.keys(colors), name => { channel = name; this.clearPoint(); });
    this.controls.push(() => {
      const list = points(), f = interpolator(list);
      ctx.clearRect(0, 0, 560, 400);
      ctx.strokeStyle = '#41444b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 1; i < 4; i++) {
        ctx.moveTo(140*i, 0); ctx.lineTo(140*i, 400);
        ctx.moveTo(0, 100*i); ctx.lineTo(560, 100*i);
      }
      ctx.moveTo(0, 400); ctx.lineTo(560, 0); ctx.stroke();
      ctx.strokeStyle = colors[channel];
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (let i = 0; i <= 560; i++) ctx.lineTo(i, (1 - f(i / 560)) * 400);
      ctx.stroke();
      (list.length ? list : identity()).forEach(({ x, y }, i) => {
        ctx.beginPath();
        ctx.arc(x * 560, (1 - y) * 400, 9, 0, Math.PI * 2);
        ctx.fillStyle = selected === i ? '#ff685e' : '#17191d';
        ctx.fill(); ctx.stroke();
      });
      group.querySelector('#delete-point').disabled = !list[selected];
    });
    this.gesture(canvas, (x, y, start) => {
      if (start) {
        const knots = points().length ? points() : identity();
        const n = knots.length;
        selected = pointAt(knots, x, 1 - y);
        if (knots.length === n) return false;
        this.recipe.curves[channel] = knots;
      } else if (!points().length) this.recipe.curves[channel] = identity();
      movePoint(points(), selected, x, 1 - y);
    });
    const remove = () => {
      if (!points()[selected]) return;
      points().splice(selected, 1);
      if (points().length < 2) points().length = 0;
      selected = -1;
      this.save();
    };
    canvas.ondblclick = canvas.oncontextmenu = e => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      selected = points().findIndex(p => Math.hypot(p.x * rect.width - e.offsetX, (1-p.y) * rect.height - e.offsetY) < 12);
      remove();
    };
    group.querySelector('#delete-point').onclick = remove;
    group.querySelector('#reset-curve').onclick = () => { points().length = 0; selected = -1; this.save(); };
  }

  whiteBalance(group, pick) {
    group.insertAdjacentHTML('beforeend', `<div class="preset-row">
      <select id="wb-preset" aria-label="White balance preset"><option disabled>Custom</option></select>
      <button id="eyedropper" aria-pressed="false" title="Sample a neutral area (W)">Eyedropper</button></div>`);
    const select = group.querySelector('select');
    for (const name of Object.keys(whiteBalances)) select.add(new Option(name));
    select.onchange = () => {
      const [temp, tint] = whiteBalances[select.value];
      this.recipe.wb = { temp, tint };
      this.save();
      select.blur();
    };
    group.querySelector('#eyedropper').onclick = pick;
    this.syncWB = () => {
      const { temp, tint } = this.recipe.wb;
      select.value = Object.keys(whiteBalances).find(k => whiteBalances[k][0] === temp && whiteBalances[k][1] === tint) || 'Custom';
    };
    this.controls.push(this.syncWB);
  }

  blackWhite(group) {
    const toggle = document.createElement('button');
    toggle.id = 'bw';
    toggle.className = 'auto';
    toggle.textContent = 'B&W';
    toggle.title = 'Black & white (V)';
    toggle.onclick = e => { e.preventDefault(); this.toggleBW(); };
    group.querySelector('summary').append(toggle);
    const mix = this.panel('B&W channel mixer', 'bw-mixer', '');
    for (const key of Object.keys(defaults.color.bw_mix)) {
      this.slider(mix, r => r.color.bw_mix, key, key, -100, 100, 1, 'bw-');
    }
    mix.insertAdjacentHTML('beforeend', '<button id="reset-bw">Reset B&W Mix</button>');
    mix.querySelector('button').onclick = () => {
      this.recipe.color.bw_mix = defaultRecipe().color.bw_mix;
      this.save();
    };
    this.controls.push(() => {
      toggle.setAttribute('aria-pressed', this.recipe.color.bw);
      mix.hidden = !this.recipe.color.bw;
      this.root.classList.toggle('monochrome', this.recipe.color.bw);
    });
  }

  toggleBW() {
    this.recipe.color.bw = !this.recipe.color.bw;
    this.save();
  }

  optics(group) {
    for (const [key, name] of [['lens_correction', 'Lens correction'], ['remove_ca', 'Remove chromatic aberration']]) {
      const label = document.createElement('label');
      label.className = 'check';
      label.innerHTML = `<input type="checkbox" id="s-${key}">${name}`;
      const input = label.firstElementChild;
      input.onchange = () => {
        this.recipe.optics[key] = input.checked;
        this.save();
        input.blur();
      };
      this.controls.push(() => { input.checked = this.recipe.optics[key]; });
      group.append(label);
    }
    this.slider(group, r => r.crop, 'distortion', 'Distortion');
  }

  mixer() {
    const group = this.panel('HSL mixer', 'mixer', `
      <div class="segments"></div><div class="sliders"></div><button>Reset mixer</button>`);
    let band = 'red';
    const names = Object.keys(defaults.color.hsl);
    this.tabs(group, names, name => { band = name; });
    group.querySelectorAll('.segments button').forEach((el, i) => {
      el.style.setProperty('--band', ['#fc665e','#ff9e52','#f5d663','#79c971','#66d6cd','#68a6ff','#ad88f6','#ed7ac9'][i]);
    });
    for (const key of ['hue', 'saturation', 'luminance']) {
      this.slider(group.querySelector('.sliders'), r => r.color.hsl[band], key, key, -100, 100, 1, 'hsl-');
    }
    group.querySelector(':scope > button').onclick = () => {
      this.recipe.color.hsl = defaultRecipe().color.hsl;
      this.save();
    };
  }

  grading() {
    const group = this.panel('Color grading', 'grading', `
      <div class="segments"></div><div id="wheel" aria-label="Hue and saturation"><i></i></div>
      <output id="wheel-values"></output><div class="sliders"></div><button>Reset grading</button>`);
    let zone = 'shadows', wheelDrawn = false;
    this.tabs(group, ['shadows', 'midtones', 'highlights'], name => { zone = name; });
    const wheel = group.querySelector('#wheel');
    const disk = document.createElement('canvas');
    disk.width = disk.height = 300;
    wheel.append(disk);
    this.drawWheel = () => {
      if (wheelDrawn || !group.open) return;
      wheelDrawn = true;
      const ctx = disk.getContext('2d'), image = ctx.createImageData(300, 300), { data } = image;
      for (let y = 0; y < 300; y++) {
        const v = (y - 149.5) / 150, v2 = v * v;
        for (let x = 0; x < 300; x++) {
          const u = (x - 149.5) / 150;
          if (u * u + v2 <= 1) wheelRGB(u, v, data, 4 * (300 * y + x));
        }
      }
      ctx.putImageData(image, 0, 0);
    };
    group.addEventListener('toggle', () => { if (group.open && !this.root.hidden) this.drawWheel(); });
    const grade = r => r.color.grade;
    const current = r => grade(r)[zone];
    this.gesture(wheel, (x, y) => Object.assign(current(this.recipe), polar(2*x - 1, 2*y - 1)));
    this.controls.push(() => {
      const { hue_deg, saturation } = current(this.recipe);
      const angle = hue_deg * Math.PI / 180, dot = wheel.firstElementChild;
      dot.style.left = (50 + Math.cos(angle) * saturation / 2) + '%';
      dot.style.top = (50 + Math.sin(angle) * saturation / 2) + '%';
      group.querySelector('output').value = Math.round(hue_deg) + '°  ·  ' + Math.round(saturation) + '%';
    });
    const sliders = group.querySelector('.sliders');
    this.slider(sliders, current, 'luminance', 'Luminance', -100, 100, 1, 'grade-');
    this.slider(sliders, grade, 'blending', 'Blending', 0);
    this.slider(sliders, grade, 'balance', 'Balance');
    group.querySelector(':scope > button').onclick = () => {
      this.recipe.color.grade = defaultRecipe().color.grade;
      this.save();
    };
  }

  transforms(group) {
    group.insertAdjacentHTML('beforeend', `
      <button id="develop-crop">Crop &amp; straighten (C)</button><div class="transforms">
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
    group.querySelector('#develop-crop').onclick = this.crop;
    this.tools = group.querySelector('.transforms');
    this.tools.onclick = event => {
      const tool = event.target.dataset.tool;
      if (!tool) return;
      transformCrop(this.recipe.crop, tool);
      this.save();
    };
    const preset = group.querySelector('select');
    preset.onchange = () => {
      if (!preset.value) return;
      const crop = this.recipe.crop;
      Object.assign(crop, preset.value === 'full' ? edges : centered(aspect(this.meta, crop.turns, preset.value)));
      this.recipe.crop = cropSpace(constrainCrop(crop, this.meta), this.meta);
      preset.value = '';
      this.save();
    };
  }

  slider(group, section, key, name, min = -100, max = 100, step = 1, prefix = '') {
    const sectionOf = typeof section === 'function' ? section : r => r[section];
    const row = document.createElement('div');
    row.className = 'slider';
    row.title = 'Double-click to reset ' + name.toLowerCase();
    row.innerHTML = `<label for="s-${prefix}${key}">${name}</label>
      <input id="s-${prefix}${key}" type="range" min="${min}" max="${max}" step="${step}">
      <output for="s-${prefix}${key}"></output>`;
    const input = row.querySelector('input'), output = row.querySelector('output');
    const neutral = sectionOf(defaults)[key];
    const redraw = () => {
      const v = sectionOf(this.recipe)[key];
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
      if (section === 'crop' && (key in edges || key === 'angle_deg')) {
        const box = key === 'angle_deg' ? (this.angleStart ??= cropSpace(c, this.meta, true)) : c;
        const changed = { ...box, [key]: value };
        const overlay = key === 'angle_deg' ? changed : cropSpace(changed, this.meta, true);
        this.recipe.crop = cropSpace(constrainCrop(overlay, this.meta), this.meta);
        this.redraw();
      } else {
        sectionOf(this.recipe)[key] = value;
        if (section === 'wb') this.syncWB();
        redraw();
      }
      this.preview(this.dragPhotoId, this.recipe);
    };
    input.onchange = input.onpointerup = input.onpointercancel = input.onblur = () => this.finishDrag();
    row.ondblclick = event => {
      event.preventDefault();
      if (section === 'crop' && (key in edges || key === 'angle_deg')) {
        input.value = neutral;
        input.oninput();
      } else sectionOf(this.recipe)[key] = neutral;
      this.save();
    };
    this.controls.push(redraw);
    group.append(row);
  }

  show() {
    this.drawWheel?.();
  }

  bind({ meta, state }) {
    if (this.dragging) return;
    if (this.meta?.id !== meta.id) this.clearPoint();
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
    this.angleStart = null;
    this.dragPhotoId = null;
    this.changed = false;
    this.redraw();
    const recipe = structuredClone(this.recipe);
    if (preview) this.preview(id, recipe);
    this.commit(id, 'SetRecipe', recipe);
    this.finished();
  }
}
