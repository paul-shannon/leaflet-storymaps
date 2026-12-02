// Site editor for the storymap: edits data/sites.yaml through tools/editor_server.py.
import {FIELDS, parseYaml, descriptionToHtml} from '../scripts/sites.js';
import {sanitize} from '../scripts/detailView.js';
import {config} from '../scripts/config.js';
import {checkSite, checkFiles, forget, REGION} from './qc.js';

const $ = s => document.querySelector(s);
const t = v => String(v ?? '').trim();
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const ORDER = {error: 0, warning: 1, note: 2};

const state = {
  sites: [],          // working copies; each has a hidden _id
  saved: new Map(),   // _id -> JSON of the last saved version
  savedOrder: '',     // _ids in saved order
  header: '',         // comment block at the top of sites.yaml, kept on save
  mtime: null,
  canSave: false,
  sel: -1,
  checks: new Map(),  // _id -> sync checks
  files: new Map()    // _id -> file checks
};
let nextId = 1;

// ---------- load / save ----------

function adopt(raw) {
  const s = {_id: nextId++};
  for (const f of FIELDS) s[f] = raw?.[f] ?? '';
  s.categories = Array.isArray(raw?.categories) ? raw.categories.map(t)
    : t(raw?.categories).split(';').map(t).filter(Boolean);
  for (const f of ['lat', 'lng']) s[f] = s[f] === '' ? '' : String(s[f]);
  return s;
}

// A working site -> the plain object written to YAML (fixed field order, empty fields dropped).
function toPlain(s) {
  const o = {};
  for (const f of FIELDS) {
    let v = s[f];
    if (f === 'categories') v = v.map(t).filter(Boolean);
    else if (f === 'lat' || f === 'lng') v = t(v) === '' ? '' : Number(v);
    else if (f === 'description') v = String(v ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd()).join('\n').trim();
    else v = t(v);
    if (v === '' || (Array.isArray(v) && !v.length) || Number.isNaN(v)) continue;
    o[f] = v;
  }
  return o;
}
const snapshot = s => JSON.stringify(toPlain(s));

function markSaved() {
  state.saved = new Map(state.sites.map(s => [s._id, snapshot(s)]));
  state.savedOrder = state.sites.map(s => s._id).join(',');
}

function changeCount() {
  let n = 0;
  const ids = new Set(state.sites.map(s => s._id));
  for (const s of state.sites) if (state.saved.get(s._id) !== snapshot(s)) n++;
  for (const id of state.saved.keys()) if (!ids.has(id)) n++;                                   // deleted
  if (!n && state.sites.map(s => s._id).join(',') !== state.savedOrder) n = 1;               // reordered
  return n;
}

