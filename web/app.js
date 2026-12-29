import { fetchPhoto, fetchFacets, fetchSync, importFolder, subscribeEvents, uploadFile } from './api.js';
import { History } from './darkroom.js';
import { defaultRecipe } from './develop.js';
import { kindOf, Outbox } from './outbox.js';
import { PhotoGrid } from './grid.js';
import { culling, Loupe } from './loupe.js';

const $ = selector => document.querySelector(selector);
const fmt = n => n.toLocaleString();
const history = new History();
const state = { q: '', sort: 'date_desc', cursor: 0, head: 0, epoch: null, connected: false };
const search = $('#search'), dialog = $('#import');
let outbox, searchTimer, firstSnapshot;

function notify(message, action, label = 'Retry') {
  const toast = $(label === 'Undo' ? '#undo' : '#toast');
  clearTimeout(toast.timer);
  const button = toast.querySelector('button');
  toast.querySelector('span').textContent = message;
  button.hidden = !action;
  button.textContent = label;
  button.onclick = () => { toast.hidden = true; action(); };
  toast.hidden = false;
  toast.timer = setTimeout(() => { toast.hidden = true; }, action ? 7000 : 3000);
}

function error(reason, retry) {
  if (reason.name !== 'AbortError') notify(reason.message || 'Request failed', retry);
}

const summaryFields = { SetRating: 'rating', SetFlag: 'flag', SetColorLabel: 'color_label', SetDeleted: 'deleted' };
function apply(target, name, value) {
  if (summaryFields[name]) target[summaryFields[name]] = value;
  else if (name === 'SetRecipe' && target.recipe) target.recipe = value;
  else if (name === 'ResetRecipe' && target.recipe) target.recipe = defaultRecipe();
  else if (target.tags && /^(Add|Remove)/.test(name)) {
    const key = name.endsWith('Tag') ? 'tags' : 'albums';
    const items = new Set(target[key]);
    if (name.startsWith('Add')) items.add(value);
    else items.delete(value);
    target[key] = [...items].sort();
  }
}

function overlay(target, id = target.id) {
  for (const op of outbox.pending(id)) {
    const name = kindOf(op);
    apply(target, name, op.kind[name]?.[0]);
  }
}

const gridCulling = culling($('#selection .culling'), edit);
const grid = new PhotoGrid($('#grid'), {
  selection, count, overlay, pending: id => outbox?.pending(id).length, open: () => open('info'),
  stats: (mounted, urls, max) => {
    const text = `Mounted tiles: ${mounted}  |  ObjectURLs: ${urls}/${max}`;
    if ($('#memory').textContent !== text) $('#memory').textContent = text;
  },
  error: (reason, retry) => {
    if (!grid.total) empty('Can’t load photos', reason.message, 'Try again', retry);
    else error(reason, retry);
  },
});
const loupe = new Loupe({
  edit, undo, trash, back, move, notify, error, overlay,
  current: () => grid.selectedId,
  choose: (index, id) => { if (grid.at(index)?.id === id) grid.select(index, grid.at(index)); },
  nearby: () => Array.from({ length: 11 }, (_, i) => [grid.index + i - 5, grid.at(grid.index + i - 5)]).filter(([, p]) => p),
  savingRecipe: id => outbox.pending(id).some(op => kindOf(op).endsWith('Recipe')),
  search: query => runSearch(query),
  revision: (id, { recipe_rev, rating, flag, color_label, deleted }) => {
    if (grid.selectedId === id) grid.patch(id, { recipe_rev, rating, flag, color_label, deleted });
  },
});

function empty(title, message, label, action) {
  $('#empty h2').textContent = title;
  $('#empty p').textContent = message;
  $('#empty button').textContent = label;
  $('#empty button').onclick = action;
  $('#empty').hidden = false;
}

function count(total, seq) {
  if (firstSnapshot == null) {
    firstSnapshot = seq;
    drain();
  }
  $('#count').textContent = fmt(total);
  $('#total').textContent = 'Photos: ' + fmt(total);
  $('#empty').hidden = true;
  if (!total) {
    if (state.q) empty('No matching photos', 'Try a different search or clear your filters.', 'Clear filters', () => runSearch(''));
    else empty('Your library is empty', 'Import photos from your device or a folder on the server.', 'Import photos', showImport);
  }
}

