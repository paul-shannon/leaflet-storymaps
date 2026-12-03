// Quality checks for the site editor. Each check returns {level, field, msg}:
//   error   - blocks saving (the map could not show the site correctly)
//   warning - saved, but probably a mistake
//   note    - worth a look
import {ALLOWED} from '../scripts/detailView.js';
import {CROPS} from '../scripts/sites.js?v=3';

// Rough box around the area the storymap covers; sites outside it get a warning.
export const REGION = {name: 'the Puget Sound area', south: 46.7, north: 48.6, west: -123.6, east: -121.0};
const CLOSE_METERS = 20;          // matches checkOverlaps() in main.js
const HEAVY_IMAGE = 800 * 1024;   // bytes; slow on phones
const PAIRED = ['a', 'em', 'i', 'strong', 'b', 'ul', 'ol', 'li', 'blockquote', 'p'];

const t = v => String(v ?? '').trim();
const isNum = v => v !== '' && v != null && Number.isFinite(Number(v));

export function distanceMeters(a, b) {
  const R = 6371000, rad = d => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function editDistance(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const d = Array.from({length: a.length + 1}, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// Near-miss spellings: differ by a letter or two, or only by case/spacing/punctuation.
function similar(a, b) {
  if (a === b) return false;
  const squash = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (squash(a) === squash(b)) return true;
  const limit = Math.min(a.length, b.length) >= 8 ? 2 : 1;
  return editDistance(a, b) <= limit;
}

function htmlChecks(desc, out) {
  const tags = [...desc.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)];
  const stripped = [...new Set(tags.map(m => m[1].toUpperCase()).filter(n => !ALLOWED.has(n)))];
  if (stripped.length) out.push({level: 'warning', field: 'description',
    msg: `These tags are not shown on the map and will be removed: ${stripped.map(n => `<${n.toLowerCase()}>`).join(', ')}`});
  for (const name of PAIRED) {
    const open = tags.filter(m => m[1].toLowerCase() === name && !m[0].startsWith('</')).length;
    const close = tags.filter(m => m[1].toLowerCase() === name && m[0].startsWith('</')).length;
    if (open !== close) out.push({level: 'warning', field: 'description',
      msg: `Unbalanced <${name}>: ${open} opening, ${close} closing. Text after it may be formatted wrongly.`});
  }
  for (const m of desc.matchAll(/<a\b[^>]*>/gi)) {
    const href = (m[0].match(/href\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (!href) out.push({level: 'warning', field: 'description', msg: `Link without href: ${m[0]}`});
    else if (!/^(https?:\/\/|mailto:)/i.test(href)) out.push({level: 'warning', field: 'description',
      msg: `Link must start with http://, https:// or mailto: to work: ${href}`});
  }
  if (/<[^>]*$/.test(desc.replace(/<[^>]*>/g, ''))) out.push({level: 'warning', field: 'description', msg: 'A "<" is never closed with ">".'});
  if (/&(colon|quot|nbsp|mdash);/.test(desc)) out.push({level: 'note', field: 'description',
    msg: 'HTML entities like &colon; are not needed here; you can type the character itself.'});
}

// Synchronous checks for one site, in the context of all sites.
// knownCategories: categories already in the saved file (no "new category" note for those).
export function checkSite(site, i, all, knownCategories = new Set()) {
  const out = [];
  const title = t(site.title);
  if (!title) out.push({level: 'error', field: 'title', msg: 'Title is required.'});
  else {
    const dup = all.findIndex((s, j) => j !== i && t(s.title).toLowerCase() === title.toLowerCase());
    if (dup >= 0) out.push({level: 'error', field: 'title', msg: `Another site has the same title (#${dup + 1}).`});
  }

  const latOk = isNum(site.lat), lngOk = isNum(site.lng);
  if (!latOk) out.push({level: 'error', field: 'lat', msg: 'Latitude is required (a number like 47.6062).'});
  if (!lngOk) out.push({level: 'error', field: 'lng', msg: 'Longitude is required (a number like -122.3321).'});
  if (latOk && lngOk) {
    const lat = Number(site.lat), lng = Number(site.lng);
    const inBox = (la, ln) => la >= REGION.south && la <= REGION.north && ln >= REGION.west && ln <= REGION.east;
    if (Math.abs(lat) > 90) out.push({level: 'error', field: 'lat', msg: 'Latitude must be between -90 and 90.'});
    else if (Math.abs(lng) > 180) out.push({level: 'error', field: 'lng', msg: 'Longitude must be between -180 and 180.'});
    else if (!inBox(lat, lng)) {
      if (inBox(lng, lat)) out.push({level: 'error', field: 'lat', msg: 'Latitude and longitude look swapped.'});
      else if (inBox(lat, -lng)) out.push({level: 'error', field: 'lng', msg: 'Longitude is missing its minus sign (Seattle is about -122).'});
      else out.push({level: 'warning', field: 'lat', msg: `Location is outside ${REGION.name}.`});
    }
    all.forEach((s, j) => {
      if (j === i || !isNum(s.lat) || !isNum(s.lng)) return;
      const d = distanceMeters({lat, lng}, {lat: Number(s.lat), lng: Number(s.lng)});
      if (d < CLOSE_METERS) out.push({level: 'note', field: 'lat',
        msg: `Only ${d.toFixed(0)} m from "${t(s.title)}": the two dots overlap on the map and are hard to tap apart.`});
    });
  }

  const artist = t(site.artist);
  if (artist) {
    const others = [...new Set(all.filter((s, j) => j !== i).map(s => t(s.artist)).filter(Boolean))];
    const near = others.filter(o => similar(artist, o));
    if (near.length) out.push({level: 'warning', field: 'artist',
      msg: `Artist name is close to ${near.map(n => `"${n}"`).join(', ')}: a typo?`});
  }

  const cats = (site.categories || []).map(t).filter(Boolean);
  if (!cats.length) out.push({level: 'warning', field: 'categories', msg: 'No categories: the site only appears under "All".'});
  const otherCats = [...new Set(all.filter((s, j) => j !== i).flatMap(s => (s.categories || []).map(t)))];
  for (const c of cats) {
    if (otherCats.includes(c)) continue;
    const near = otherCats.filter(o => similar(c, o));
    if (near.length) out.push({level: 'warning', field: 'categories',
      msg: `Category "${c}" is close to existing ${near.map(n => `"${n}"`).join(', ')}: a typo? It would make a separate filter button.`});
    else if (!knownCategories.has(c)) out.push({level: 'note', field: 'categories', msg: `"${c}" is a new category: it adds a filter button.`});
  }
  if (new Set(cats.map(c => c.toLowerCase())).size !== cats.length)
    out.push({level: 'warning', field: 'categories', msg: 'The same category is listed twice.'});

  const crop = t(site.thumbnailCrop);
  if (crop && !CROPS[crop]) out.push({level: 'warning', field: 'thumbnailCrop',
    msg: `Thumbnail crop "${crop}" is not one of: ${Object.keys(CROPS).join(', ')}. The map will use center.`});
  if (!t(site.image)) out.push({level: 'warning', field: 'image', msg: 'No image: the gallery card and detail view will be blank.'});
  if (t(site.image) && !t(site.alt)) out.push({level: 'note', field: 'alt',
    msg: 'No alt text: screen readers will only hear the title. One sentence describing the image helps.'});

  const desc = t(site.description);
  if (!desc) out.push({level: 'warning', field: 'description', msg: 'Description is empty.'});
  else htmlChecks(desc, out);
  return out;
}

// Image files: exists? how heavy? `fileInfo(path)` -> {ok, bytes} comes from the backend.
// Results are cached per path; call forget(path) after an upload.
const fileCache = new Map();
export function forget(path) { fileCache.delete(path); }
export function forgetAll() { fileCache.clear(); }
function probe(path, fileInfo) {
  if (!fileCache.has(path)) fileCache.set(path, fileInfo(path).catch(() => ({ok: false, bytes: 0})));
  return fileCache.get(path);
}

export async function checkFiles(site, fileInfo) {
  const out = [];
  for (const field of ['image', 'thumbnail']) {
    const p = t(site[field]);
    if (!p) continue;
    if (/^https?:\/\//i.test(p)) { out.push({level: 'note', field, msg: 'Image is on another website: it may disappear or change.'}); continue; }
    const r = await probe(p, fileInfo);
    if (!r.ok) out.push({level: 'warning', field, msg: `File not found: ${p}`});
    else if (field === 'image' && r.bytes > HEAVY_IMAGE)
      out.push({level: 'warning', field, msg: `Image is ${(r.bytes / 1024 / 1024).toFixed(1)} MB: slow on phones. Re-upload it here to shrink it.`});
    else if (field === 'thumbnail' && r.bytes > 250 * 1024)
      out.push({level: 'note', field, msg: `Thumbnail is ${(r.bytes / 1024).toFixed(0)} KB; a small thumbnail makes the gallery load faster.`});
  }
  return out;
}