async function load() {
  let text, res;
  try {
    res = await fetch('/api/sites', {cache: 'no-store'});
    if (res.ok) { state.canSave = true; state.mtime = res.headers.get('X-Mtime'); }
  } catch (e) { /* fall through */ }
  if (!state.canSave) {
    res = await fetch(`../${config.sitesPath}`, {cache: 'no-store'});
    banner('Read-only: this page was not opened through the editor server, so changes cannot be saved. ' +
           'In the storymap folder run <code>make edit</code> (or <code>python3 tools/editor_server.py</code>) and open the address it prints.');
  }
  if (!res.ok) throw new Error(`Could not read ${config.sitesPath} (HTTP ${res.status})`);
  text = await res.text();
  state.header = (text.match(/^(?:#.*\n|\s*\n)*/) || [''])[0].replace(/\s+$/, '') + '\n\n';
  state.sites = parseYaml(text).map(adopt);
  markSaved();
  loadMedia();
}

async function loadMedia() {
  if (!state.canSave) return;
  try {
    const files = await (await fetch('/api/media', {cache: 'no-store'})).json();
    $('#mediaList').innerHTML = files.map(f => `<option value="${esc(f)}">`).join('');
  } catch (e) { /* the list is only a convenience */ }
}

function toYaml() {
  const body = jsyaml.dump(state.sites.map(toPlain), {lineWidth: -1, noRefs: true, indent: 2})
    .replace(/\n- /g, '\n\n- ');
  return state.header + body;
}

async function save() {
  if (!state.canSave) return;
  runAllChecks();
  const errors = [];
  state.sites.forEach((s, i) => (state.checks.get(s._id) || []).filter(c => c.level === 'error')
    .forEach(c => errors.push({i, msg: `#${i + 1} ${t(s.title) || '(untitled)'}: ${c.msg}`})));
  if (errors.length) {
    await message('Fix these before saving',
      `<p>The map could not show these sites correctly:</p><ul>${errors.map(e => `<li>${esc(e.msg)}</li>`).join('')}</ul>`, {cancel: false});
    select(errors[0].i);
    return;
  }
  const text = toYaml();
  try { parseYaml(text); } catch (e) { return message('Could not save', `<p>${esc(e.message)}</p>`, {cancel: false}); }
  $('#saveBtn').disabled = true;
  try {
    const res = await fetch('/api/sites', {method: 'PUT', body: text,
      headers: {'Content-Type': 'text/yaml; charset=utf-8', 'X-Base-Mtime': state.mtime || ''}});
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    state.mtime = out.mtime;
    markSaved();
    banner(`Saved ${state.sites.length} sites. Reload the storymap to see the changes.` +
           (out.backup ? ` The previous version is in data/backups/${esc(out.backup)}.` : ''), 'ok');
  } catch (e) {
    banner(`Not saved: ${esc(e.message)}`, 'err');
  }
  refreshStatus();
}

// ---------- checks ----------

function runAllChecks() {
  const plain = state.sites.map(s => ({...s}));
  const known = new Set([...state.saved.values()].flatMap(j => JSON.parse(j).categories || []));
  state.sites.forEach((s, i) => state.checks.set(s._id, checkSite(plain[i], i, plain, known)));
}

async function runFileChecks(s) {
  const out = await checkFiles({image: s.image, thumbnail: s.thumbnail});
  state.files.set(s._id, out);
}

const allChecks = s => [...(state.checks.get(s._id) || []), ...(state.files.get(s._id) || [])]
  .sort((a, b) => ORDER[a.level] - ORDER[b.level]);

// ---------- sidebar ----------

function renderList() {
  const q = t($('#search').value).toLowerCase();
  const onlyProblems = $('#onlyProblems').checked;
  const ol = $('#siteList');
  ol.innerHTML = '';
  state.sites.forEach((s, i) => {
    const checks = allChecks(s);
    const nErr = checks.filter(c => c.level === 'error').length;
    const nWarn = checks.filter(c => c.level === 'warning').length;
    const hay = [s.title, s.artist, ...s.categories].join(' ').toLowerCase();
    if (q && !hay.includes(q) && i !== state.sel) return;
    if (onlyProblems && !nErr && !nWarn && i !== state.sel) return;
    const li = document.createElement('li');
    li.setAttribute('aria-selected', String(i === state.sel));
    li.tabIndex = 0;
    const thumb = t(s.thumbnail) || t(s.image);
    const modified = state.saved.get(s._id) !== snapshot(s);
    li.innerHTML = `
      <img src="${thumb ? `../${esc(thumb)}` : ''}" alt="" onerror="this.removeAttribute('src')">
      <div><div class="t"><span class="num">${i + 1}</span>${esc(t(s.title) || '(untitled)')}${modified ? ' <span class="mod" title="Unsaved changes">•</span>' : ''}</div>
           <div class="a">${esc(t(s.artist) || s.categories.join(', '))}</div></div>
      <div class="badges">${nErr ? `<span class="badge error" title="${nErr} error(s)">${nErr}</span>` : ''}${nWarn ? `<span class="badge warning" title="${nWarn} warning(s)">${nWarn}</span>` : ''}</div>`;
    li.addEventListener('click', () => select(i));
    li.addEventListener('keydown', e => { if (e.key === 'Enter') select(i); });
    ol.append(li);
  });
  const artists = [...new Set(state.sites.map(s => t(s.artist)).filter(Boolean))].sort();
  $('#artistList').innerHTML = artists.map(a => `<option value="${esc(a)}">`).join('');
  const cats = [...new Set(state.sites.flatMap(s => s.categories))].sort();
  $('#catList').innerHTML = cats.map(c => `<option value="${esc(c)}">`).join('');
}

function refreshStatus() {
  const n = changeCount();
  const st = $('#status');
  st.textContent = !state.canSave ? 'Read-only' : n ? `${n} unsaved change${n > 1 ? 's' : ''}` : 'All changes saved';
  st.classList.toggle('dirty', n > 0);
  $('#saveBtn').disabled = !state.canSave || !n;
  let e = 0, w = 0;
  state.sites.forEach(s => allChecks(s).forEach(c => { if (c.level === 'error') e++; else if (c.level === 'warning') w++; }));
  const sum = $('#summary');
  sum.hidden = !e && !w;
  sum.innerHTML = [e && `<span style="color:var(--err)">${e} error${e > 1 ? 's' : ''}</span>`,
                   w && `<span style="color:var(--warn)">${w} warning${w > 1 ? 's' : ''}</span>`].filter(Boolean).join(' · ');
  sum.title = 'Show only sites with problems';
}

let listTimer;
function changed({files = false} = {}) {
  const s = state.sites[state.sel];
  runAllChecks();
  renderChecks();
  clearTimeout(listTimer);
  listTimer = setTimeout(renderList, 120);
  refreshStatus();
  if (files && s) runFileChecks(s).then(() => { if (state.sites[state.sel] === s) renderChecks(); renderList(); refreshStatus(); });
}

// ---------- form ----------

const form = $('#form');
const inputs = [...form.querySelectorAll('[name]')];

function select(i) {
  state.sel = i;
  const s = state.sites[i];
  $('#empty').hidden = !!s;
  form.hidden = !s;
  disarmDelete();
  if (!s) { renderList(); return; }
  for (const el of inputs) el.value = s[el.name] ?? '';
  renderChips();
  updateTitle();
  updateImages();
  updatePreview();
  $('#geoResults').hidden = true;
  $('#geoInput').value = '';
  $('#uploadStatus').textContent = '';
  placePin(true);
  renderChecks();
  renderList();
  if (!state.files.has(s._id)) changed({files: true});
  $('#editorPane').scrollTop = 0;
}

function updateTitle() {
  const s = state.sites[state.sel];
  $('#formTitle').textContent = t(s.title) || 'New site';
  $('#upBtn').disabled = state.sel === 0;
  $('#downBtn').disabled = state.sel === state.sites.length - 1;
}

form.addEventListener('input', e => {
  const s = state.sites[state.sel];
  const el = e.target;
  if (!s || !el.name) return;
  s[el.name] = el.value;
  if (el.name === 'title' || el.name === 'artist') { updateTitle(); updatePreview(); }
  if (el.name === 'description') updatePreview();
  if (el.name === 'lat' || el.name === 'lng') placePin(false);
  if (el.name === 'image' || el.name === 'thumbnail') { updateImages(); updatePreview(); }
  changed({files: el.name === 'image' || el.name === 'thumbnail'});
});
form.addEventListener('submit', e => e.preventDefault());

// Pasting "47.56, -122.28" into either coordinate box fills both.
for (const name of ['lat', 'lng']) {
  form.elements[name].addEventListener('paste', e => {
    const text = (e.clipboardData || window.clipboardData).getData('text');
    const m = text.match(/(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/);
    if (!m) return;
    e.preventDefault();
    setLatLng(m[1], m[2]);
  });
}

function setLatLng(lat, lng) {
  const s = state.sites[state.sel];
  s.lat = String(lat); s.lng = String(lng);
  form.elements.lat.value = s.lat; form.elements.lng.value = s.lng;
  placePin(false);
  changed();
}

function renderChecks() {
  const s = state.sites[state.sel];
  if (!s) return;
  const checks = allChecks(s);
  const ul = $('#checks');
  ul.innerHTML = checks.length ? '' : '<li class="allgood">No problems found.</li>';
  for (const c of checks) {
    const li = document.createElement('li');
    li.className = c.level;
    li.textContent = c.msg;
    li.addEventListener('click', () => focusField(c.field));
    ul.append(li);
  }
  form.querySelectorAll('.field[data-field]').forEach(f => {
    const mine = checks.filter(c => c.field === f.dataset.field);
    f.classList.toggle('has-error', mine.some(c => c.level === 'error'));
    f.classList.toggle('has-warning', !mine.some(c => c.level === 'error') && mine.some(c => c.level === 'warning'));
  });
}

function focusField(field) {
  const el = field === 'categories' ? $('#catInput') : form.elements[field];
  el?.scrollIntoView({block: 'center', behavior: 'smooth'});
  el?.focus({preventScroll: true});
}

// ---------- categories ----------

function renderChips() {
  const s = state.sites[state.sel];
  const box = $('#chips');
  box.querySelectorAll('.chip').forEach(c => c.remove());
  s.categories.forEach((c, k) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `${esc(c)}<button type="button" aria-label="Remove ${esc(c)}">×</button>`;
    chip.querySelector('button').addEventListener('click', () => { s.categories.splice(k, 1); renderChips(); changed(); });
    box.insertBefore(chip, $('#catInput'));
  });
}

function addCategory() {
  const input = $('#catInput');
  const s = state.sites[state.sel];
  const parts = input.value.split(/[;,]/).map(t).filter(Boolean);
  if (!parts.length) return;
  const existing = [...new Set(state.sites.flatMap(x => x.categories))];
  for (let c of parts) {
    c = existing.find(x => x.toLowerCase() === c.toLowerCase()) || c;      // reuse the existing spelling
    if (!s.categories.some(x => x.toLowerCase() === c.toLowerCase())) s.categories.push(c);
  }
  input.value = '';
  renderChips();
  changed();
}
$('#catInput').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ',' || e.key === ';') { e.preventDefault(); addCategory(); }
  if (e.key === 'Backspace' && !e.target.value) {
    const s = state.sites[state.sel];
    if (s.categories.length) { s.categories.pop(); renderChips(); changed(); }
  }
});
$('#catInput').addEventListener('change', addCategory);   // picking from the suggestion list
$('#catInput').addEventListener('blur', addCategory);

