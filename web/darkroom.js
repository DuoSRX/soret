export const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(v, hi));
export const edges = { left: 0, top: 0, right: 1, bottom: 1 };

export function aspect(meta, turns, ratio) {
  const source = turns % 2 ? meta.height / meta.width : meta.width / meta.height;
  return ratio === 'original' ? 1 : Number(ratio) / source;
}

export function centered(ratio) {
  const w = Math.min(1, ratio), h = Math.min(1, 1 / ratio);
  return { left: (1 - w) / 2, top: (1 - h) / 2, right: (1 + w) / 2, bottom: (1 + h) / 2 };
}

// Coordinates and the aspect ratio are normalized against the turned frame.
// Corners anchor the opposite corner. Edge pulls keep the other axis centered.
export function dragCrop(box, handle, dx, dy, ratio = 0) {
  let { left, right, top, bottom } = box;
  if (handle === 'move') {
    dx = clamp(dx, -left, 1 - right);
    dy = clamp(dy, -top, 1 - bottom);
    return { left: left + dx, right: right + dx, top: top + dy, bottom: bottom + dy };
  }
  const horizontal = handle.includes('w') ? -1 : +handle.includes('e');
  const vertical = handle.includes('n') ? -1 : +handle.includes('s');
  const min = .01;
  let w = right - left + horizontal * dx, h = bottom - top + vertical * dy;
  const mx = (left + right) / 2, my = (top + bottom) / 2;
  const maxW = horizontal < 0 ? right : horizontal ? 1 - left : 2 * Math.min(mx, 1 - mx);
  const maxH = vertical < 0 ? bottom : vertical ? 1 - top : 2 * Math.min(my, 1 - my);
  if (ratio) {
    if (!horizontal || vertical && Math.abs(dy * ratio) > Math.abs(dx)) w = h * ratio;
    const limit = Math.min(maxW, maxH * ratio);
    w = clamp(w, Math.min(limit, Math.max(min, min * ratio)), limit);
    h = w / ratio;
  } else {
    w = Math.min(maxW, Math.max(w, min));
    h = Math.min(maxH, Math.max(h, min));
  }
  left = horizontal < 0 ? right - w : horizontal ? left : mx - w / 2;
  top = vertical < 0 ? bottom - h : vertical ? top : my - h / 2;
  return { left: clamp(left), right: clamp(left + w), top: clamp(top), bottom: clamp(top + h) };
}

export const identity = () => [{ x: 0, y: 0 }, { x: 1, y: 1 }];

// Match heme.develop's Fritsch–Carlson limiter, including flat spans.
export function interpolator(points) {
  if (!points.length) return x => x;
  const slope = points.slice(1).map((p, i) => (p.y - points[i].y) / (p.x - points[i].x));
  const m = points.map((_, i) => i === 0 ? slope[0] : i === slope.length ? slope.at(-1)
    : slope[i - 1] * slope[i] > 0 ? (slope[i - 1] + slope[i]) / 2 : 0);
  slope.forEach((d, i) => {
    if (!d) m[i] = m[i + 1] = 0;
    else {
      const scale = Math.max(1, Math.hypot(m[i] / d, m[i + 1] / d) / 3);
      m[i] /= scale;
      m[i + 1] /= scale;
    }
  });
  return x => {
    let i = 0;
    while (i + 2 < points.length && x > points[i + 1].x) i++;
    const a = points[i], b = points[i + 1], dx = b.x - a.x;
    const t = clamp((x - a.x) / dx), s = 1 - t;
    return s*s*((1 + 2*t)*a.y + t*dx*m[i]) + t*t*((1 + 2*s)*b.y - s*dx*m[i+1]);
  };
}

export function pointAt(points, x, y) {
  if (!points.length) points.push(...identity());
  const hit = points.findIndex(p => Math.hypot(p.x - x, p.y - y) < .045 || Math.abs(p.x - x) < .001);
  if (hit >= 0) return hit;
  let i = points.findIndex(p => p.x > x);
  if (i < 0) i = points.length;
  points.splice(i, 0, { x, y });
  return i;
}

