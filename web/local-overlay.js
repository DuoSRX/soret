import { clamp } from './darkroom.js';
import { appendPoint, component, dragShape, limits, pointCount, radialPoint } from './local-edits.js';

function svg(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}
const line = (a, b, style = '') => svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: style });
const pin = (p, handle) => svg('circle', { cx: p.x, cy: p.y, r: 6, 'data-handle': handle, class: 'pin' });
const nonlinear = crop => crop.vertical || crop.horizontal || crop.distortion;
const cropKey = crop => JSON.stringify(crop, (_, v) => typeof v === 'number' ? Math.fround(v) : v);

export class LocalOverlay {
  layer = document.querySelector('#local-overlay');
  guides = document.querySelector('#local-guides');
  canvas = document.querySelector('#mask-overlay');
  cursor = document.querySelector('#brush-cursor');
  projected = new Map();
  spotQueue = [];

  constructor(tools) {
    this.tools = tools;
    const layer = this.layer;
    layer.onpointerdown = e => this.down(e);
    layer.onpointermove = e => {
      if (tools.wantsPan(e) || e.target.dataset.handle || this.drag?.handle) this.hideCursor();
      else this.moveCursor(this.point(e));
      if (this.drag?.id === e.pointerId && !this.drag.ended) this.sample(this.point(e));
    };
    layer.onpointerleave = () => this.hideCursor();
    layer.onpointerup = layer.onlostpointercapture = layer.onpointercancel = e => {
      const drag = this.drag;
      if (!drag || drag.id !== e.pointerId || drag.ended) return;
      if (e.type === 'pointerup') this.sample(this.point(e));
      drag.ended = true;
      if (!drag.mapping) this.finish();
    };
  }

  clear() {
    this.drag = null;
    this.spotQueue = [];
    this.layer.classList.remove('pan');
    this.layer.hidden = true;
    this.guides.replaceChildren();
    this.guideKey = this.crop = null;
    this.projected.clear();
    this.hideCursor();
    this.hideRuby();
  }

  place(frame) {
    const { frameCrop } = this.tools.loupe;
    // A saved JPEG can arrive before the new metadata (or vice versa).
    // Never sample a Before frame or the previous crop.
    const crop = cropKey(this.tools.recipe.crop);
    if (!frameCrop || cropKey(frameCrop) !== crop) {
      this.layer.hidden = true;
      return;
    }
    const { width, height, transform } = frame.style;
    const changed = this.layer.hidden || width !== this.layer.style.width || height !== this.layer.style.height;
    Object.assign(this.layer.style, { width, height, transform });
    this.layer.hidden = false;
    if (!changed) {
      if (this.tools.kind === 'Radial') this.refresh();
      return;
    }
    this.width = parseFloat(width);
    this.height = parseFloat(height);
    this.guides.setAttribute('viewBox', '0 0 ' + this.width + ' ' + this.height);
    this.guideKey = null;
    this.refresh();
  }

  point(e) {
    const rect = this.layer.getBoundingClientRect();
    return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
  }

  // Both worker and server accept UVs one frame beyond either edge.
  // Cache projected guide vertices, never the changing pointer samples.
  map({ x, y }, toSource = false) {
    const t = this.tools, { width, height } = t.dev.meta;
    const crop = t.recipe.crop;
    const key = x + ',' + y;
    if (!toSource && this.projected.has(key)) return this.projected.get(key);
    const result = t.engine.mapCoords(crop, width, height, clamp(x, -1, 2), clamp(y, -1, 2), toSource, t.session.signal);
    if (!toSource) {
      if (this.projected.size >= 1024) this.projected.delete(this.projected.keys().next().value);
      this.projected.set(key, result);
      result.catch(() => this.projected.delete(key));
    }
    return result;
  }

  async project(p) {
    const { x, y } = await this.map(p);
    return { x: x * this.width, y: y * this.height };
  }

  refresh() {
    const t = this.tools;
    if (!t.mode) return;
    const crop = cropKey(t.recipe.crop);
    if (this.crop !== crop) {
      this.crop = crop;
      this.projected.clear();
      this.guideKey = null;
      this.hideRuby();
      this.layer.hidden = true;
    }
    if (this.layer.hidden) t.loupe.place();
    if (this.layer.hidden) return;
    this.ruby();
    if (this.hover) this.moveCursor({ ...this.hover });
    const pins = t.mode === 'spots' ? [t.pins, t.spotIndex, t.recipe.spots]
      : t.kind === 'Radial' ? [t.kind, t.shape, t.loupe.x, t.loupe.y, t.loupe.stage.clientWidth, t.loupe.stage.clientHeight]
      : [t.kind, t.kind === 'Linear' ? t.shape : null];
    const key = JSON.stringify([this.width, this.height, this.crop, pins]);
    if (key === this.guideKey) return;
    this.guideKey = key;
    if (!this.drawing) this.draw();
  }