// ---------- map ----------

const map = L.map('miniMap', {scrollWheelZoom: false}).setView(config.mapCenter, config.mapZoom);
L.tileLayer(config.tileUrl, {maxZoom: 19, attribution: config.tileAttribution}).addTo(map);
const others = L.layerGroup().addTo(map);
const pin = L.marker(config.mapCenter, {draggable: true, autoPan: true});
pin.on('dragend', () => { const p = pin.getLatLng(); setLatLng(p.lat.toFixed(6), p.lng.toFixed(6)); });
map.on('click', e => setLatLng(e.latlng.lat.toFixed(6), e.latlng.lng.toFixed(6)));
map.on('focus', () => map.scrollWheelZoom.enable());
map.on('blur', () => map.scrollWheelZoom.disable());

function placePin(recenter) {
  const s = state.sites[state.sel];
  map.invalidateSize();
  others.clearLayers();
  state.sites.forEach((o, j) => {
    if (j === state.sel || !Number.isFinite(parseFloat(o.lat)) || !Number.isFinite(parseFloat(o.lng))) return;
    L.marker([+o.lat, +o.lng], {icon: L.divIcon({className: 'other-dot', iconSize: [12, 12]}), keyboard: false})
      .bindTooltip(t(o.title)).on('click', () => select(j)).addTo(others);
  });
  const lat = parseFloat(s.lat), lng = parseFloat(s.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    pin.setLatLng([lat, lng]).addTo(map);
    if (recenter) map.setView([lat, lng], Math.max(map.getZoom(), 14));
    else if (!map.getBounds().contains([lat, lng])) map.panTo([lat, lng]);
  } else {
    pin.remove();
    if (recenter) map.setView(config.mapCenter, config.mapZoom);
  }
}

