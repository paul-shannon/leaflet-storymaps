// Where the editor reads and saves. Two interchangeable backends:
//   LocalBackend  - tools/editor_server.py on your own computer (make edit)
//   GitHubBackend - the GitHub repository, used by the published editor on the web.
//                   Each save is a commit; a GitHub Action then publishes the site.

export const GITHUB = {
  owner: 'paul-shannon',
  repo: 'leaflet-storymaps',
  branch: 'main',
  dir: 'current',              // the storymap folder inside the repo
  sitesPath: 'data/sites.yaml' // relative to dir
};

const TOKEN_KEY = 'storymapEditorToken';

export class ConflictError extends Error {}

// ---------- local server ----------

export class LocalBackend {
  constructor() { this.mode = 'local'; this.canSave = true; this.user = null; }

  // Local mode only on this computer, and only if the editor server answers (it sends X-Mtime).
  // Some web hosts answer unknown addresses with a "not found" page and status 200, so status alone is not enough.
  static async detect() {
    if (new URLSearchParams(location.search).has('github')) return null;     // ?github forces GitHub mode
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return null;
    try {
      const res = await fetch('/api/sites', {cache: 'no-store'});
      return res.ok && res.headers.get('X-Mtime') ? new LocalBackend() : null;
    } catch (e) { return null; }
  }

  async load() {
    const res = await fetch('/api/sites', {cache: 'no-store'});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return {text: await res.text(), version: res.headers.get('X-Mtime')};
  }

  async save(text, version) {
    const res = await fetch('/api/sites', {method: 'PUT', body: text,
      headers: {'Content-Type': 'text/yaml; charset=utf-8', 'X-Base-Mtime': version || ''}});
    const out = await res.json().catch(() => ({}));
    if (res.status === 409) throw new ConflictError(out.error);
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return {version: out.mtime, note: out.backup ? `The previous version is in data/backups/${out.backup}.` : ''};
  }

  async listMedia() {
    const files = await (await fetch('/api/media', {cache: 'no-store'})).json();
    this.media = new Map(files.map(f => [f, null]));
    return files;
  }

  // Returns the saved path, or null if that name is taken.
  async upload(name, blob) {
    const res = await fetch(`/api/upload?name=${encodeURIComponent(name)}`, {method: 'POST', body: blob});
    if (res.status === 409) return null;
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out.path;
  }

  async fileInfo(path) {
    try {
      const r = await fetch(`../${path}`, {method: 'HEAD', cache: 'no-store'});
      return {ok: r.ok, bytes: Number(r.headers.get('Content-Length') || 0)};
    } catch (e) { return {ok: false, bytes: 0}; }
  }

  url(path) { return `../${path}`; }
}

// ---------- GitHub ----------

function b64FromBytes(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64FromText = text => b64FromBytes(new TextEncoder().encode(text));
const textFromB64 = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));

