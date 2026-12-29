import { clamp } from './darkroom.js';

export const limits = { spots: 128, masks: 16, components: 64, stroke: 512, points: 4096 };
export const spotDefaults = { mode: 'Heal', radius: .035, feather: 50, opacity: 100 };
export const brushDefaults = { radius: .05, feather: 50, flow: 100 };
export const shapeNames = {
  Linear: 'Linear Gradient', Radial: 'Radial Gradient', Brush: 'Brush',
  LumaRange: 'Luminance Range', ColorRange: 'Color Range',
};

export const adjustments = {
  Tone: [
    ['exposure_ev', 'Exposure EV', -4, 4, .05], ['contrast', 'Contrast'], ['highlights', 'Highlights'],
    ['shadows', 'Shadows'], ['whites', 'Whites'], ['blacks', 'Blacks'],
  ],
  Color: [['temp', 'Temp'], ['tint', 'Tint'], ['saturation', 'Saturation'], ['hue_shift', 'Hue shift', -180, 180]],
  Detail: [
    ['clarity', 'Clarity'], ['texture', 'Texture'], ['dehaze', 'Dehaze'],
    ['sharpen', 'Sharpen', 0], ['denoise_luma', 'Denoise luma', 0],
  ],
};

export const defaultAdjustments = () => Object.fromEntries(Object.values(adjustments).flat().map(([key]) => [key, 0]));

export function maskName(value) {
  // encodeInto stops before a partial UTF-8 sequence. read counts UTF-16 code units.
  const { read } = new TextEncoder().encodeInto(value, new Uint8Array(80));
  return value.slice(0, read).toWellFormed();
}

export function newMask(name) {
  return { name: maskName(name), enabled: true, invert: false, opacity: 100,
    components: [], adjustments: defaultAdjustments() };
}

export function component(kind, op, data) {
  if (kind === 'LumaRange') data = { low: 0, high: 1, feather: 15 };
  if (kind === 'ColorRange') data = { hue_deg: 0, chroma: .1, range: 35, feather: 25 };
  if (kind === 'Radial') data = { angle_deg: 0, feather: 50, ...data };
  return { op, invert: false, shape: { [kind]: data } };
}

export function pointCount(masks) {
  let count = 0;
  for (const mask of masks) for (const c of mask.components) count += c.shape.Brush?.points.length || 0;
  return count;
}

// Heme measures mask distances and patch radii in units of the shorter source edge.
export function axes({ width, height }) {
  const edge = Math.min(width, height);
  return { sx: width / edge, sy: height / edge };
}

export function appendPoint(brush, point, available, { sx, sy }) {
  const { points, radius } = brush;
  const last = points.at(-1);
  if (last && Math.hypot((point.x - last.x) * sx, (point.y - last.y) * sy) < Math.max(.001, radius / 8)) return false;
  if (points.length >= Math.min(available, limits.stroke)) return false;
  points.push(point);
  return true;
}

export function radialPoint({ cx, cy, angle_deg }, x, y, { sx, sy }) {
  const angle = angle_deg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  return { x: cx + (x*c - y*s) / sx, y: cy + (y*c + x*s) / sy };
}

export function dragShape(shape, start, handle, from, to, { sx, sy }) {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (handle === 'mid') {
    const x = clamp(dx, -Math.min(start.x0, start.x1), 1 - Math.max(start.x0, start.x1));
    const y = clamp(dy, -Math.min(start.y0, start.y1), 1 - Math.max(start.y0, start.y1));
    Object.assign(shape, { x0: start.x0+x, x1: start.x1+x, y0: start.y0+y, y1: start.y1+y });
  } else if (handle === 'start' || handle === 'end') {
    const i = handle === 'start' ? 0 : 1;
    shape['x'+i] = clamp(start['x'+i] + dx);
    shape['y'+i] = clamp(start['y'+i] + dy);
  } else if (handle === 'center') {
    shape.cx = clamp(start.cx + dx);
    shape.cy = clamp(start.cy + dy);
  } else {
    const x = (to.x - start.cx) * sx, y = (to.y - start.cy) * sy;
    const a = start.angle_deg * Math.PI / 180;
    if (handle === 'rotate') {
      const fx = (from.x - start.cx) * sx, fy = (from.y - start.cy) * sy;
      let deg = start.angle_deg + (Math.atan2(x, -y) - Math.atan2(fx, -fy)) * 180 / Math.PI;
      while (deg > 180) deg -= 360;
      while (deg < -180) deg += 360;
      shape.angle_deg = deg;
    }
    else if (handle === 'left' || handle === 'right') shape.rx = clamp(Math.abs(x*Math.cos(a)+y*Math.sin(a)), .002, 2);
    else shape.ry = clamp(Math.abs(y*Math.cos(a)-x*Math.sin(a)), .002, 2);
  }
}