function selection(photo) {
  $('#batch-actions').hidden = !grid.marked.size;
  $('#batch-actions').textContent = fmt(grid.marked.size) + ' selected ▾';
  $('#selection').hidden = !photo;
  if (loupe.open) loupe.show(photo, grid.index, grid.total, grid.detached);
  if (!photo) return;
  $('.selection-title strong').textContent = photo.filename;
  $('.selection-title span').textContent = [photo.model, photo.iso && 'ISO ' + photo.iso,
    `${photo.width} × ${photo.height}`].filter(Boolean).join('  ·  ');
  gridCulling(photo.id, photo);
}

function move(step) { if (!loupe.crop) grid.move(step); }

function open(tab) {
  if (!grid.selected) return;
  document.body.classList.add('viewing');
  $('#library').inert = true;
  loupe.show(grid.selected, grid.index, grid.total, grid.detached, tab);
}

function back() {
  if (!loupe.open) return;
  loupe.close();
  document.body.classList.remove('viewing');
  $('#library').inert = false;
  $('#grid').focus({ preventScroll: true });
}

$('#inspect').onclick = () => open('info');
$('#edit').onclick = () => open('develop');
$('#size').oninput = e => grid.resize(+e.target.value);
$('#sort').onchange = e => {
  state.sort = e.target.value;
  runSearch(search.value);
  e.target.blur();
};

function sidebar(visible) {
  document.body.classList.toggle('sidebar-open', visible);
  $('#sidebar-toggle').setAttribute('aria-expanded', visible);
}
const small = matchMedia('(max-width: 760px)');
sidebar(!small.matches);
small.onchange = () => sidebar(!small.matches);
$('#sidebar-toggle').onclick = () => sidebar(!document.body.classList.contains('sidebar-open'));
$('.catalog').addEventListener('pointerdown', () => { if (small.matches) sidebar(false); });

const collections = [
  ['All photos', '', 'grid'], ['Picks', 'flag:pick', 'flag'],
  ['Rejected', 'flag:reject', 'reject'], ['Trash', 'deleted:only', 'trash'],
];
function runSearch(query) {
  clearTimeout(searchTimer);
  back();
  if (small.matches) sidebar(false);
  // Leave the caret and trailing space alone while composing another term.
  if (search.value !== query) search.value = query;
  state.q = query.trim();
  $('#heading').textContent = collections.find(([, q]) => q === state.q)?.[0]
    || (state.q.startsWith('similar:') ? 'Similar photos' : 'Search results');
  $('#count').textContent = '';
  $('#raw').setAttribute('aria-pressed', /(^|\s)raw:true(\s|$)/i.test(state.q));
  $('#empty').hidden = true;
  if (!state.epoch) return; // The initial sync probe will load the current query.
  grid.search(state.q, state.sort);
  facets();
}