  async draw() {
    const t = this.tools, { signal } = t.session;
    const key = this.guideKey;
    this.drawing = true;
    const group = document.createDocumentFragment();
    try {
      if (t.mode === 'spots' && t.pins) await this.spots(group);
      else if (t.mode === 'masks' && t.kind === 'Linear') await this.linear(group, { ...t.shape });
      else if (t.mode === 'masks' && t.kind === 'Radial') await this.radial(group, { ...t.shape });
      if (!signal.aborted && (key === this.guideKey || this.drag)) this.guides.replaceChildren(group);
    } catch (error) {
      if (!signal.aborted) t.notify(error.message);
    } finally {
      this.drawing = false;
      if (t.mode && !this.layer.hidden && (signal.aborted || key !== this.guideKey)) this.draw();
    }
  }

  async circle(p, radius) {
    const [center, right] = await Promise.all([this.project(p), this.project({ x: p.x + radius / this.tools.size.sx, y: p.y })]);
    const r = Math.hypot(right.x-center.x, right.y-center.y);
    return { ...center, r };
  }

  async spots(group) {
    const t = this.tools, selected = t.spotIndex;
    const sourcePoint = t.spot && { x: t.spot.src_x, y: t.spot.src_y };
    const [targets, source] = await Promise.all([
      Promise.all(t.recipe.spots.map(s => this.circle(s, s.radius))),
      sourcePoint && this.circle(sourcePoint, t.spot.radius),
    ]);
    const ring = ({ x, y, r }, index, handle) => {
      group.append(svg('circle', { cx: x, cy: y, r, 'data-handle': handle, 'data-index': index,
        class: 'spot ' + (index === selected ? 'selected' : '') }));
      group.append(svg('circle', { cx: x, cy: y, r: 3, class: 'dot' }));
    };
    targets.forEach((p, i) => { if (i !== selected) ring(p, i, 'target'); });
    if (!source) return;
    group.append(line(source, targets[selected], 'dashed'));
    ring(source, selected, 'source');
    ring(targets[selected], selected, 'target');
  }

  async linear(group, { x0, y0, x1, y1 }) {
    const t = this.tools, { sx, sy } = t.size;
    // Perpendicular in physical source pixels. Project intermediate guide
    // points too when the straight line can curve under lens correction.
    const dx = -(y1-y0)*sy/sx, dy = (x1-x0)*sx/sy;
    const extent = 1 / (Math.max(Math.abs(dx), Math.abs(dy)) || 1);
    const steps = nonlinear(t.recipe.crop) ? 16 : 2;
    const rows = await Promise.all([0, .5, 1].map(f => Promise.all(Array.from({ length: steps + 1 }, (_, i) => {
      const k = (2*i/steps-1) * extent;
      return this.project({ x: x0+(x1-x0)*f+k*dx, y: y0+(y1-y0)*f+k*dy });
    }))));
    for (const points of rows) group.append(svg('polyline', { points: points.map(p => p.x + ',' + p.y).join(' ') }));
    const [a, mid, b] = rows.map(points => points[steps/2]);
    group.append(line(a, b, 'dashed'), pin(a, 'start'), pin(b, 'end'), pin(mid, 'mid'));
  }

  async radial(group, shape) {
    const { rx, ry, feather } = shape, size = this.tools.size;
    const project = (x, y) => this.project(radialPoint(shape, x, y, size));
    const n = nonlinear(this.tools.recipe.crop) ? 24 : 4;
    const ring = scale => Promise.all(Array.from({ length: n }, (_, i) => {
      const a = 2*Math.PI*i/n;
      return project(scale*rx*Math.cos(a), scale*ry*Math.sin(a));
    }));
    const [center, outer, inner, rotate] = await Promise.all([
      project(0, 0), ring(1), ring(1 - feather/100), project(0, -ry*1.35),
    ]);
    // The photo and the stage both clip pins, especially at 100% and 200%.
    const stage = this.tools.loupe.stage.getBoundingClientRect(), layer = this.layer.getBoundingClientRect();
    rotate.x = clamp(rotate.x, Math.max(0, stage.left - layer.left) + 9, Math.min(this.width, stage.right - layer.left) - 9);
    rotate.y = clamp(rotate.y, Math.max(0, stage.top - layer.top) + 9, Math.min(this.height, stage.bottom - layer.top) - 9);
    // Cubic arcs through the mapped vertices, including the four edge pins.
    function ellipse(points, style) {
      const at = i => points[(i+n)%n];
      const k = 2/3 * Math.tan(Math.PI/(2*n)) / Math.sin(2*Math.PI/n);
      const xy = p => p.x + ',' + p.y;
      const control = (i, sign) => xy({ x: at(i).x + sign*k*(at(i+1).x-at(i-1).x),
        y: at(i).y + sign*k*(at(i+1).y-at(i-1).y) });
      let d = 'M' + xy(at(0));
      for (let i = 0; i < n; i++) d += 'C' + control(i, 1) + ' ' + control(i+1, -1) + ' ' + xy(at(i+1));
      return svg('path', { d: d + 'Z', class: style });
    }
    group.append(ellipse(outer, 'outer'), ellipse(inner, 'dashed'), line(outer[3*n/4], rotate), pin(center, 'center'));
    ['right', 'bottom', 'left', 'top'].forEach((name, i) => group.append(pin(outer[i*n/4], name)));
    group.append(pin(rotate, 'rotate'));
  }