export function movePoint(points, i, x, y) {
  const lo = i ? points[i - 1].x + .001 : 0;
  const hi = i + 1 < points.length ? points[i + 1].x - .001 : 1;
  if (lo <= hi) points[i].x = clamp(x, lo, hi);
  points[i].y = clamp(y);
}

export function polar(x, y) {
  return { hue_deg: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360,
    saturation: clamp(Math.hypot(x, y)) * 100 };
}

export class History {
  entries = new Map();
  count = 0;

  clear() {
    this.entries.clear();
    this.count = 0;
  }

  remember(id, previous) {
    const entry = this.entries.get(id) || { undo: [], redo: [] };
    this.entries.delete(id);
    this.entries.set(id, entry);
    this.count -= entry.redo.length;
    entry.redo = [];
    entry.undo.push(structuredClone(previous));
    if (entry.undo.length > 60) entry.undo.shift();
    else this.count++;
    // Leave room for a paste across all 15 loaded pages (3,000 photos)
    // without retaining an unbounded number of recipes across the library.
    while (this.count > 4096) {
      const [oldest, old] = this.entries.entries().next().value;
      this.count -= old.undo.length + old.redo.length;
      this.entries.delete(oldest);
    }
  }

  step(id, current, redo) {
    const entry = this.entries.get(id);
    const recipe = entry?.[redo ? 'redo' : 'undo'].pop();
    if (recipe) entry[redo ? 'undo' : 'redo'].push(structuredClone(current));
    return recipe;
  }
}

export const looks = {
  'Natural Punch': r => { r.tone.contrast = 16; r.color.vibrance = 20; r.detail.clarity = 10; },
  'Warm Film': r => {
    r.wb.temp = 15; r.tone.highlights = -24; r.tone.blacks = 12; r.color.saturation = -10;
    Object.assign(r.color.grade.highlights, { hue_deg: 42, saturation: 14 });
  },
  'Cool Matte': r => {
    r.wb.temp = -12; r.tone.contrast = -10; r.color.saturation = -12;
    r.curves.master = [{ x: 0, y: .08 }, { x: .55, y: .55 }, { x: 1, y: .96 }];
  },
  'High-Contrast B&W': r => { r.color.bw = true; r.tone.contrast = 36; r.tone.blacks = -18; },
  'Portrait Soft': r => { r.detail.clarity = -18; r.tone.shadows = 20; r.wb.temp = 6; r.color.hsl.orange.luminance = 10; },
  'Landscape Clarity': r => { r.detail.clarity = 25; r.detail.dehaze = 12; r.color.vibrance = 28; r.tone.highlights = -30; },
};

// Heme rotates the sampling coordinates about the output centre. Crop mode
// displays the whole rotated frame, so translate centres in turned pixels.
export function cropSpace(box, meta, inverse = false) {
  if (!box.angle_deg) return { ...box };
  const ratio = aspect(meta, box.turns, 1);
  const x = (box.left + box.right - 1) / 2, y = (box.top + box.bottom - 1) / 2;
  const a = box.angle_deg * Math.PI / 180 * (inverse ? -1 : 1);
  const dx = (Math.cos(a) - 1) * x + Math.sin(a) * y * ratio;
  const dy = (Math.cos(a) - 1) * y - Math.sin(a) * x / ratio;
  return { ...box, left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy };
}

export function constrainCrop(box, meta) {
  if (!box.angle_deg) return { ...box };
  const ratio = aspect(meta, box.turns, 1), a = Math.abs(box.angle_deg) * Math.PI / 180;
  const w = (box.right - box.left) / 2, h = (box.bottom - box.top) / 2;
  // Bound both the wire rectangle and all four rotated sample corners.
  // Leave room for Heme's integer edge rounding and resampling on previews.
  const u = Math.max(w, Math.cos(a) * w + Math.sin(a) * h * ratio);
  const v = Math.max(h, Math.cos(a) * h + Math.sin(a) * w / ratio);
  const margin = Math.min(.02, 1.5 / Math.min(400, Math.max(meta.width, meta.height)));
  const mx = .5 - margin * Math.max(1, ratio), my = .5 - margin * Math.max(1, 1 / ratio);
  const k = Math.min(1, Math.max(.45, mx) / u, Math.max(.45, my) / v);
  const stored = cropSpace(box, meta);
  const fit = (room, center) => center === 0 ? 1 : Math.max(0, room) / Math.abs(center);
  const x = (box.left + box.right - 1) / 2, y = (box.top + box.bottom - 1) / 2;
  const t = Math.min(1, fit(.5 - k*w, x), fit(.5 - k*h, y),
    fit(Math.max(.45, mx) - k*u, (stored.left + stored.right - 1) / 2),
    fit(Math.max(.45, my) - k*v, (stored.top + stored.bottom - 1) / 2));
  if (k === 1 && t === 1) return { ...box };
  return { ...box, left: .5+t*x-k*w, right: .5+t*x+k*w, top: .5+t*y-k*h, bottom: .5+t*y+k*h };
}