export class GitHubBackend {
  constructor() {
    this.mode = 'github';
    this.token = null;
    try { this.token = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY); } catch (e) { /* no storage */ }
    this.canSave = false;
    this.user = null;
    this.media = new Map();   // path -> bytes
  }

  repoPath(p) { return `${GITHUB.dir}/${p}`; }

  async api(path, opts = {}) {
    const headers = {Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {})};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(`https://api.github.com${path}`, {...opts, headers, cache: 'no-store'});
    const body = await res.json().catch(() => ({}));
    return {res, body};
  }

  contentsUrl(p) {
    return `/repos/${GITHUB.owner}/${GITHUB.repo}/contents/${this.repoPath(p).split('/').map(encodeURIComponent).join('/')}`;
  }

  // Check the stored token: who is it, and can it push to the repo?
  async init(fresh = false) {
    if (!this.token) return;
    const {res, body} = await this.api('/user');
    if (res.status === 401) {
      this.signOut();
      throw new Error(fresh ? 'GitHub did not accept that token. Check that you copied all of it.'
                            : 'Your saved GitHub token is no longer valid (expired or revoked). Please sign in again.');
    }
    if (!res.ok) throw new Error(body.message || `GitHub: HTTP ${res.status}`);
    this.user = body.login;
    const repo = await this.api(`/repos/${GITHUB.owner}/${GITHUB.repo}`);
    this.canSave = !!repo.body.permissions?.push;
    if (!this.canSave) throw new Error(`Signed in as ${this.user}, but that account (or token) cannot write to ` +
      `${GITHUB.owner}/${GITHUB.repo}. Ask Paul to add you as a collaborator, and check the token's permissions.`);
  }

  async signIn(token, remember) {
    this.token = token.trim();
    try {
      await this.init(true);
    } catch (e) { this.token = null; this.canSave = false; this.user = null; throw e; }
    try {
      (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, this.token);
      (remember ? sessionStorage : localStorage).removeItem(TOKEN_KEY);
    } catch (e) { /* stays signed in for this page only */ }
  }

  signOut() {
    this.token = null; this.user = null; this.canSave = false;
    try { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  }

  async load() {
    const {res, body} = await this.api(`${this.contentsUrl(GITHUB.sitesPath)}?ref=${GITHUB.branch}`);
    if (res.status === 403 && !this.token) throw new Error('GitHub is limiting anonymous requests right now. Sign in, or try again in a few minutes.');
    if (!res.ok) throw new Error(body.message || `GitHub: HTTP ${res.status}`);
    return {text: textFromB64(body.content), version: body.sha};
  }

  async save(text, version, message) {
    const {res, body} = await this.api(this.contentsUrl(GITHUB.sitesPath), {
      method: 'PUT',
      body: JSON.stringify({message, content: b64FromText(text), sha: version, branch: GITHUB.branch})
    });
    if (res.status === 409 || (res.status === 422 && /sha/i.test(body.message || ''))) throw new ConflictError('Someone else saved since you loaded.');
    if (res.status === 401) throw new Error('GitHub did not accept your token (expired or revoked?). Sign out and sign in again.');
    if (!res.ok) throw new Error(body.message || `GitHub: HTTP ${res.status}`);
    const actions = `https://github.com/${GITHUB.owner}/${GITHUB.repo}/actions`;
    return {version: body.content.sha,
            note: `Committed to GitHub; the live map updates in a minute or two (<a href="${actions}" target="_blank" rel="noopener">progress</a>).`};
  }

  async listMedia() {
    const {res, body} = await this.api(`${this.contentsUrl('media')}?ref=${GITHUB.branch}`);
    if (!res.ok || !Array.isArray(body)) return [...this.media.keys()];
    this.media = new Map(body.filter(f => f.type === 'file').map(f => [`media/${f.name}`, f.size]));
    return [...this.media.keys()];
  }

  async upload(name, blob) {
    const path = `media/${name}`;
    if (this.media.has(path)) return null;
    const content = b64FromBytes(new Uint8Array(await blob.arrayBuffer()));
    const {res, body} = await this.api(this.contentsUrl(path), {
      method: 'PUT', body: JSON.stringify({message: `Add image ${name}`, content, branch: GITHUB.branch})
    });
    if (res.status === 422) return null;                      // exists already
    if (!res.ok) throw new Error(body.message || `GitHub: HTTP ${res.status}`);
    this.media.set(path, blob.size);
    return path;
  }

  async fileInfo(path) {
    if (this.media.has(path)) return {ok: true, bytes: this.media.get(path) || 0};
    if (path.startsWith('media/') && this.media.size) return {ok: false, bytes: 0};
    try {
      const r = await fetch(`../${path}`, {method: 'HEAD', cache: 'no-store'});
      return {ok: r.ok, bytes: Number(r.headers.get('Content-Length') || 0)};
    } catch (e) { return {ok: false, bytes: 0}; }
  }

  // Previews come straight from the repo, so a just-uploaded image shows before the site is republished.
  url(path) {
    return `https://raw.githubusercontent.com/${GITHUB.owner}/${GITHUB.repo}/${GITHUB.branch}/${this.repoPath(path)}`;
  }
}

export async function chooseBackend() {
  return (await LocalBackend.detect()) || new GitHubBackend();
}