// Address search: OpenStreetMap's Nominatim service, limited to the region.
async function geocode() {
  const q = t($('#geoInput').value);
  const ul = $('#geoResults');
  if (!q) return;
  ul.hidden = false;
  ul.innerHTML = '<li class="hint" style="padding:6px 10px">Searching…</li>';
  const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
    q, format: 'jsonv2', limit: '5', viewbox: `${REGION.west},${REGION.north},${REGION.east},${REGION.south}`, bounded: '0'});
  try {
    const hits = await (await fetch(url, {headers: {'Accept-Language': 'en'}})).json();
    ul.innerHTML = hits.length ? '' : '<li class="hint" style="padding:6px 10px">No matches. Try a shorter address, or click the map.</li>';
    hits.forEach(h => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = h.display_name;
      b.addEventListener('click', () => {
        setLatLng((+h.lat).toFixed(6), (+h.lon).toFixed(6));
        map.setView([+h.lat, +h.lon], 17);
        ul.hidden = true;
      });
      li.append(b); ul.append(li);
    });
  } catch (e) {
    ul.innerHTML = '<li class="hint" style="padding:6px 10px">Address search is not available right now. Click the map instead.</li>';
  }
}
$('#geoBtn').addEventListener('click', geocode);
$('#geoInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); geocode(); } });

// ---------- images ----------

function showImg(img, path) {
  img.classList.remove('broken');
  if (!path) { img.removeAttribute('src'); return; }
  img.onerror = () => img.classList.add('broken');
  img.src = /^https?:/i.test(path) ? path : `../${path}`;
}

function updateImages() {
  const s = state.sites[state.sel];
  showImg($('#imgPreview'), t(s.image));
  showImg($('#thumbPreview'), t(s.thumbnail) || t(s.image));
}

async function resized(file, max) {
  const bmp = await createImageBitmap(file, {imageOrientation: 'from-image'});
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);   // JPEG has no transparency
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
}