const toSRGB = v => Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055));

// Oklab a/b are the wheel's horizontal/vertical axes. Compress chroma at
// constant hue and lightness until all three linear channels are in gamut.
export function wheelRGB(x, y, out, offset = 0) {
  let lo = 0, hi = .14;
  for (let i = 0; i < 10; i++) {
    const c = i ? (lo + hi) / 2 : hi, a = x * c, b = y * c;
    const l = (.72 + .39633778 * a + .21580376 * b) ** 3;
    const m = (.72 - .10556135 * a - .06385417 * b) ** 3;
    const s = (.72 - .08948418 * a - 1.29148555 * b) ** 3;
    const r = 4.07674166 * l - 3.30771159 * m + .23096993 * s;
    const g = -1.268438 * l + 2.6097574 * m - .3413194 * s;
    const bl = -.00419609 * l - .70341861 * m + 1.7076147 * s;
    if (i === 9 || (r >= 0 && r <= 1 && g >= 0 && g <= 1 && bl >= 0 && bl <= 1)) {
      if (!i || i === 9) {
        const sr = toSRGB(r), sg = toSRGB(g), sb = toSRGB(bl);
        if (out) {
          out[offset] = sr;
          out[offset + 1] = sg;
          out[offset + 2] = sb;
          out[offset + 3] = 255;
          return out;
        }
        return [sr, sg, sb];
      }
      lo = c;
    } else hi = c;
  }
}

export const modules = {
  wb: 'White Balance', tone: 'Tone', curves: 'Curves', color: 'Color', bw: 'B&W Mix',
  hsl: 'HSL', grade: 'Color Grading', defringe: 'Defringe', denoise: 'Denoise',
  detail: 'Detail & Texture', grain: 'Grain', optics: 'Optics', crop: 'Crop & Transform',
  spots: 'Spots', masks: 'Masks', film: 'Film',
};

// Mirror catalog.Recipe.apply_masked. Color and Detail each contain several
// independent modules. Always start from the individual destination recipe.
export function applySettings(destination, source, mask) {
  const out = structuredClone(destination);
  for (const key of ['wb', 'tone', 'curves', 'denoise', 'optics', 'crop', 'spots', 'masks']) {
    if (mask[key]) out[key] = structuredClone(source[key]);
  }
  const color = {
    color: ['vibrance', 'saturation', 'lut_strength'], bw: ['bw', 'bw_mix'],
    hsl: ['hsl'], grade: ['grade'], defringe: ['defringe_purple', 'defringe_green'],
  };
  for (const [module, keys] of Object.entries(color)) {
    if (mask[module]) for (const key of keys) out.color[key] = structuredClone(source.color[key]);
  }
  if (mask.film) {
    if (source.film) out.film = structuredClone(source.film);
    else delete out.film;
  }
  if (mask.color) {
    for (const key of ['lut_key', 'lut_name']) {
      if (source.color[key]) out.color[key] = source.color[key];
      else delete out.color[key];
    }
  }
  for (const [key, value] of Object.entries(source.detail)) {
    if (key.startsWith('grain_') ? mask.grain : mask.detail) out.detail[key] = value;
  }
  return out;
}

// The buffer belongs to the transparent warning layer, never the live frame.
export function clippingPixels(data) {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r === 255 || g === 255 || b === 255) {
      data[i] = 255;
      data[i + 1] = data[i + 2] = 0;
    } else if (!r || !g || !b) {
      data[i] = data[i + 1] = 0;
      data[i + 2] = 255;
    } else data[i + 3] = 0;
  }
  return data;
}
