import { fetchPhoto, fetchPreview } from './api.js';
import { clamp } from './darkroom.js';
import { culling, cullingShortcut } from './loupe.js';

// Each pane owns a single saved preview. Share a normalized center so a
// portrait and a landscape can move together without stretching either one.
export function compareDialog({ edit, overlay, waitForEdits }) {
  const dialog = document.querySelector('#pair'), panes = dialog.querySelector('#panes');
  const lock = dialog.querySelector('#pair-lock');
  let views = [], locked = true, controller, active;
  const resize = new ResizeObserver(() => {
    views.forEach(measure);
    views.forEach(place);
  });

  function measure(view) {
    view.frameWidth = view.frame.clientWidth;
    view.frameHeight = view.frame.clientHeight;
  }

  function place(view) {
    const { image, frame, zoom, x, y, frameWidth: w, frameHeight: h } = view;
    if (!image.naturalWidth) return;
    const scale = zoom || Math.min(w / image.naturalWidth, h / image.naturalHeight);
    const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
    view.width = width;
    view.height = height;
    const dx = Math.max(0, (width - w) / 2), dy = Math.max(0, (height - h) / 2);
    image.style.width = width + 'px';
    image.style.height = height + 'px';
    image.style.transform = 'translate(' + clamp(x * width, -dx, dx) + 'px, ' + clamp(y * height, -dy, dy) + 'px)';
    frame.classList.toggle('zoomed', !!zoom);
  }

  function maxPan(view, zoom) {
    const { image, frameWidth: w, frameHeight: h } = view;
    if (!zoom || !image.naturalWidth) return [0, 0];
    const width = image.naturalWidth * zoom, height = image.naturalHeight * zoom;
    return [Math.max(0, (width - w) / (2 * width)),
      Math.max(0, (height - h) / (2 * height))];
  }

  function change(view, zoom, x = 0, y = 0) {
    const targets = locked ? views : [view];
    let limitX = 0, limitY = 0;
    for (const pane of targets) {
      if (pane.frameWidth == null) measure(pane);
      const [mx, my] = maxPan(pane, zoom);
      if (mx > limitX) limitX = mx;
      if (my > limitY) limitY = my;
    }
    const cx = clamp(x, -limitX, limitX), cy = clamp(y, -limitY, limitY);
    for (const pane of targets) {
      Object.assign(pane, { zoom, x: cx, y: cy });
      for (const button of pane.root.querySelectorAll('[data-zoom]')) {
        button.setAttribute('aria-pressed', Number(button.dataset.zoom) === zoom);
      }
      place(pane);
    }
  }

  lock.onclick = () => {
    locked = !locked;
    lock.setAttribute('aria-pressed', locked);
    if (locked) {
      views.forEach(measure);
      const left = views[0];
      change(left, left.zoom, left.x, left.y);
    }
  };
  dialog.querySelector('#pair-swap').onclick = () => {
    views.reverse();
    panes.prepend(views[0].root);
  };

  function activate(view) {
    active = view;
    for (const pane of views) pane.root.classList.toggle('active', pane === view);
  }

  document.addEventListener('keydown', event => {
    if (!dialog.open || event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    const cull = cullingShortcut(event.key.toLowerCase(), event.shiftKey, event.code);
    if (!cull) return;
    event.preventDefault();
    if (!event.repeat) active.cull?.(...cull);
  });

  function pane() {
    const root = document.querySelector('#pair-pane').content.firstElementChild.cloneNode(true);
    const image = root.querySelector('img'), frame = root.querySelector('.pair-frame');
    const view = { root, image, frame, zoom: 0, x: 0, y: 0, frameWidth: null, frameHeight: null, width: 0, height: 0 };
    for (const event of ['focusin', 'pointerdown', 'click', 'keydown']) root.addEventListener(event, () => activate(view));
    panes.append(root);
    resize.observe(frame);
    image.onload = () => { root.querySelector('small').hidden = true; measure(view); place(view); };
    image.onerror = () => { root.querySelector('small').textContent = 'Preview unavailable'; };
    for (const button of root.querySelectorAll('[data-zoom]')) {
      button.onclick = () => {
        views.forEach(measure);
        change(view, Number(button.dataset.zoom));
      };
    }
    let start;
    frame.onpointerdown = e => {
      if (e.button || !view.zoom || !image.naturalWidth) return;
      views.forEach(measure);
      const width = view.width || image.naturalWidth * view.zoom;
      const height = view.height || image.naturalHeight * view.zoom;
      if (!width || !height) return;
      if (e.isTrusted) frame.setPointerCapture(e.pointerId);
      start = { x: view.x, y: view.y, px: e.clientX, py: e.clientY, width, height };
    };
    frame.onpointermove = e => {
      if (!start) return;
      // A clamped pane may display only part of the shared displacement.
      change(view, view.zoom, start.x + (e.clientX - start.px) / start.width,
        start.y + (e.clientY - start.py) / start.height);
    };
    frame.onpointerup = frame.onpointercancel = frame.onlostpointercapture = () => { start = null; };
    return view;
  }

  async function load(view, id, signal) {
    const { root, image } = view;
    try {
      await waitForEdits([id], signal);
      const { meta, state } = await fetchPhoto(id, signal);
      signal.throwIfAborted();
      overlay(state, id);
      image.alt = root.querySelector('strong').textContent = [meta.filename, meta.copy_label].filter(Boolean).join(' · ');
      const draw = culling(root.querySelector('.culling'), (_, name, value) => view.cull(name, value));
      view.cull = (name, value) => {
        edit([id], name, value);
        overlay(state, id);
        draw(id, state);
      };
      draw(id, state);
      const blob = await fetchPreview(id, state.recipe_rev, signal);
      signal.throwIfAborted();
      image.src = view.url = URL.createObjectURL(blob);
    } catch (error) {
      if (!signal.aborted) root.querySelector('small').textContent = error.message;
    }
  }

  dialog.onclose = () => {
    controller.abort();
    resize.disconnect();
    for (const view of views) {
      view.image.removeAttribute('src');
      if (view.url) URL.revokeObjectURL(view.url);
    }
    panes.replaceChildren();
    views = [];
    active = null;
  };

  return async (left, right) => {
    controller = new AbortController();
    const { signal } = controller;
    views = [pane(), pane()];
    activate(views[0]);
    if (locked) change(views[0], 0);
    else for (const view of views) change(view, 0);
    dialog.showModal();
    const [a, b] = views;
    load(a, left, signal);
    try {
      const next = await right(signal);
      if (!signal.aborted && next && next !== left) load(b, next, signal);
      else if (!signal.aborted) b.root.querySelector('small').textContent = 'No adjacent photo';
    } catch (error) {
      if (!signal.aborted) b.root.querySelector('small').textContent = error.message;
    }
  };
}