  hideCursor() {
    this.hover = null;
    this.cursor.hidden = true;
  }

  moveCursor(p) {
    const t = this.tools;
    if (t.mode !== 'spots' && t.kind !== 'Brush') return this.hideCursor();
    this.hover = p;
    this.cursor.style.left = p.x * 100 + '%';
    this.cursor.style.top = p.y * 100 + '%';
    if (!this.sizing) this.sizeCursor();
  }

  async sizeCursor() {
    const t = this.tools, { signal } = t.session, p = this.hover;
    const radius = t.mode === 'spots' ? t.defaults.radius : t.shape.radius;
    this.sizing = true;
    try {
      // A similarity transform has constant scale across the frame.
      const source = nonlinear(t.recipe.crop) ? await this.map(p, true) : { x: .5, y: .5 };
      if (signal.aborted) return;
      const { r } = await this.circle(source, radius);
      if (signal.aborted || !this.hover) return;
      this.cursor.style.width = this.cursor.style.height = 2*r + 'px';
      this.cursor.hidden = false;
    } catch {
      this.hideCursor();
    } finally {
      this.sizing = false;
      if (this.hover && this.hover !== p) this.sizeCursor();
    }
  }

  hideRuby() {
    this.rubyKey = this.rubyIndex = this.queued = null;
    this.rubyRequest?.abort();
    this.canvas.hidden = true;
    this.canvas.width = this.canvas.height = 0;
  }

  ruby() {
    const t = this.tools;
    if (t.mode !== 'masks' || !t.ruby || !t.mask?.enabled || !t.mask.components.length) {
      if (this.rubyKey) this.hideRuby();
      return;
    }
    if (this.rubyIndex !== t.maskIndex) this.hideRuby();
    this.rubyIndex = t.maskIndex;
    // Coverage depends on the input to this mask and its shapes. Adjusting
    // exposure on the selected mask doesn't require another alpha render.
    const { crop, denoise, spots, masks } = t.recipe;
    const key = JSON.stringify([crop, denoise, spots, masks.slice(0, t.maskIndex),
      t.mask.components, t.mask.invert, t.mask.opacity]);
    if (key === this.rubyKey) return;
    this.rubyKey = key;
    this.queued = true;
    if (!this.rubyRequest) this.renderRuby();
  }

  async renderRuby() {
    this.queued = false;
    const t = this.tools, request = this.rubyRequest = new AbortController();
    let frame;
    try {
      frame = await t.engine.renderMaskOverlay(structuredClone(t.recipe), t.maskIndex, request.signal);
      if (request.signal.aborted) return;
      const { width, height, rgba } = frame;
      this.canvas.width = width;
      this.canvas.height = height;
      const ctx = this.canvas.getContext('2d');
      if (rgba) ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
      else ctx.drawImage(frame, 0, 0);
      this.canvas.hidden = false;
    } catch (error) {
      if (!request.signal.aborted) t.notify('Mask overlay failed. ' + error.message);
    } finally {
      frame?.close?.();
      this.rubyRequest = null;
      // Display completed frames during long drags, then catch up to the latest.
      if (this.queued) this.renderRuby();
    }
  }

  async placeSpot(point) {
    const t = this.tools, queue = this.spotQueue, { signal } = t.session;
    if (t.recipe.spots.length + queue.length >= limits.spots) return t.notify('A photo can hold 128 spots.');
    queue.push({ point, settings: { ...t.defaults } });
    if (queue.length > 1) return;
    // Each lookup sees the preceding spot and gets its own undo step. A tool
    // change aborts this session and detaches its queue, even on the same photo.
    while (queue.length && !signal.aborted) {
      const { point, settings } = queue[0];
      await t.request(async signal => {
        const { x, y } = await this.map(point, true);
        signal.throwIfAborted();
        const source = await t.engine.suggestSpotSource(t.recipe, x, y, settings.radius, signal);
        return { x, y, ...source, ...settings };
      }, spot => { t.spotIndex = t.recipe.spots.push(spot) - 1; });
      queue.shift();
    }
  }

