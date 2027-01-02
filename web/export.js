import { exportBatch, exportPhoto } from './api.js';

const storage = 'soret.export-presets.v1';
const presets = [
  { name: 'Web 2048px JPEG 85 (No GPS)', format: 'jpeg', quality: 85, max_edge: 2048, strip_gps: true },
  { name: 'Full-Res Archive JPEG 95', format: 'jpeg', quality: 95, max_edge: 0 },
  { name: 'Print 16-bit TIFF', format: 'tiff', quality: 92, max_edge: 0 },
];

function savedPresets() {
  try {
    return JSON.parse(localStorage.getItem(storage) || '[]').filter(p =>
      typeof p?.name === 'string' && ['jpeg','webp','png','avif','jxl','tiff'].includes(p.format) &&
      Number.isInteger(p.quality) && p.quality >= 1 && p.quality <= 100 &&
      Number.isInteger(p.max_edge) && p.max_edge >= 0 && p.max_edge <= 4294967295);
  } catch { return []; }
}

function download(blob, name) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(link.href), 60000); }
}

export function exportDialog(waitForEdits) {
  const dialog = document.querySelector('#export');
  const $ = selector => dialog.querySelector(selector);
  const format = $('#export-format'), quality = $('#export-quality');
  const edge = $('#export-edge'), pixels = $('#edge-pixels');
  const gps = $('#strip-gps'), strip = $('#strip-metadata'), preset = $('#export-preset');
  const input = $('#export-preset-name'), remove = $('#delete-export-preset');
  const status = $('#export-status'), form = $('#export-form');
  let choices, request, target;

  function fill(index = 0) {
    choices = [...presets, ...savedPresets()];
    preset.replaceChildren(new Option('Custom'), ...choices.map(p => new Option(p.name)));
    preset.selectedIndex = index <= choices.length ? index : 0;
  }

  function update() {
    quality.disabled = ['tiff', 'png'].includes(format.value);
    $('#custom-edge').hidden = pixels.disabled = edge.value !== 'custom';
    gps.disabled = strip.checked;
    remove.disabled = preset.selectedIndex <= presets.length;
  }

  function options() {
    return {
      format: format.value, quality: quality.disabled ? 92 : quality.valueAsNumber,
      max_edge: pixels.disabled ? Number(edge.value) : pixels.valueAsNumber,
      strip_gps: gps.checked || strip.checked, strip_metadata: strip.checked,
    };
  }

  form.onchange = e => {
    if (e.target === preset) {
      const p = choices[preset.selectedIndex - 1];
      if (!p) return update();
      format.value = p.format;
      quality.value = p.quality;
      edge.value = [0, 2048, 3840].includes(p.max_edge) ? p.max_edge : 'custom';
      pixels.value = p.max_edge || '';
      gps.checked = !!p.strip_gps;
      strip.checked = !!p.strip_metadata;
    } else if (e.target !== input) preset.selectedIndex = 0;
    update();
  };
  input.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) $('#save-export-preset').click();
  };
  $('#save-export-preset').onclick = () => {
    const name = input.value.trim();
    if (!name || presets.some(p => p.name === name)) {
      status.textContent = 'Enter a name distinct from the built-in presets.';
      return input.focus();
    }
    if (!form.reportValidity()) return;
    const items = savedPresets().filter(p => p.name !== name);
    items.push({ name, ...options() });
    try {
      localStorage.setItem(storage, JSON.stringify(items));
      fill(presets.length + items.length);
      update();
      input.value = '';
      status.textContent = 'Preset saved on this device.';
    } catch { status.textContent = 'Could not save presets on this device.'; }
  };
  remove.onclick = () => {
    if (preset.selectedIndex <= presets.length) return;
    const { name } = choices[preset.selectedIndex - 1];
    try {
      localStorage.setItem(storage, JSON.stringify(savedPresets().filter(p => p.name !== name)));
      fill();
      update();
      status.textContent = 'Preset deleted from this device.';
    } catch { status.textContent = 'Could not delete preset from this device.'; }
  };

  function busy(active) {
    $('#download').disabled = active;
    $('progress').hidden = !active;
    for (const field of form.querySelectorAll('select, input, button')) field.disabled = active;
    if (!active) update();
  }

  form.onsubmit = async e => {
    e.preventDefault();
    if (request) return;
    const settings = options(), { ids, meta, recipe } = target;
    const controller = request = new AbortController();
    const { signal } = controller;
    busy(true);
    try {
      if (ids) {
        status.textContent = 'Waiting for edits to save…';
        await waitForEdits(ids, signal);
      }
      status.textContent = ids ? 'Rendering ' + ids.length + ' photos and preparing ZIP…' : 'Rendering photo…';
      const blob = ids ? await exportBatch(ids, settings, signal) : await exportPhoto(meta.id, recipe, settings, signal);
      signal.throwIfAborted();
      const ext = settings.format === 'jpeg' ? 'jpg' : settings.format;
      download(blob, ids ? 'soret-export.zip' : meta.filename.replace(/\.[^.]*$/, '') + '.' + ext);
      dialog.close();
    } catch (err) {
      if (!signal.aborted) status.textContent = 'Export failed. ' + err.message;
    } finally {
      if (request === controller) {
        request = null;
        busy(false);
      }
    }
  };
  dialog.onclose = () => {
    request?.abort();
    request = target = null;
    busy(false);
  };
  return (meta, recipe, ids) => {
    target = { meta, recipe, ids };
    fill(Math.max(0, preset.selectedIndex));
    update();
    status.textContent = '';
    $('#export-title').textContent = ids ? 'Batch Export' : 'Export';
    $('#export-name').textContent = ids ? ids.length + ' photos · soret-export.zip' : meta.filename +
      (meta.mime === 'image/x-adobe-dng' && !meta.smart_preview_key ? ' · Embedded DNG preview' : '');
    dialog.showModal();
  };
}
