// Quote-aware tokens keep phrases (including escaped quotes) intact when
// replacing one facet. Treat stars and rating as the same filter.
export function terms(query) {
  const tokens = [];
  let word = '', quoted = false, escaped = false;
  for (const c of query) {
    if (!quoted && /[ \t\r\n]/.test(c)) {
      if (word) tokens.push(word);
      word = '';
      continue;
    }
    word += c;
    if (escaped) escaped = false;
    else if (quoted && c === '\\') escaped = true;
    else if (c === '"') quoted = !quoted;
  }
  // Finish a phrase before appending a filter. Preserve a trailing literal
  // backslash by escaping it so it cannot consume the closing quote.
  if (quoted) word += escaped ? '\\"' : '"';
  if (word) tokens.push(word);
  return tokens;
}

export const normalize = token => token.toLowerCase().replace(/^rating:/, 'stars:');

export function toggleFilter(query, term) {
  const tokens = terms(query);
  const key = normalize(term).split(':')[0] + ':';
  const rest = tokens.filter(token => !normalize(token).startsWith(key));
  if (!tokens.some(token => normalize(token) === normalize(term))) rest.push(term);
  return rest.join(' ');
}

export function quickFilters(filter) {
  const root = document.querySelector('#filters');
  const filters = new Map();
  function add(parent, label, term, title = label) {
    const button = document.createElement('button');
    button.title = title;
    button.setAttribute('aria-label', title);
    button.dataset.filter = term;
    button.textContent = label;
    button.onclick = () => filter(term);
    filters.set(term, button);
    parent.append(button);
    return button;
  }
  function group(name) {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', name);
    root.append(group);
    return group;
  }
  const stars = group('Minimum stars');
  for (let i = 1; i <= 5; i++) add(stars, '≥' + i + '★', 'stars:>=' + i, 'At least ' + i + (i === 1 ? ' star' : ' stars'));
  const flags = group('Flag');
  for (const flag of ['Pick', 'Unflagged', 'Reject']) add(flags, flag, 'flag:' + (flag === 'Unflagged' ? 'none' : flag.toLowerCase()));
  const colors = group('Color label');
  colors.className = 'color_label';
  for (const color of ['Red', 'Yellow', 'Green', 'Blue', 'Purple']) {
    const button = add(colors, '', 'color:' + color.toLowerCase(), color);
    button.dataset.color = color;
    button.append(document.createElement('i'));
  }
  const other = group('Development');
  add(other, 'Edited', 'edited:true');
  add(other, 'Virtual Copies', 'virtual:true');
  return q => {
    const active = new Set(terms(q).map(normalize));
    for (const [term, button] of filters) button.setAttribute('aria-pressed', active.has(term));
  };
}

export function libraryGroups({ group, facetButton, filter, search, remove }) {
  const albums = group('Smart Albums'), dates = group('Capture date');
  albums.id = 'smart-albums';
  dates.id = 'dates';
  const rows = new Map(), years = new Map();
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long' });
  const hint = document.createElement('small');
  hint.textContent = 'Use Save Search to add an album';
  albums.append(hint);

  function smartAlbums(items, q) {
    hint.hidden = items.length > 0;
    const names = new Set(items.map(item => item.name));
    for (const [name, row] of rows) {
      if (!names.has(name)) { row.remove(); rows.delete(name); }
    }
    let previous = hint;
    for (const { name, query } of items) {
      let row = rows.get(name);
      if (!row) {
        row = document.createElement('div');
        const apply = facetButton(name, 'search', null, false);
        const del = document.createElement('button');
        del.title = 'Delete ' + name;
        del.setAttribute('aria-label', del.title);
        del.textContent = '×';
        row.append(apply, del);
        rows.set(name, row);
      }
      row.lastChild.onclick = () => remove(name, query);
      row.firstChild.title = query;
      row.firstChild.onclick = () => search(query);
      row.firstChild.setAttribute('aria-pressed', q === query);
      if (row !== previous.nextElementSibling) previous.after(row);
      previous = row;
    }
  }

  function dateTree(items, q) {
    const active = new Set(terms(q).map(normalize));
    const grouped = new Map();
    for (const item of items) {
      if (!/^\d{4}-\d\d$/.test(item.name)) continue;
      const year = item.name.slice(0, 4);
      if (!grouped.has(year)) grouped.set(year, []);
      grouped.get(year).push(item);
    }
    dates.hidden = !grouped.size;
    for (const [year, section] of years) {
      if (!grouped.has(year)) { section.remove(); years.delete(year); }
    }
    let previous = dates.firstElementChild;
    for (const [year, months] of grouped) {
      let section = years.get(year);
      if (!section) {
        section = document.createElement('details');
        const summary = document.createElement('summary');
        const button = facetButton(year, '', 0, false, e => {
          e.preventDefault();
          section.open = true;
          filter('date:' + year);
        });
        summary.append(button);
        section.append(summary);
        years.set(year, section);
      }
      if (section !== previous.nextElementSibling) previous.after(section);
      previous = section;
      const button = section.querySelector('summary button');
      button.querySelector('small').textContent = months.reduce((n, item) => n + item.count, 0).toLocaleString();
      button.setAttribute('aria-pressed', active.has('date:' + year));
      let index = 1;
      for (const { name, count } of months) {
        const term = 'date:' + name;
        let month = section.children[index++];
        if (!month) {
          month = facetButton('', '', 0, false);
          section.append(month);
        }
        month.title = term;
        month.querySelector('span').textContent = monthFormat.format(new Date(2000, Number(name.slice(5)) - 1, 1));
        month.querySelector('small').textContent = count.toLocaleString();
        month.setAttribute('aria-pressed', active.has(term));
        month.onclick = () => filter(term);
      }
      while (section.children.length > index) section.lastChild.remove();
    }
  }
  return (all, q) => {
    smartAlbums(all.smart_albums, q);
    dateTree(all.dates, q);
  };
}
