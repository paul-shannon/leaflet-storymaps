// Site editor for the storymap. Saves data/sites.yaml either through tools/editor_server.py
// (make edit, on your own computer) or to the GitHub repository (the published editor).
import {FIELDS, CROPS, parseYaml, descriptionToHtml} from '../scripts/sites.js?v=3';
import {sanitize} from '../scripts/detailView.js';
import {config} from '../scripts/config.js';
import {checkSite, checkFiles, forget, forgetAll, REGION} from './qc.js?v=2';
import {chooseBackend, ConflictError, GITHUB} from './backend.js';

const $ = s => document.querySelector(s);
const t = v => String(v ?? '').trim();
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const ORDER = {error: 0, warning: 1, note: 2};

const state = {
  sites: [],          // working copies; each has a hidden _id
  saved: new Map(),   // _id -> JSON of the last saved version
  savedOrder: '',     // _ids in saved order
  header: '',         // comment block at the top of sites.yaml, kept on save
  backend: null,
  version: null,      // file version we loaded (mtime locally, blob sha on GitHub)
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

const canSave = () => !!state.backend?.canSave;

async function load() {
  const {text, version} = await state.backend.load();
  state.version = version;
  state.header = (text.match(/^(?:#.*\n|\s*\n)*/) || [''])[0].replace(/\s+$/, '') + '\n\n';
  state.sites = parseYaml(text).map(adopt);
  state.files.clear();
  forgetAll();
  markSaved();
  await loadMedia();
}

async function loadMedia() {
  try {
    const files = await state.backend.listMedia();
    $('#mediaList').innerHTML = files.map(f => `<option value="${esc(f)}">`).join('');
  } catch (e) { /* the list is only a convenience */ }
}

function toYaml(plains = state.sites.map(toPlain)) {
  const body = jsyaml.dump(plains, {lineWidth: -1, noRefs: true, indent: 2}).replace(/\n- /g, '\n\n- ');
  return state.header + body;
}

// One-line summary of what changed, used as the commit message.
function describeChanges() {
  const ids = new Set(state.sites.map(s => s._id));
  const parts = [];
  for (const s of state.sites) {
    const base = state.saved.get(s._id);
    if (!base) parts.push(`add ${t(s.title)}`);
    else if (base !== snapshot(s)) parts.push(`edit ${t(s.title)}`);
  }
  for (const [id, base] of state.saved) if (!ids.has(id)) parts.push(`delete ${JSON.parse(base).title}`);
  if (!parts.length) parts.push('reorder sites');
  const msg = `Storymap: ${parts.join('; ')}`;
  return msg.length > 200 ? `${msg.slice(0, 197)}...` : msg;
}

async function save() {
  if (!canSave()) return;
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
  $('#status').textContent = 'Saving…';
  try {
    const out = await state.backend.save(text, state.version, describeChanges());
    state.version = out.version;
    markSaved();
    banner(`Saved ${state.sites.length} sites. ${out.note || ''}`, 'ok');
  } catch (e) {
    if (e instanceof ConflictError) await resolveConflict();
    else banner(`Not saved: ${esc(e.message)}`, 'err');
  }
  refreshStatus();
  renderList();
}

// Someone else saved since we loaded. Re-apply our changes, site by site, on top of theirs.
// Sites are matched by their title as it was when we loaded. If we both changed (or one deleted)
// the same site, stop and let the person decide.
async function resolveConflict() {
  let remote;
  try { remote = await state.backend.load(); } catch (e) { return banner(`Not saved: ${esc(e.message)}`, 'err'); }
  const norm = r => JSON.stringify(toPlain(adopt(r)));
  const merged = parseYaml(remote.text).map(r => JSON.parse(norm(r)));
  const at = title => merged.findIndex(m => t(m.title).toLowerCase() === t(title).toLowerCase());
  const problems = [];
  const ids = new Set(state.sites.map(s => s._id));
  for (const s of state.sites) {
    const base = state.saved.get(s._id), mine = snapshot(s);
    if (!base) {                                                   // I added it
      if (at(s.title) >= 0) problems.push(`You added “${t(s.title)}”, and someone else added a site with the same title.`);
      else merged.push(JSON.parse(mine));
    } else if (base !== mine) {                                    // I changed it
      const title = JSON.parse(base).title, k = at(title);
      if (k < 0) problems.push(`You edited “${title}”, but someone else deleted or renamed it.`);
      else if (JSON.stringify(merged[k]) === base) merged[k] = JSON.parse(mine);
      else if (JSON.stringify(merged[k]) !== mine) problems.push(`You and someone else both edited “${title}”.`);
    }
  }
  for (const [id, base] of state.saved) {
    if (ids.has(id)) continue;                                     // I deleted it
    const title = JSON.parse(base).title, k = at(title);
    if (k < 0) continue;
    if (JSON.stringify(merged[k]) === base) merged.splice(k, 1);
    else problems.push(`You deleted “${title}”, but someone else edited it.`);
  }
  const mineYaml = toYaml();
  const download = `<a href="${URL.createObjectURL(new Blob([mineYaml], {type: 'text/yaml'}))}" download="sites-my-version.yaml">download your version</a>`;
  if (problems.length) {
    const reload = await message('Someone else saved changes at the same time',
      `<ul>${problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
       <p>Your changes are not saved yet. You can ${download} as a file to copy text from, then reload to get the
       latest version and redo those edits.</p>`, {ok: 'Reload (discard my changes)', cancelText: 'Keep editing'});
    if (reload) await reloadFromSource();
    return;
  }
  const order = state.sites.map(s => s._id).join(',') !== state.savedOrder ? '<p>Your change to the order of sites was not kept.</p>' : '';
  const ok = await message('Someone else saved changes at the same time',
    `<p>They changed different sites from you, so both sets of changes can be kept.</p>${order}
     <p>Save the combined version?</p>`, {ok: 'Save combined version', cancelText: 'Not now'});
  if (!ok) { banner(`Not saved. You can ${download}.`, 'err'); return; }
  const text = toYaml(merged);
  try {
    const out = await state.backend.save(text, remote.version, describeChanges() + ' (merged)');
    const selTitle = t(state.sites[state.sel]?.title);
    state.version = out.version;
    state.sites = merged.map(adopt);
    state.files.clear();
    markSaved();
    runAllChecks();
    const k = state.sites.findIndex(s => t(s.title) === selTitle);
    select(k >= 0 ? k : 0);
    banner(`Saved, combined with the other changes. ${out.note || ''}`, 'ok');
    for (const s of state.sites) await runFileChecks(s);
    renderList(); refreshStatus(); renderChecks();
  } catch (e) {
    banner(`Not saved: ${esc(e.message)}. You can ${download}.`, 'err');
  }
}

async function reloadFromSource() {
  const selTitle = t(state.sites[state.sel]?.title);
  await load();
  runAllChecks();
  const k = state.sites.findIndex(s => t(s.title) === selTitle);
  select(state.sites.length ? Math.max(k, 0) : -1);
  refreshStatus();
  for (const s of state.sites) await runFileChecks(s);
  renderList(); refreshStatus(); renderChecks();
}

// ---------- checks ----------

function runAllChecks() {
  const plain = state.sites.map(s => ({...s}));
  const known = new Set([...state.saved.values()].flatMap(j => JSON.parse(j).categories || []));
  state.sites.forEach((s, i) => state.checks.set(s._id, checkSite(plain[i], i, plain, known)));
}

async function runFileChecks(s) {
  const out = await checkFiles({image: s.image, thumbnail: s.thumbnail}, p => state.backend.fileInfo(p));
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
      <img src="${thumb ? esc(state.backend.url(thumb)) : ''}" alt="" onerror="this.style.visibility='hidden'">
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
  st.textContent = !canSave() ? (n ? `${n} unsaved change${n > 1 ? 's' : ''} (read-only)` : 'Read-only')
    : n ? `${n} unsaved change${n > 1 ? 's' : ''}` : 'All changes saved';
  st.classList.toggle('dirty', n > 0);
  $('#saveBtn').disabled = !canSave() || !n;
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
  if (el.name === 'image' || el.name === 'thumbnail' || el.name === 'thumbnailCrop') { updateImages(); updatePreview(); }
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
  img.src = /^https?:/i.test(path) ? path : state.backend.url(path);
}

function updateImages() {
  const s = state.sites[state.sel];
  const thumb = t(s.thumbnail) || t(s.image);
  showImg($('#imgPreview'), t(s.image));
  showImg($('#thumbPreview'), thumb);
  const pos = CROPS[t(s.thumbnailCrop)] || CROPS.center;
  for (const id of ['#cropCard', '#cropCardNarrow', '#cropSquare']) {
    showImg($(id), thumb);
    $(id).style.objectPosition = pos;
  }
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
    const path = await state.backend.upload(name, blob);
    if (path) return path;                                 // null = name taken: never overwrite existing media
  }
  throw new Error('Could not find a free file name');
}

$('#upload').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const status = $('#uploadStatus');
  if (!canSave()) { status.textContent = 'Sign in to upload images.'; return; }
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
function message(title, html, {cancel = true, ok = 'OK', cancelText = 'Cancel'} = {}) {
  $('#msgTitle').textContent = title;
  $('#msgBody').innerHTML = html;
  $('#msgCancel').hidden = !cancel;
  $('#msgOk').textContent = ok;
  $('#msgCancel').textContent = cancelText;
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

// ---------- signing in (GitHub mode) ----------

function renderAccount() {
  const b = state.backend, box = $('#account');
  if (b.mode === 'local') {
    box.innerHTML = '<span class="hint">Local editor: saves to this computer</span>';
    return;
  }
  if (b.user && b.canSave) {
    box.innerHTML = `<span class="hint">Signed in as <strong>${esc(b.user)}</strong></span>
      <button type="button" class="btn small" id="signOutBtn">Sign out</button>`;
    $('#signOutBtn').addEventListener('click', () => {
      if (changeCount() && !confirm('You have unsaved changes. Sign out anyway? They stay on this page but cannot be saved until you sign in again.')) return;
      b.signOut(); renderAccount(); refreshStatus();
      banner('Signed out. The token is removed from this browser.');
    });
  } else {
    box.innerHTML = '<button type="button" class="btn" id="signInBtn">Sign in to edit</button>';
    $('#signInBtn').addEventListener('click', openSignIn);
  }
}

function openSignIn() {
  const d = $('#signInDialog');
  $('#tokenInput').value = '';
  $('#signInError').textContent = '';
  d.showModal();
  $('#tokenInput').focus();
}

$('#signInForm').addEventListener('submit', async e => {
  e.preventDefault();
  const token = t($('#tokenInput').value);
  if (!token) return;
  const btn = $('#signInGo');
  btn.disabled = true; btn.textContent = 'Checking…';
  try {
    await state.backend.signIn(token, $('#rememberToken').checked);
    $('#signInDialog').close();
    $('#banner').hidden = true;
    renderAccount(); refreshStatus();
  } catch (err) {
    $('#signInError').textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Sign in';
  }
});
$('#signInCancel').addEventListener('click', () => $('#signInDialog').close());

// ---------- start ----------

try {
  state.backend = await chooseBackend();
  document.body.dataset.mode = state.backend.mode;
  $('#repoLink').href = `https://github.com/${GITHUB.owner}/${GITHUB.repo}/commits/${GITHUB.branch}/${GITHUB.dir}/${GITHUB.sitesPath}`;
  if (state.backend.mode === 'github') {
    try { await state.backend.init(); } catch (e) { banner(esc(e.message), 'err'); }
  }
  renderAccount();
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
