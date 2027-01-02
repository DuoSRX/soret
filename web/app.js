import { compareDialog } from './compare.js';
import { exportDialog } from './export.js';
import { shiftCapture } from './dates.js';
import { libraryGroups, quickFilters, terms, toggleFilter } from './filters.js';
import { autoStack, CATALOG_OP_ID, photoId, fetchPhoto, fetchPhotos, fetchFacets, fetchSync, importFolder, subscribeEvents, uploadFile } from './api.js';
import { applySettings, History, modules } from './darkroom.js';
import { defaultRecipe } from './develop.js';
import { kindOf, Outbox } from './outbox.js';
import { PhotoGrid } from './grid.js';
import { culling, cullingShortcut, Loupe } from './loupe.js';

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

const summaryFields = { SetTitle: 'title', SetCaption: 'caption', SetCapturedAt: 'captured_at',
  SetStack: 'stack_id', SetStackCover: 'stack_cover', SetRating: 'rating', SetFlag: 'flag', SetColorLabel: 'color_label', SetDeleted: 'deleted' };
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
  expand: id => {
    if (!stackTerm(state.q)) state.previousQuery = state.q;
    const includeDeleted = terms(state.q).some(term => /^deleted:(only|true|all)$/i.test(term));
    runSearch('stack:' + id + (includeDeleted ? ' deleted:all' : ''));
  },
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
const waitForEdits = (ids, signal) => outbox.saved(ids, signal);
const exportCurrent = exportDialog(waitForEdits);
const compare = compareDialog({ edit: editMany, overlay, waitForEdits });
const loupe = new Loupe({
  settings, exportCurrent,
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
  const multiple = grid.marked.size >= 2;
  $('#stack-selected').hidden = $('#batch-export').hidden = !multiple;
  $('#grid-copy').hidden = multiple;
  $('#grid-copy').disabled = grid.detached || isTrash() || !!photo?.deleted;
  $('#make-cover').disabled = !photo?.stack_id || grid.detached;
  $('#unstack').disabled = !photo?.stack_id || grid.detached;
  $('#grid-compare').disabled = !photo || grid.total < 2 || grid.marked.size > 2;
  $('#loupe-compare').disabled = !photo || grid.total < 2 || !!loupe.crop;
  if (loupe.open) loupe.show(photo, grid.index, grid.total, grid.detached);
  if (!photo) return;
  $('.selection-title strong').textContent = [photo.filename, photo.copy_label].filter(Boolean).join(' · ');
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
const drawFilters = quickFilters(filter);
const stackTerm = q => terms(q).find(term => /^stack:.+/i.test(term));
function loadGrid() {
  grid.search(state.q, state.sort, state.collapse && !stackTerm(state.q));
}

function runSearch(query) {
  clearTimeout(searchTimer);
  back();
  if (small.matches) sidebar(false);
  // Leave the caret and trailing space alone while composing another term.
  if (search.value !== query) search.value = query;
  state.q = query.trim();
  drawFilters(state.q);
  const expanded = !!stackTerm(state.q);
  $('#stack-banner').hidden = !expanded;
  $('#collapse-stacks').disabled = expanded;
  $('#collapse-stacks').setAttribute('aria-pressed', !!state.collapse && !expanded);
  if (!expanded) state.previousQuery = null;
  $('#heading').textContent = collections.find(([, q]) => q === state.q)?.[0]
    || (state.q.startsWith('similar:') ? 'Similar photos' : 'Search results');
  $('#count').textContent = '';
  $('#raw').setAttribute('aria-pressed', terms(state.q).some(term => /^raw:true$/i.test(term)));
  $('#empty').hidden = true;
  if (!state.epoch) return; // The initial sync probe will load the current query.
  loadGrid();
  facets();
}

function filter(term) {
  runSearch(toggleFilter(search.value, term));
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
const drawLibrary = libraryGroups({
  group, facetButton, filter, search: runSearch,
  remove(name, query) {
    outbox.add(CATALOG_OP_ID, 'DeleteSmartAlbum', name);
    notify('Removed ' + name, () => outbox.add(CATALOG_OP_ID, 'SaveSmartAlbum', { name, query }), 'Undo');
  },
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
    drawLibrary(all, state.q);
    const active = new Set(terms(state.q));
    ratings.forEach((button, i) => {
      button.querySelector('small').textContent = fmt(data.ratings[i]);
      button.setAttribute('aria-pressed', active.has('stars:' + i));
      if (i) button.setAttribute('aria-label', `${i} stars, ${data.ratings[i]} photos`);
    });
    for (const button of colors.children) {
      button.setAttribute('aria-pressed', active.has('color:' + button.dataset.color.toLowerCase()));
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

function editMany(ids, name, value, after) {
  if (!ids.length || !state.epoch) return;
  outbox.addMany(ids, name, value, after);
  grid.membershipChanged(ids, name);
  if (summaryFields[name]) grid.patchMany(new Set(ids), { [summaryFields[name]]: value });
  if (loupe.record && ids.includes(loupe.id)) {
    apply(loupe.record.state, name, value instanceof Map ? value.get(loupe.id) : value);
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

function settings(mode) {
  if (mode === 'quick-copy') return copyRecipe();
  if (mode === 'quick-paste') return pasteRecipe();
  const copy = mode === 'copy', develop = loupe.develop;
  if (!copy && !develop.clipboard) return notify('Copy settings first');
  const dialog = $('#settings'), form = dialog.querySelector('form');
  const action = copy ? 'Copy' : 'Paste';
  $('#settings-title').textContent = action + ' Settings';
  $('#settings-apply').textContent = action;
  $('#modules').replaceChildren();
  const inputs = Object.entries(modules).map(([key, name]) => {
    const label = document.createElement('label'), input = document.createElement('input');
    label.className = 'check';
    input.type = 'checkbox';
    input.name = key;
    input.disabled = !copy && !!develop.copyMask && !develop.copyMask[key];
    input.checked = !input.disabled && (!['crop', 'spots', 'masks'].includes(key) || (!copy && !!develop.copyMask?.[key]));
    label.append(input, name);
    $('#modules').append(label);
    return input;
  });
  const update = () => { $('#settings-apply').disabled = !inputs.some(input => input.checked); };
  for (const all of [true, false]) {
    $(all ? '#settings-all' : '#settings-none').onclick = () => {
      for (const input of inputs) input.checked = all && !input.disabled;
      update();
    };
  }
  form.onchange = update;
  update();
  form.onsubmit = e => {
    e.preventDefault();
    const mask = Object.fromEntries(inputs.map(input => [input.name, input.checked && !input.disabled]));
    dialog.close();
    if (copy) copyRecipe(mask);
    else pasteRecipe(mask);
  };
  dialog.showModal();
}

async function copyRecipe(mask = null) {
  const id = loupe.open ? loupe.id : grid.selectedId;
  if (!id) return;
  try {
    const box = outbox;
    const recipe = loupe.record?.state.recipe ?? await recipeFor(id);
    if (box !== outbox) return;
    loupe.develop.clipboard = structuredClone(recipe);
    loupe.develop.copyMask = mask;
    $('#paste').disabled = false;
    notify('Recipe copied');
  } catch (reason) { error(reason); }
}

let pasting = false;
async function pasteRecipe(mask = loupe.develop.copyMask) {
  const recipe = loupe.develop.clipboard;
  if (!recipe) return notify('Copy a recipe first');
  if (loupe.record) {
    loupe.develop.recipe = mask ? applySettings(loupe.record.state.recipe, recipe, mask) : structuredClone(recipe);
    return loupe.develop.save();
  }
  if (pasting) return;
  const ids = targets(), box = outbox;
  pasting = true;
  try {
    // Keep at most one page of destination recipes and unsent paste
    // operations in memory, even for a range spanning the whole catalog.
    const neutral = defaultRecipe();
    for (let start = 0; start < ids.length; start += 200) {
      const chunk = ids.slice(start, start + 200);
      const previous = new Map();
      // A zero revision can predate another client's crop. Only a full
      // replacement can skip fetching the recipe used as the merge base.
      if (!mask) {
        const selection = new Set(chunk);
        for (const { items, stale } of grid.pages.values()) {
          if (stale) continue;
          for (const p of items) {
            if (selection.has(p.id) && !p.recipe_rev && !history.entries.has(p.id) && !outbox.pending(p.id).length) {
              previous.set(p.id, neutral);
            }
          }
        }
      }
      const missing = chunk.filter(id => !previous.has(id));
      for (let i = 0; i < missing.length; i += 6) {
        await Promise.all(missing.slice(i, i + 6).map(async id => previous.set(id, await recipeFor(id))));
        if (box !== outbox) return;
      }
      const values = mask ? new Map() : recipe;
      for (const id of chunk) {
        const destination = previous.get(id);
        history.remember(id, destination);
        if (mask) values.set(id, applySettings(destination, recipe, mask));
      }
      editMany(chunk, 'SetRecipe', values);
      if (start + chunk.length < ids.length) await box.saved(chunk);
    }
    notify('Recipe pasted to ' + fmt(ids.length));
  } catch (reason) { error(reason); }
  finally { pasting = false; }
}

const batch = $('#batch');
$('#batch-actions').onclick = () => {
  $('#batch-title').textContent = fmt(grid.marked.size) + ' selected';
  $('#batch-trash').textContent = isTrash() ? 'Restore' : 'Trash';
  $('#batch-settings').disabled = $('#batch-paste').disabled = !loupe.develop.clipboard;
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
$('#batch-settings').onclick = () => { batch.close(); settings('paste'); };
$('#batch-paste').onclick = () => { batch.close(); pasteRecipe(); };
$('#batch-trash').onclick = () => { batch.close(); trash(grid.selectedId, !isTrash()); };
function isTrash() { return terms(state.q).some(term => /^deleted:(true|only)$/i.test(term)); }


function showCompare() {
  if (loupe.crop || grid.rangeRequest || !grid.selectedId || grid.total < 2) return notify('Select two photos to compare');
  if (!loupe.open && grid.marked.size) {
    if (grid.marked.size !== 2) return notify('Select two photos to compare');
    const [left, right] = grid.marked;
    return compare(left, () => right);
  }
  compare(grid.selectedId, signal => grid.adjacent(signal));
}

for (const button of document.querySelectorAll('[data-pair]')) button.onclick = showCompare;
function advance(active) {
  state.advance = active;
  for (const button of document.querySelectorAll('[data-advance]')) {
    button.setAttribute('aria-pressed', active);
    button.onclick = () => {
      advance(!state.advance);
      try { localStorage.setItem('soret.advance', state.advance); } catch {}
    };
  }
}
try { advance(localStorage.getItem('soret.advance') === 'true'); } catch { advance(false); }
drawFilters(state.q);

$('#collapse-stacks').onclick = () => {
  state.collapse = !state.collapse;
  runSearch(search.value);
};
$('#stack-back').onclick = () => runSearch(state.previousQuery ?? terms(state.q).filter(t => t !== stackTerm(state.q)).join(' '));
$('#make-cover').onclick = async () => {
  const photo = grid.selected, box = outbox;
  if (!photo?.stack_id) return;
  try {
    const record = await fetchPhoto(photo.id, box.controller.signal);
    if (box !== outbox || record.state.stack_id !== photo.stack_id) return;
    editMany([photo.id], 'SetStackCover', true, record.state.updated_at_ms);
  } catch (reason) { error(reason); }
};
$('#unstack').onclick = async () => {
  const stack = grid.selected?.stack_id, box = outbox;
  if (!stack) return;
  try {
    // The banner acts on the entire stack, including filtered, off-page
    // and trashed members. Collect all IDs before changing membership.
    const q = 'stack:' + JSON.stringify(stack) + ' deleted:all', ids = new Set();
    for (;;) {
      const { items, total } = await fetchPhotos({ q, offset: ids.size }, box.controller.signal);
      if (box !== outbox) return;
      for (const photo of items) {
        if (photo.stack_id !== stack || ids.has(photo.id)) throw new Error('Stack changed. Please try again.');
        ids.add(photo.id);
      }
      if (ids.size === total) break;
      if (!items.length || ids.size > total) throw new Error('Stack changed. Please try again.');
    }
    editMany([...ids], 'SetStack', null);
  } catch (reason) { error(reason); }
};
$('#stack-selected').onclick = () => {
  const ids = targets();
  if (ids.length < 2) return;
  editMany(ids, 'SetStack', photoId());
  grid.clearMarks();
};
$('#auto-stack').onclick = () => $('#bursts').showModal();
$('#bursts form').onsubmit = async e => {
  e.preventDefault();
  const threshold = $('#threshold').valueAsNumber, button = $('#auto-stack'), box = outbox;
  $('#bursts').close();
  if (!box) return;
  button.disabled = true;
  try {
    await box.saved([...box.queues.keys()]);
    const result = await autoStack(threshold, box.controller.signal);
    if (box !== outbox) return;
    notify(fmt(result.photos_stacked) + ' photos grouped into ' + fmt(result.stacks_created) + ' stacks');
    grid.refresh();
  } catch (reason) { error(reason); }
  finally { button.disabled = false; }
};

function naming(title, label, detail, value, action) {
  const modal = $('#naming'), input = $('#name-input');
  $('#naming-title').textContent = title;
  $('#name-label').textContent = label;
  $('#name-detail').textContent = detail;
  input.value = value;
  $('#name-apply').textContent = value ? 'Create copy' : 'Save';
  modal.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    modal.close();
    action(name);
  };
  modal.showModal();
  input.select();
}
$('#save-search').onclick = () => {
  const query = search.value.trim();
  if (!query || !outbox) return notify('Enter a search or choose a filter first');
  if (query !== state.q) runSearch(query);
  naming('Save Search', 'Smart album name', query, '', name => {
    outbox.add(CATALOG_OP_ID, 'SaveSmartAlbum', { name, query });
  });
};
for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = () => {
    const source_id = loupe.open ? loupe.id : grid.selectedId;
    if (!source_id) return;
    naming('Create Virtual Copy', 'Copy label', grid.selected.filename, 'Copy 1', async copy_label => {
      try {
        const box = outbox;
        await box.saved([source_id]);
        if (box === outbox) box.add(photoId(), 'CreateVirtualCopy', { source_id, copy_label });
      } catch (reason) { error(reason); }
    });
  };
}

let shifting = false;
function shiftDate(ids) {
  if (!ids.length) return;
  if (shifting) return notify('A date shift is already in progress.');
  const modal = $('#shift'), form = modal.querySelector('form');
  form.reset();
  $('#shift-title').textContent = ids.length > 1 ? 'Batch Shift Date/Time' : 'Shift Date/Time';
  $('#shift-detail').textContent = 'Adjust capture time for ' + fmt(ids.length) + (ids.length > 1 ? ' photos' : ' photo');
  form.onsubmit = async e => {
    e.preventDefault();
    const seconds = $('#hours').valueAsNumber * 3600 + $('#minutes').valueAsNumber * 60 + $('#seconds').valueAsNumber;
    modal.close();
    if (!seconds || shifting) return;
    shifting = true;
    const box = outbox, values = new Map();
    try {
      // Resolve the effective timestamp for each target, including pending
      // overrides and resets. Do not retain entire records for a large range.
      for (let i = 0; i < ids.length; i += 6) {
        await Promise.all(ids.slice(i, i + 6).map(async id => {
          const record = await fetchPhoto(id, box.controller.signal);
          overlay(record.state, id);
          const shifted = shiftCapture(record.state.captured_at ?? record.meta.captured_at, seconds);
          if (shifted) values.set(id, shifted);
        }));
        if (box !== outbox) return;
      }
      editMany([...values.keys()], 'SetCapturedAt', values);
      notify('Shifted ' + fmt(values.size) + ' · Skipped ' + fmt(ids.length - values.size));
    } catch (reason) { error(reason); }
    finally { shifting = false; }
  };
  modal.showModal();
}
$('#batch-shift').onclick = () => { batch.close(); shiftDate(targets()); };
$('#shift-date').onclick = () => shiftDate([loupe.id]);
$('#batch-export').onclick = () => {
  const ids = targets();
  if (ids.length > 200) return notify('Select up to 200 photos per ZIP.');
  if (ids.length) exportCurrent(null, null, ids);
};

function writeStatus(box) {
  $('#status').textContent = box.failed.size ? 'Unsaved edits' : box.queues.size ? 'Saving…' : '';
  $('#write-retry').hidden = !box.failed.size;
  $('#write-retry span').textContent = box.memoryOnly
    ? 'Edits not saved. Keep this tab open to retry.' : 'Edits not saved. Waiting to retry.';
}
$('#write-retry button').onclick = () => outbox.flush();

function settled(op, result) {
  if (op.kind.CreateVirtualCopy && result.status === 'applied') {
    notify('Virtual copy created', () => runSearch('virtual:true'), 'View copies');
  }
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
  if (['SetDeleted', 'UpsertPhoto', 'CreateVirtualCopy', 'SetCapturedAt', 'SetStack', 'SetStackCover'].includes(kind) || state.q ||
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
let starting = false, syncRequest, syncRetry, streamOpen = false, unsubscribe, retryWrites = false, seenConnected = false, checkEpoch = false;
async function start() {
  if (starting) return;
  starting = true;
  clearTimeout(syncRetry);
  try {
    const { epoch, seq } = await fetchSync(0, null, undefined, 1);
    state.epoch = epoch;
    state.cursor = state.head = seq;
    seenConnected = checkEpoch = false;
    outbox = new Outbox(epoch, { status: writeStatus, settled, epochChanged: () => reset() }, { pruneStale: true });
    $('#empty').hidden = true;
    loadGrid();
    facets();
    outbox.flush();
    unsubscribe = subscribeEvents(onEvent, () => {
      streamOpen = state.connected = false;
      checkEpoch = true;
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
  if (!state.epoch) return;
  unsubscribe?.();
  unsubscribe = null;
  syncRequest?.abort();
  syncRequest = null;
  clearTimeout(syncRetry);
  streamOpen = state.connected = retryWrites = seenConnected = checkEpoch = false;
  connection();
  for (const modal of document.querySelectorAll('dialog[open]')) modal.close();
  outbox?.close();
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
  $('#status').textContent = '';
  $('#undo').hidden = $('#toast').hidden = $('#write-retry').hidden = true;
  grid.reset();
  start();
}

function onEvent(seq, type) {
  streamOpen = true;
  if (type === 'connected') {
    if (seq < state.cursor) return reset();
    grid.retryThumbs();
    // On reconnect, always verify the catalog epoch before replaying offline
    // edits, even when the replacement catalog happens to have the same seq.
    const reconnected = seenConnected || checkEpoch;
    seenConnected = true;
    if (seq === state.cursor && !reconnected) outbox.flush();
    else {
      retryWrites = true;
      if (seq === state.cursor) checkEpoch = true;
    }
  }
  state.head = Math.max(state.head, seq);
  drain();
}

async function drain() {
  if (syncRequest || firstSnapshot == null || !state.epoch) return;
  const request = syncRequest = new AbortController();
  clearTimeout(syncRetry);
  let probing = false;
  try {
    while (state.cursor < state.head || checkEpoch) {
      probing = checkEpoch;
      checkEpoch = false;
      const page = await fetchSync(state.cursor, state.epoch, request.signal,
        probing && state.cursor >= state.head ? 1 : 500);
      probing = false;
      if (request.signal.aborted) return;
      if (page.reset_required) return reset();
      if (retryWrites && !checkEpoch) {
        retryWrites = false;
        outbox.flush();
      }
      if (page.seq > state.head) state.head = page.seq;
      // The envelope seq is the head, not necessarily the last op on this page.
      if (!page.ops.length) {
        if (state.cursor < state.head) throw new Error('Missing sync page');
        continue;
      }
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
    if (probing) checkEpoch = true;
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
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  if (!document.querySelector('dialog[open]')) showImport();
  $('#drop').classList.add('over');
});
document.addEventListener('dragleave', () => $('#drop').classList.remove('over'));
document.addEventListener('drop', event => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  $('#drop').classList.remove('over');
  const openModal = document.querySelector('dialog[open]');
  if (!openModal || openModal === dialog) upload([...event.dataTransfer.files]);
});

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.altKey || event.isComposing) return;
  const key = event.key.toLowerCase();
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (document.querySelector('dialog[open]')) return; // Native dialog Escape and focus trapping.
  if (target.matches('input[type=range]')) {
    if (key.startsWith('arrow') || ['home', 'end', 'pageup', 'pagedown'].includes(key)) return;
  } else if (target.closest('input, textarea, select, [contenteditable]')) {
    if (key === 'escape') { event.preventDefault(); target.blur(); }
    return;
  }
  if (loupe.picking && key === 'escape') {
    event.preventDefault();
    loupe.eyedropper(false);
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
    loupe.tools.releaseKey();
    const shortcut = key === 'a' && !loupe.open ? () => grid.markAll()
      : key === 'z' || key === 'y' ? () => undo(event.shiftKey || key === 'y')
      : event.shiftKey && key === 'c' ? copyRecipe : event.shiftKey && key === 'v' ? pasteRecipe : null;
    if (shortcut && state.epoch) {
      event.preventDefault();
      if (!loupe.crop && !event.repeat) shortcut();
    }
    return;
  }
  if (key === 'shift') loupe.tools.releaseKey();
  const focusControl = target.closest('button,a,summary');
  if (focusControl && ['enter', ' '].includes(key) && (!loupe.tools.mode || focusControl.matches(':focus-visible'))) return;
  if (loupe.tools.shortcut(key, event.repeat, event.code)) {
    event.preventDefault();
    return;
  }
  const id = loupe.open ? loupe.id : grid.selectedId;
  const actions = {
    arrowleft: () => move(-1), arrowright: () => move(1),
    arrowup: () => move(loupe.open ? -1 : -grid.columns),
    arrowdown: () => move(loupe.open ? 1 : grid.columns),
    e: () => open('info'), enter: () => open('info'), ' ': () => open('info'), d: () => open('develop'),
    a: () => { if (event.shiftKey && loupe.open) loupe.auto('tone'); },
    g: back, escape: () => { if (small.matches) sidebar(false); if (loupe.open) back(); else grid.clearMarks(); },
    q: () => { if (!loupe.open) open('develop'); if (loupe.open) loupe.toggleLocal('spots'); },
    m: () => { if (!loupe.open) open('develop'); if (loupe.open) loupe.toggleLocal('masks'); },
    i: () => { if (loupe.open) $('#overlay-info').click(); },
    w: () => { if (loupe.open) loupe.eyedropper(); },
    j: () => { if (loupe.open) loupe.toggleClipping(); },
    v: () => { if (loupe.record && !loupe.crop && !loupe.develop.dragging) loupe.develop.toggleBW(); },
    c: () => { if (event.shiftKey) return showCompare(); if (!loupe.open) open('develop'); if (loupe.open) loupe.toggleCrop(); },
    f: () => { if (loupe.open) loupe.toggleFilm(); },
    '|': () => { if (loupe.open) loupe.toggleSplit(); },
    '\\': () => { if (loupe.open) event.shiftKey ? loupe.toggleSplit() : loupe.compare(); },
    '/': () => { back(); search.focus(); search.select(); },
    '?': () => $('#shortcuts').showModal(),
    delete: () => trash(id), backspace: () => trash(id),
  };
  const cull = cullingShortcut(key);
  let action = cull ? () => edit(id, ...cull) : actions[key];
  if (/^[6-9]$/.test(key)) action = () => edit(id, 'SetColorLabel', ['Red', 'Yellow', 'Green', 'Blue'][+key - 6]);
  if (event.shiftKey && (event.code === 'Digit9' || key === '9')) action = () => edit(id, 'SetColorLabel', 'Purple');
  if (!action) return;
  event.preventDefault();
  if (!event.repeat || key.startsWith('arrow')) {
    const advance = state.advance && id && cull && targets(id).length === 1;
    action();
    if (advance && grid.index + (grid.detached ? 0 : 1) < grid.total) move(1);
  }
});

start();
document.addEventListener('visibilitychange', () => { if (!document.hidden) drain(); });