async function uploadAs(blob, base, suffix) {
  for (let n = 1; n < 100; n++) {
    const name = `${base}${n > 1 ? `-${n}` : ''}${suffix}.jpg`;
    const res = await fetch(`/api/upload?name=${encodeURIComponent(name)}`, {method: 'POST', body: blob});
    if (res.status === 409) continue;                      // name taken: never overwrite existing media
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out.path;
  }
  throw new Error('Could not find a free file name');
}

$('#upload').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const status = $('#uploadStatus');
  if (!state.canSave) { status.textContent = 'Uploading needs the editor server (make edit).'; return; }
  const s = state.sites[state.sel];
  const base = (file.name.replace(/\.[^.]+$/, '') || t(s.title) || 'image')
    .normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'image';
  try {
    status.textContent = 'Resizing…';
    const [big, small] = await Promise.all([resized(file, 1600), resized(file, 400)]);
    status.textContent = 'Uploading…';
    const image = await uploadAs(big, base, '');
    const thumbnail = await uploadAs(small, image.replace(/^media\//, '').replace(/\.jpg$/, ''), '-thumb');
    forget(image); forget(thumbnail);
    s.image = image; s.thumbnail = thumbnail;
    form.elements.image.value = image; form.elements.thumbnail.value = thumbnail;
    status.textContent = `Saved ${image} (${(big.size / 1024).toFixed(0)} KB) and ${thumbnail}. Remember to save the site list.`;
    updateImages(); updatePreview(); loadMedia();
    changed({files: true});
  } catch (err) {
    status.textContent = `Upload failed: ${err.message}`;
  }
});

// ---------- description ----------

function updatePreview() {
  const s = state.sites[state.sel];
  const img = $('#pvImg');
  img.hidden = !t(s.image);
  if (t(s.image)) showImg(img, t(s.image));
  $('#pvTitle').textContent = t(s.title) || 'Untitled';
  $('#pvArtist').textContent = t(s.artist) ? `By ${t(s.artist)}` : '';
  $('#pvText').innerHTML = sanitize(descriptionToHtml(s.description));   // same pipeline as the map
}

function wrapSelection(before, after, placeholder) {
  const ta = form.elements.description;
  const [a, b] = [ta.selectionStart, ta.selectionEnd];
  const sel = ta.value.slice(a, b) || placeholder;
  ta.setRangeText(before + sel + after, a, b, 'end');
  ta.setSelectionRange(a + before.length, a + before.length + sel.length);
  ta.focus();
  ta.dispatchEvent(new Event('input', {bubbles: true}));
}