function filter(term) {
  if (state.q === term) return runSearch('');
  const key = term.split(':')[0];
  const tokens = state.q.match(/(?:[^\s"]+|"(?:\\.|[^"\\])*")+/g) || [];
  const current = tokens.includes(term);
  const rest = tokens.filter(token => !token.toLowerCase().startsWith(key + ':'));
  if (!current) rest.push(term);
  runSearch(rest.join(' '));
}

$('#raw').onclick = () => filter('raw:true');
$('#search-form').onsubmit = e => { e.preventDefault(); runSearch(search.value); search.blur(); };
search.oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => runSearch(search.value), 230);
};

function facetButton(name, icon, number, active, action) {
  const button = document.createElement('button');
  if (icon) button.innerHTML = `<svg><use href="#i-${icon}"/></svg>`;
  const label = document.createElement('span');
  label.textContent = name;
  button.title = name;
  button.append(label);
  if (number != null) {
    const count = document.createElement('small');
    count.textContent = fmt(number);
    button.append(count);
  }
  button.setAttribute('aria-pressed', active);
  button.onclick = action;
  return button;
}

function group(title) {
  const details = document.createElement('details');
  details.open = true;
  const summary = document.createElement('summary');
  summary.textContent = title;
  details.append(summary);
  $('#facets').append(details);
  return details;
}

function facetList(title, key, icon) {
  const section = group(title);
  const hint = document.createElement('small');
  hint.textContent = 'No ' + title.toLowerCase();
  let values = [], limit = 30;
  const more = facetButton('Show more', '', null, false, () => {
    limit += 30;
    render(values);
  });
  section.append(hint, more);
  const buttons = new Map();
  function render(items) {
    values = items;
    const focused = document.activeElement;
    const hadFocus = section.contains(focused);
    hint.hidden = items.length > 0;
    more.hidden = items.length <= limit;
    const visible = items.slice(0, limit);
    const names = new Set(visible.map(item => item.name));
    for (const [name, button] of buttons) {
      if (!names.has(name)) {
        button.remove();
        buttons.delete(name);
      }
    }
    let previous = hint;
    for (const { name, count } of visible) {
      const term = key + ':' + JSON.stringify(name);
      let button = buttons.get(name);
      if (!button) {
        button = facetButton(name, icon, count, false, () => filter(term));
        buttons.set(name, button);
      }
      button.querySelector('small').textContent = fmt(count);
      button.setAttribute('aria-pressed', state.q.includes(term));
      if (button !== previous.nextElementSibling) section.insertBefore(button, previous.nextElementSibling);
      previous = button;
    }
    if (hadFocus && (document.activeElement !== focused || focused.hidden)) {
      const next = focused.isConnected && !focused.hidden ? focused : section.querySelector('summary');
      next.focus({ preventScroll: true });
    }
  }
  return render;
}

// Keep native details, focus and the number of revealed items across updates.
const collectionButtons = collections.map(([label, q, icon], i) => {
  const button = facetButton(label, icon, i < 3 ? 0 : null, false, () => runSearch(q));
  $('#collections').append(button);
  return button;
});
const ratingGroup = group('Rating'), colorGroup = group('Color label');
const ratings = [];
for (let i = 5; i >= 0; i--) {
  const button = facetButton(i ? '★'.repeat(i) : 'Unrated', '', 0, false, () => filter('stars:' + i));
  if (i) button.className = 'stars';
  ratings[i] = button;
  ratingGroup.append(button);
}
const colors = document.createElement('div');
colors.className = 'color_label';
colorGroup.append(colors);
for (const color of ['None', 'Red', 'Yellow', 'Green', 'Blue', 'Purple']) {
  const button = document.createElement('button');
  button.title = color;
  button.setAttribute('aria-label', color);
  button.dataset.color = color;
  button.innerHTML = '<i></i>';
  button.onclick = () => filter('color:' + color.toLowerCase());
  colors.append(button);
}
const lists = {
  albums: facetList('Albums', 'album', 'folder'), tags: facetList('Tags', 'tag', 'tag'),
  cameras: facetList('Cameras', 'camera', 'camera'), lenses: facetList('Lenses', 'lens', 'lens'),
};

let facetRequest;
async function facets() {
  if (!state.epoch) return;
  if (facetRequest?.q === state.q) {
    facetRequest.dirty = true;
    return;
  }
  facetRequest?.controller.abort();
  const request = facetRequest = { q: state.q, controller: new AbortController() };
  const { signal } = request.controller;
  try {
    const [all, current] = await Promise.all([
      fetchFacets('', signal), state.q && fetchFacets(state.q, signal),
    ]);
    if (signal.aborted) return;
    const data = current || all;
    const numbers = [all.total, all.flags.pick, all.flags.reject];
    collectionButtons.forEach((button, i) => {
      if (i < numbers.length) button.querySelector('small').textContent = fmt(numbers[i]);
      button.setAttribute('aria-pressed', state.q === collections[i][1]);
    });
    const terms = new Set(state.q.split(/\s+/));
    ratings.forEach((button, i) => {
      button.querySelector('small').textContent = fmt(data.ratings[i]);
      button.setAttribute('aria-pressed', terms.has('stars:' + i));
      if (i) button.setAttribute('aria-label', `${i} stars, ${data.ratings[i]} photos`);
    });
    for (const button of colors.children) {
      button.setAttribute('aria-pressed', terms.has('color:' + button.dataset.color.toLowerCase()));
    }
    for (const [key, render] of Object.entries(lists)) render(data[key]);
  } catch (reason) {
    if (!signal.aborted && reason.status !== 400) error(reason, facets);
  } finally {
    if (facetRequest === request) {
      facetRequest = null;
      if (request.dirty) facets();
    }
  }
}

function targets(id = grid.selectedId) {
  if (!loupe.open) {
    if (grid.rangeRequest) return [];
    if (grid.marked.size) return [...grid.marked];
    if (grid.detached || grid.invalid.has(id)) return [];
  }
  return id ? [id] : [];
}

function edit(id, name, value) {
  if (!id || !state.epoch) return;
  if (name.endsWith('Recipe') && loupe.record?.meta.id === id) {
    const next = name === 'ResetRecipe' ? defaultRecipe() : value;
    if (JSON.stringify(loupe.record.state.recipe) === JSON.stringify(next)) return;
    history.remember(id, loupe.record.state.recipe);
  }
  editMany(targets(id), name, value);
}

function editMany(ids, name, value) {
  if (!ids.length || !state.epoch) return;
  outbox.addMany(ids, name, value);
  grid.membershipChanged(ids, name);
  if (summaryFields[name]) grid.patchMany(new Set(ids), { [summaryFields[name]]: value });
  if (loupe.record && ids.includes(loupe.id)) {
    apply(loupe.record.state, name, value);
    loupe.update();
  }
}

async function recipeFor(id) {
  if (loupe.record?.meta.id === id) return loupe.record.state.recipe;
  const pending = outbox.pending(id).findLast(op => kindOf(op).endsWith('Recipe'));
  if (pending) return pending.kind.SetRecipe?.[0] ?? defaultRecipe();
  const record = await fetchPhoto(id);
  overlay(record.state, id);
  return record.state.recipe;
}

async function undo(redo) {
  if (loupe.crop || loupe.develop.dragging) return;
  const id = loupe.open ? loupe.id : grid.selectedId, box = outbox;
  if (!id) return;
  try {
    const current = await recipeFor(id);
    if (box !== outbox) return;
    const recipe = history.step(id, current, redo);
    if (!recipe) return notify(redo ? 'Nothing to redo' : 'Nothing to undo');
    if (loupe.id === id) loupe.develop.preview(id, recipe, true);
    editMany([id], 'SetRecipe', recipe);
  } catch (reason) { error(reason); }
}

async function copyRecipe() {
  const id = loupe.open ? loupe.id : grid.selectedId;
  if (!id) return;
  if (loupe.record) return $('#copy').click();
  try {
    loupe.develop.clipboard = structuredClone(await recipeFor(id));
    $('#paste').disabled = false;
    notify('Recipe copied');
  } catch (reason) { error(reason); }
}

let pasting = false;
async function pasteRecipe() {
  const recipe = loupe.develop.clipboard;
  if (!recipe) return notify('Copy a recipe first');
  if (loupe.record) return $('#paste').click();
  if (pasting) return;
  const ids = targets(), box = outbox;
  pasting = true;
  try {
    // Fetch previous recipes only for edited photos. Limit concurrent reads even
    // when all cached pages are selected.
    const previous = new Map(), selection = new Set(ids), neutral = defaultRecipe();
    for (const { items } of grid.pages.values()) {
      for (const p of items) {
        if (selection.has(p.id) && !p.recipe_rev && !history.entries.has(p.id) && !outbox.pending(p.id).length) {
          previous.set(p.id, neutral);
        }
      }
    }
    const missing = ids.filter(id => !previous.has(id));
    for (let i = 0; i < missing.length; i += 6) {
      await Promise.all(missing.slice(i, i + 6).map(async id => previous.set(id, await recipeFor(id))));
      if (box !== outbox) return;
    }
    for (const id of ids) history.remember(id, previous.get(id));
    editMany(ids, 'SetRecipe', recipe);
    notify('Recipe pasted to ' + fmt(ids.length));
  } catch (reason) { error(reason); }
  finally { pasting = false; }
}

const batch = $('#batch');
$('#batch-actions').onclick = () => {
  $('#batch-title').textContent = fmt(grid.marked.size) + ' selected';
  $('#batch-trash').textContent = isTrash() ? 'Restore' : 'Trash';
  $('#batch-paste').disabled = !loupe.develop.clipboard;
  batch.showModal();
};
batch.querySelector('form').onsubmit = e => {
  e.preventDefault();
  const input = batch.querySelector('input');
  if (!input.value.trim()) return;
  editMany(targets(), batch.querySelector('select').value, input.value.trim());
  input.value = '';
  batch.close();
};
$('#batch-paste').onclick = () => { batch.close(); pasteRecipe(); };
$('#batch-trash').onclick = () => { batch.close(); trash(grid.selectedId, !isTrash()); };
function isTrash() { return /(?:^|\s)deleted:(?:true|only)(?:\s|$)/i.test(state.q); }


function writeStatus(box) {
  $('#status').textContent = box.failed.size ? 'Unsaved edits' : box.queues.size ? 'Saving…' : '';
  $('#write-retry').hidden = !box.failed.size;
  $('#write-retry span').textContent = box.memoryOnly
    ? 'Edits not saved. Keep this tab open to retry.' : 'Edits not saved. Waiting to retry.';
}
$('#write-retry button').onclick = () => outbox.flush();

function settled(op, result) {
  if (result.status === 'rejected') notify(result.error || 'Edit rejected');
  if (result.status === 'superseded') notify('A newer edit took precedence');
  if (loupe.id === op.photo_id && !outbox.pending(loupe.id).length) loupe.reload();
  invalidate(op.photo_id, kindOf(op));
}

function trash(id, deleted = true) {
  if (!id || loupe.crop) return;
  const known = loupe.record?.meta.id === id ? loupe.record.state.deleted : grid.selected?.deleted;
  if (deleted && (known ?? /(?:^|\s)deleted:(?:true|only)(?:\s|$)/i.test(state.q))) return;
  const ids = targets(id);
  editMany(ids, 'SetDeleted', deleted);
  if (!loupe.open && grid.marked.size) grid.clearMarks();
  notify(deleted ? 'Photo moved to trash' : 'Photo restored',
    () => editMany(ids, 'SetDeleted', !deleted), 'Undo');
}

let dirty = new Set(), dirtyThrough = 0, reorder = false, refreshTimer, facetTimer;
function invalidate(id, kind, seq = Infinity) {
  grid.membershipChanged([id], kind);
  dirtyThrough = Math.max(dirtyThrough, seq);
  if (kind === 'SetDeleted' || kind === 'UpsertPhoto' || kind === 'CreateVirtualCopy' || state.q ||
      (kind === 'SetRating' && state.sort === 'rating_desc')) reorder = true;
  if (!reorder) dirty.add(id);
  // Bound coalescing even if imports stream continuously.
  refreshTimer ??= setTimeout(() => {
    refreshTimer = null;
    grid.refresh(reorder ? null : dirty, dirtyThrough);
    dirtyThrough = 0;
    dirty.clear();
    reorder = false;
  }, 85);
  facetTimer ??= setTimeout(() => { facetTimer = null; facets(); }, 240);
}

function connection() {
  const el = $('#connection');
  el.textContent = state.connected ? 'Live · seq #' + fmt(state.cursor) : 'Reconnecting…';
  el.classList.toggle('live', state.connected);
}

// A grid snapshot already includes the entire history. Probe the log head
// once, then subscribe so "connected" covers changes during the probe.
let starting = false, syncRequest, syncRetry, streamOpen = false, unsubscribe, retryWrites = false;
async function start() {
  if (starting) return;
  starting = true;
  clearTimeout(syncRetry);
  try {
    const { epoch, seq } = await fetchSync(0, null, undefined, 1);
    state.epoch = epoch;
    state.cursor = state.head = seq;
    outbox = new Outbox(epoch, { status: writeStatus, settled });
    $('#empty').hidden = true;
    grid.search(state.q, state.sort);
    facets();
    outbox.flush();
    unsubscribe = subscribeEvents(onEvent, () => {
      streamOpen = state.connected = false;
      connection();
    });
  } catch (reason) {
    empty('Can’t connect to the catalog', reason.message, 'Try again', start);
    syncRetry = setTimeout(start, 2000);
  } finally {
    starting = false;
  }
}

function reset() {
  unsubscribe();
  syncRequest?.abort();
  syncRequest = null;
  streamOpen = state.connected = retryWrites = false;
  connection();
  outbox.close();
  history.clear();
  back();
  state.epoch = firstSnapshot = null;
  clearTimeout(refreshTimer);
  clearTimeout(facetTimer);
  refreshTimer = facetTimer = null;
  dirty.clear();
  dirtyThrough = 0;
  reorder = false;
  facetRequest?.controller.abort();
  facetRequest = null;
  $('#undo').hidden = $('#toast').hidden = $('#write-retry').hidden = true;
  grid.reset();
  start();
}

function onEvent(seq, type) {
  streamOpen = true;
  if (type === 'connected') {
    if (seq < state.cursor) return reset();
    grid.retryThumbs();
    // If the head advanced, check the epoch before replaying offline edits.
    if (seq === state.cursor) outbox.flush();
    else retryWrites = true;
  }
  state.head = Math.max(state.head, seq);
  drain();
}

async function drain() {
  if (syncRequest || firstSnapshot == null) return;
  const request = syncRequest = new AbortController();
  clearTimeout(syncRetry);
  try {
    while (state.cursor < state.head) {
      const page = await fetchSync(state.cursor, state.epoch, request.signal);
      if (request.signal.aborted) return;
      if (page.reset_required) return reset();
      if (retryWrites) {
        retryWrites = false;
        outbox.flush();
      }
      // The envelope seq is the head, not necessarily the last op on this page.
      if (!page.ops.length) throw new Error('Missing sync page');
      let refreshPhoto = false;
      for (const op of page.ops) {
        if (op.seq > firstSnapshot) {
          invalidate(op.photo_id, kindOf(op), op.seq);
          if (op.photo_id === loupe.id && !outbox.pending(op.photo_id).length) refreshPhoto = true;
        }
        state.cursor = op.seq;
      }
      if (refreshPhoto) loupe.reload();
      if (page.has_more) state.head = Math.max(state.head, page.seq);
    }
    state.connected = streamOpen;
    connection();
  } catch {
    if (request.signal.aborted) return;
    state.connected = false;
    connection();
    syncRetry = setTimeout(drain, 2000);
  } finally {
    if (syncRequest === request) syncRequest = null;
  }
}

function showImport() {
  if (!dialog.open) dialog.showModal();
}
for (const button of document.querySelectorAll('[data-import]')) button.onclick = showImport;
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close();
$('#help').onclick = () => $('#shortcuts').showModal();

const progress = dialog.querySelector('progress');
const report = $('#report');
let importing = false;
async function importingPhotos(task) {
  if (importing) return;
  importing = true;
  showImport();
  for (const input of dialog.querySelectorAll('input, #drop, #folder button')) input.disabled = true;
  progress.hidden = false;
  progress.removeAttribute('value');
  report.textContent = 'Importing photos…';
  try {
    report.textContent = await task();
  } catch (reason) {
    report.textContent = reason.message;
  } finally {
    for (const input of dialog.querySelectorAll('input, #drop, #folder button')) input.disabled = false;
    importing = false;
    progress.hidden = true;
    if (!dialog.open) notify(report.textContent);
    grid.refresh();
    facets();
  }
}

$('#folder').onsubmit = event => {
  event.preventDefault();
  const path = $('#path').value.trim();
  if (!path) return;
  importingPhotos(async () => {
    const result = await importFolder(path, $('#recursive').checked);
    return [`${result.added} added · ${result.skipped} skipped · ${result.ignored} ignored · ${result.failed} failed`,
      ...result.errors.slice(0, 3)].join('\n');
  });
};

function upload(files) {
  if (!files.length) return;
  importingPhotos(async () => {
    const errors = [];
    progress.max = files.reduce((sum, file) => sum + file.size, 0) || 1;
    let done = 0;
    for (const [i, file] of files.entries()) {
      report.textContent = `${i + 1} / ${files.length} · ${file.name}`;
      try {
        await uploadFile(file, bytes => { progress.value = done + bytes; });
      } catch (reason) {
        errors.push(file.name + ' · ' + reason.message);
      }
      done += file.size;
      progress.value = done;
    }
    return [`${files.length - errors.length} uploaded · ${errors.length} failed`, ...errors.slice(0, 3)].join('\n');
  });
}
$('#drop').onclick = () => $('#files').click();
$('#files').onchange = event => {
  upload([...event.target.files]);
  event.target.value = '';
};
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  if (!document.querySelector('dialog[open]')) showImport();
  $('#drop').classList.add('over');
});
document.addEventListener('dragleave', () => $('#drop').classList.remove('over'));
document.addEventListener('drop', event => {
  event.preventDefault();
  $('#drop').classList.remove('over');
  if (!$('#shortcuts').open) upload([...event.dataTransfer.files]);
});

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.altKey || event.isComposing) return;
  const key = event.key.toLowerCase();
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (document.querySelector('dialog[open]')) return; // Native dialog Escape and focus trapping.
  if (target.matches('input[type=range]')) {
    if (key.startsWith('arrow') || ['home', 'end', 'pageup', 'pagedown'].includes(key)) return;
  } else if (target.matches('input, textarea, select, [contenteditable]')) {
    if (key === 'escape') { event.preventDefault(); target.blur(); }
    return;
  }
  if (loupe.crop && (key === 'enter' || key === 'escape')) {
    event.preventDefault();
    loupe.endCrop(key === 'enter');
    return;
  }
  if (loupe.crop && (key.startsWith('arrow') || ['delete','backspace','g','/'].includes(key))) {
    event.preventDefault();
    return;
  }
  if (event.metaKey || event.ctrlKey) {
    const shortcut = key === 'a' && !loupe.open ? () => grid.markAll()
      : key === 'z' || key === 'y' ? () => undo(event.shiftKey || key === 'y')
      : event.shiftKey && key === 'c' ? copyRecipe : event.shiftKey && key === 'v' ? pasteRecipe : null;
    if (shortcut && state.epoch) {
      event.preventDefault();
      if (!loupe.crop && !event.repeat) shortcut();
    }
    return;
  }
  if (target.closest('button,a,summary') && ['enter', ' '].includes(key)) return;
  const id = loupe.open ? loupe.id : grid.selectedId;
  const actions = {
    arrowleft: () => move(-1), arrowright: () => move(1),
    arrowup: () => move(loupe.open ? -1 : -grid.columns),
    arrowdown: () => move(loupe.open ? 1 : grid.columns),
    p: () => edit(id, 'SetFlag', 'Pick'), x: () => edit(id, 'SetFlag', 'Reject'), u: () => edit(id, 'SetFlag', 'None'),
    e: () => open('info'), enter: () => open('info'), ' ': () => open('info'), d: () => open('develop'),
    a: () => { if (event.shiftKey && loupe.open) loupe.auto('tone'); },
    g: back, escape: () => { if (small.matches) sidebar(false); if (loupe.open) back(); else grid.clearMarks(); },
    c: () => { if (!loupe.open) open('develop'); if (loupe.open) loupe.toggleCrop(); },
    f: () => { if (loupe.open) loupe.toggleFilm(); },
    '|': () => { if (loupe.open) loupe.toggleSplit(); },
    '\\': () => { if (loupe.open) event.shiftKey ? loupe.toggleSplit() : loupe.compare(); },
    '/': () => { back(); search.focus(); search.select(); },
    '?': () => $('#shortcuts').showModal(),
    delete: () => trash(id), backspace: () => trash(id),
  };
  let action = actions[key];
  if (/^[0-5]$/.test(key)) action = () => edit(id, 'SetRating', +key);
  if (/^[6-9]$/.test(key)) action = () => edit(id, 'SetColorLabel', ['Red', 'Yellow', 'Green', 'Blue'][+key - 6]);
  if (event.shiftKey && (event.code === 'Digit9' || key === '9')) action = () => edit(id, 'SetColorLabel', 'Purple');
  if (!action) return;
  event.preventDefault();
  if (!event.repeat || key.startsWith('arrow')) action();
});

start();
document.addEventListener('visibilitychange', () => { if (!document.hidden) drain(); });