  down(e) {
    const t = this.tools;
    if (e.button || t.wantsPan(e) || this.drag || this.layer.hidden) return;
    e.preventDefault();
    document.activeElement?.blur();
    if (!t.mode || (t.dev.dragging && !this.spotQueue.length)) return;
    const p = this.point(e), { handle, index } = e.target.dataset;
    if (t.mode === 'spots' && !handle) return this.placeSpot(p);
    if (t.dev.dragging) return;
    const drag = { id: e.pointerId, handle, queue: [], recipe: t.recipe };
    if (t.mode === 'spots') {
      t.spotIndex = Number(index);
      if (!t.spot) return;
      t.sync();
      drag.start = { ...t.spot };
    } else if (!t.mask) return;
    else if (e.altKey || t.kind === 'Brush') {
      if (!e.altKey && t.needsBrushOperation) {
        return t.notify('Another intersecting or inverted stroke would change the whole mask. Choose a new brush operation first.');
      }
      if (t.mask.components.length >= limits.components) return t.notify('A mask can hold 64 components.');
      drag.available = limits.points - pointCount(t.recipe.masks);
      if (drag.available <= 0) return t.notify('A recipe can hold 4096 brush points.');
      const settings = t.kind === 'Brush' ? t.shape : t.brush;
      const stroke = component('Brush', e.altKey ? 'Subtract' : t.current.op, { ...settings, points: [] });
      stroke.invert = !e.altKey && t.current.invert;
      drag.stroke = stroke;
      drag.temporary = e.altKey;
    } else if (t.kind === 'ColorRange') {
      return t.request(signal => t.engine.pickColorRange(t.recipe, p.x, p.y, t.maskIndex, signal),
        color => Object.assign(t.shape, color));
    } else if (handle && (t.kind === 'Linear' || t.kind === 'Radial')) drag.start = { ...t.shape };
    else return;
    t.begin();
    this.drag = drag;
    if (e.isTrusted) this.layer.setPointerCapture(e.pointerId);
    this.sample(p);
  }

  sample(point) {
    const drag = this.drag;
    if (point.x === drag.last?.x && point.y === drag.last.y) return;
    drag.last = point;
    // A handle needs only the latest position. Preserve stroke samples in
    // order while a previous batch of coordinates is still in flight.
    if (!drag.stroke) drag.queue.length = 0;
    if (drag.queue.length < limits.stroke) drag.queue.push(point);
    if (!drag.mapping) this.process();
  }

  async process() {
    const drag = this.drag, t = this.tools;
    drag.mapping = true;
    try {
      while (drag.queue.length) {
        const points = await Promise.all(drag.queue.splice(0, 12).map(p => this.map(p, true)));
        if (this.drag !== drag) return;
        if (t.recipe !== drag.recipe || !t.dev.dragging) {
          this.drag = null;
          return;
        }
        let changed = false;
        for (const p of points) {
          if (drag.stroke) {
            const brush = drag.stroke.shape.Brush;
            if (!appendPoint(brush, p, drag.available, t.size)) continue;
            if (brush.points.length === 1) {
              const index = t.mask.components.push(drag.stroke) - 1;
              if (!drag.temporary) t.armBrush(index);
            }
            if (brush.points.length === Math.min(limits.stroke, drag.available)) {
              t.notify(drag.available <= limits.stroke ? 'Reached 4096 brush points.' : 'Stroke full. Start a new stroke to continue.');
            }
          } else if (!drag.from) {
            drag.from = p;
            continue;
          } else if (t.mode === 'spots') {
            const x = drag.handle === 'source' ? 'src_x' : 'x', y = drag.handle === 'source' ? 'src_y' : 'y';
            t.spot[x] = clamp(drag.start[x] + p.x - drag.from.x);
            t.spot[y] = clamp(drag.start[y] + p.y - drag.from.y);
          } else dragShape(t.shape, drag.start, drag.handle, drag.from, p, t.size);
          changed = true;
        }
        if (changed) t.preview();
      }
    } catch (error) {
      if (this.drag !== drag) return;
      t.notify(error.message);
      drag.ended = true;
    }
    drag.mapping = false;
    if (drag.ended) this.finish();
  }

  finish() {
    this.drag = null;
    this.tools.dev.finishDrag();
  }
}
