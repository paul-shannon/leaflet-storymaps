// Loading and normalizing data/sites.yaml. Shared by the storymap (main.js) and the editor.
// Needs js-yaml loaded as a global (window.jsyaml).

const clean = v => String(v ?? '').trim();
const BLOCK_START = /^<(p|ul|ol|blockquote|div|h[1-6]|table)[\s>]/i;

export const FIELDS = ['title', 'artist', 'categories', 'lat', 'lng', 'image', 'thumbnail', 'thumbnailCrop',
                       'alt', 'credit', 'permission', 'description'];

// Which part of the picture a small square or wide thumbnail keeps (CSS object-position).
// Tall photos usually need "top" or "upper" so heads aren't cut off.
export const CROPS = {top: '50% 0%', upper: '50% 25%', center: '50% 50%', lower: '50% 75%', bottom: '50% 100%'};

// Description text -> HTML. A blank line starts a new paragraph, a single line break becomes <br>.
// A block that already starts with a block tag (<p>, <ul>, <blockquote>, ...) is passed through.
export function descriptionToHtml(text) {
  return clean(text).replace(/\r/g, '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean)
    .map(b => BLOCK_START.test(b) ? b : `<p>${b.replace(/\s*\n\s*/g, '<br>')}</p>`)
    .join('\n');
}

export function parseYaml(text) {
  const data = window.jsyaml.load(text);
  if (data == null) return [];
  if (!Array.isArray(data)) throw new Error('sites.yaml must be a list of sites (each starting with "- title:")');
  return data;
}

// A raw YAML entry -> the site object the map uses. Returns null if coordinates are unusable.
export function toSite(r) {
  if (!r || typeof r !== 'object') return null;
  const lat = Number(r.lat), lng = Number(r.lng);
  if (r.lat === '' || r.lat == null || r.lng === '' || r.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const image = clean(r.image);
  const cats = Array.isArray(r.categories) ? r.categories : clean(r.categories).split(';');
  return {
    title: clean(r.title) || 'Untitled',
    lat, lng,
    description: descriptionToHtml(r.description),
    image,
    thumbnail: clean(r.thumbnail) || image,
    crop: CROPS[clean(r.thumbnailCrop).toLowerCase()] || CROPS.center,
    artist: clean(r.artist),
    categories: cats.map(clean).filter(Boolean),
    alt: clean(r.alt),
    credit: clean(r.credit),
    permission: clean(r.permission)
  };
}

// Fetch and parse; `skipped` lists entries (1-based, with titles) whose coordinates were bad.
export async function loadSites(path) {
  const res = await fetch(path, {cache: 'no-store'});
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const raw = parseYaml(await res.text());
  const sites = [], skipped = [];
  raw.forEach((r, n) => {
    const s = toSite(r);
    if (s) sites.push(s); else skipped.push(`#${n + 1} ${clean(r?.title) || '(untitled)'}`);
  });
  return {sites, skipped, raw};
}