form.querySelectorAll('.toolbar [data-wrap]').forEach(btn => btn.addEventListener('click', () => {
  const tag = btn.dataset.wrap;
  if (tag === 'blockquote') wrapSelection('\n\n<blockquote>', '</blockquote>\n\n', 'quoted text');
  else wrapSelection(`<${tag}>`, `</${tag}>`, 'text');
}));
form.querySelector('.toolbar [data-link]').addEventListener('click', () => {
  const url = prompt('Link address (https://…)', 'https://');
  if (!url || url === 'https://') return;
  wrapSelection(`<a href="${url.replace(/"/g, '%22')}">`, '</a>', 'link text');
});
form.querySelector('.toolbar [data-list]').addEventListener('click', () => {
  const ta = form.elements.description;
  const lines = (ta.value.slice(ta.selectionStart, ta.selectionEnd) || 'first item\nsecond item').split('\n').filter(l => l.trim());
  wrapSelection('\n\n<ul>\n' + lines.map(l => `<li>${l.trim()}</li>`).join('\n') + '\n</ul>\n\n', '', '');
});

// ---------- add, delete, move, revert ----------

$('#addBtn').addEventListener('click', () => {
  $('#search').value = ''; $('#onlyProblems').checked = false;
  const s = adopt({title: '', categories: []});
  state.sites.push(s);
  runAllChecks();
  select(state.sites.length - 1);
  refreshStatus();
  form.elements.title.focus();
});

function move(delta) {
  const i = state.sel, j = i + delta;
  if (j < 0 || j >= state.sites.length) return;
  [state.sites[i], state.sites[j]] = [state.sites[j], state.sites[i]];
  state.sel = j;
  updateTitle();
  changed();
  renderList();
}
$('#upBtn').addEventListener('click', () => move(-1));
$('#downBtn').addEventListener('click', () => move(1));

let deleteTimer;
function disarmDelete() {
  clearTimeout(deleteTimer);
  const b = $('#deleteBtn');
  b.classList.remove('armed');
  b.textContent = 'Delete site';
}
$('#deleteBtn').addEventListener('click', () => {
  const b = $('#deleteBtn');
  if (!b.classList.contains('armed')) {           // two clicks to delete
    b.classList.add('armed');
    b.textContent = 'Click again to delete';
    deleteTimer = setTimeout(disarmDelete, 4000);
    return;
  }
  const i = state.sel;
  const gone = state.sites.splice(i, 1)[0];
  state.checks.delete(gone._id);
  runAllChecks();
  select(Math.min(i, state.sites.length - 1));
  refreshStatus();
  banner(`Deleted “${esc(t(gone.title) || 'untitled')}”. It is gone from the file only when you save; reload the page instead to get it back.`);
});

$('#revertBtn').addEventListener('click', () => {
  const s = state.sites[state.sel];
  const saved = state.saved.get(s._id);
  if (!saved) {                                   // a new, never-saved site: remove it
    state.sites.splice(state.sel, 1);
    select(Math.min(state.sel, state.sites.length - 1));
  } else {
    const fresh = adopt(JSON.parse(saved));
    fresh._id = s._id;
    state.sites[state.sel] = fresh;
    state.files.delete(s._id);
    select(state.sel);
  }
  changed();
});

// ---------- misc UI ----------

function banner(html, kind = '') {
  const b = $('#banner');
  b.className = `banner ${kind}`;
  b.innerHTML = html;
  b.hidden = false;
}

const dlg = $('#msgDialog');
function message(title, html, {cancel = true} = {}) {
  $('#msgTitle').textContent = title;
  $('#msgBody').innerHTML = html;
  $('#msgCancel').hidden = !cancel;
  dlg.showModal();
  return new Promise(resolve => {
    const done = v => { dlg.close(); resolve(v); };
    $('#msgOk').onclick = () => done(true);
    $('#msgCancel').onclick = () => done(false);
    dlg.oncancel = () => resolve(false);
  });
}

$('#saveBtn').addEventListener('click', save);
$('#search').addEventListener('input', renderList);
$('#onlyProblems').addEventListener('change', renderList);
$('#summary').addEventListener('click', () => { $('#onlyProblems').checked = true; renderList(); });
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!$('#saveBtn').disabled) save(); }
});
window.addEventListener('beforeunload', e => { if (changeCount()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- start ----------

try {
  await load();
  runAllChecks();
  renderList();
  refreshStatus();
  if (state.sites.length) select(0);
  // File checks for every site, so the list badges include missing or heavy images.
  for (const s of state.sites) await runFileChecks(s);
  renderList(); refreshStatus(); renderChecks();
} catch (e) {
  banner(`Could not load the sites: ${esc(e.message)}`, 'err');
}
