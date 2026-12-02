#!/usr/bin/env python3
"""
editor_server.py -- serve the storymap folder locally and let the site editor save.

  python tools/editor_server.py            # then open http://localhost:6882/editor/
  python tools/editor_server.py --port 7000

Serves everything under the storymap folder (the parent of tools/), exactly like
`python -m http.server`, plus a small API used only by editor/index.html:

  GET  /api/sites          data/sites.yaml as text; header X-Mtime = file modification time
  PUT  /api/sites          replace data/sites.yaml (body = YAML text). Send X-Base-Mtime: if the
                           file changed on disk since you loaded it, the save is refused (409).
                           The previous version is copied to data/backups/ first (last 50 kept).
  GET  /api/media          JSON list of image files in media/
  POST /api/upload?name=x  save the request body as media/x (jpg/jpeg/png/webp, <= 15 MB).
                           Refuses to overwrite unless &overwrite=1.

Listens on 127.0.0.1 only: nobody else on the network can reach it. Standard library only;
if PyYAML is installed the YAML is also checked server-side before it is written.
"""
import argparse, json, os, re, shutil, sys, tempfile, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parent.parent
SITES = ROOT / 'data' / 'sites.yaml'
BACKUPS = ROOT / 'data' / 'backups'
MEDIA = ROOT / 'media'
KEEP_BACKUPS = 50
MAX_UPLOAD = 15 * 1024 * 1024
IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp'}

try:
    import yaml
except ImportError:
    yaml = None


def mtime(p):
    return f'{p.stat().st_mtime:.6f}' if p.exists() else '0'


def check_yaml(text):
    if yaml is None:
        return None
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as e:
        return f'YAML does not parse: {e}'
    if data is not None and not isinstance(data, list):
        return 'Top level must be a list of sites'
    for i, s in enumerate(data or [], 1):
        if not isinstance(s, dict) or not str(s.get('title', '')).strip():
            return f'Site #{i} has no title'
    return None


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix='.tmp-')
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
    os.chmod(tmp, 0o644)              # mkstemp makes it private; the web host must be able to read it
    os.replace(tmp, path)


def backup():
    if not SITES.exists():
        return None
    BACKUPS.mkdir(parents=True, exist_ok=True)
    dest = BACKUPS / f"sites-{time.strftime('%Y%m%d-%H%M%S')}.yaml"
    shutil.copy2(SITES, dest)
    for old in sorted(BACKUPS.glob('sites-*.yaml'))[:-KEEP_BACKUPS]:
        old.unlink()
    return dest.name


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')        # always show the latest files
        super().end_headers()

    def reply(self, code, obj=None, text=None, headers=None):
        body = (text if text is not None else json.dumps(obj)).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'text/plain; charset=utf-8' if text is not None else 'application/json')
        self.send_header('Content-Length', str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def body(self, limit):
        n = int(self.headers.get('Content-Length') or 0)
        if n > limit:
            raise ValueError(f'Too large ({n // 1024} KB)')
        return self.rfile.read(n)

    def local_only(self):
        host = (self.headers.get('Host') or '').split(':')[0]
        if host not in ('localhost', '127.0.0.1', '[::1]'):     # block DNS-rebinding tricks
            self.reply(403, {'error': 'local requests only'})
            return False
        return True

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == '/api/sites':
            text = SITES.read_text(encoding='utf-8') if SITES.exists() else ''
            return self.reply(200, text=text, headers={'X-Mtime': mtime(SITES)})
        if url.path == '/api/media':
            files = sorted(f'media/{p.name}' for p in MEDIA.iterdir()
                           if p.is_file() and p.suffix.lower() in IMAGE_EXTS) if MEDIA.exists() else []
            return self.reply(200, files)
        return super().do_GET()

    def do_PUT(self):
        if urlparse(self.path).path != '/api/sites':
            return self.reply(404, {'error': 'not found'})
        if not self.local_only():
            return
        try:
            data = self.body(5 * 1024 * 1024)
            text = data.decode('utf-8')
        except (ValueError, UnicodeDecodeError) as e:
            return self.reply(400, {'error': str(e)})
        base = self.headers.get('X-Base-Mtime')
        if base and base != mtime(SITES):
            return self.reply(409, {'error': 'sites.yaml was changed on disk since you loaded it. '
                                             'Reload the editor to pick up those changes (your edits here would overwrite them).'})
        problem = check_yaml(text)
        if problem:
            return self.reply(400, {'error': problem})
        saved_backup = backup()
        atomic_write(SITES, data)
        self.log_message('saved %s (backup %s)', SITES.name, saved_backup)
        return self.reply(200, {'ok': True, 'mtime': mtime(SITES), 'backup': saved_backup})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != '/api/upload':
            return self.reply(404, {'error': 'not found'})
        if not self.local_only():
            return
        q = parse_qs(url.query)
        name = (q.get('name') or [''])[0]
        name = re.sub(r'[^A-Za-z0-9._-]+', '-', Path(name).name).strip('.-')
        if not name or Path(name).suffix.lower() not in IMAGE_EXTS:
            return self.reply(400, {'error': 'File name must end in .jpg, .jpeg, .png or .webp'})
        dest = MEDIA / name
        if dest.exists() and (q.get('overwrite') or ['0'])[0] != '1':
            return self.reply(409, {'error': f'media/{name} already exists', 'path': f'media/{name}'})
        try:
            data = self.body(MAX_UPLOAD)
        except ValueError as e:
            return self.reply(413, {'error': str(e)})
        atomic_write(dest, data)
        return self.reply(200, {'ok': True, 'path': f'media/{name}', 'bytes': len(data)})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--port', type=int, default=6882)
    args = ap.parse_args()
    srv = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'Serving {ROOT}')
    print(f'  editor:   http://localhost:{args.port}/editor/')
    print(f'  storymap: http://localhost:{args.port}/index.html')
    if yaml is None:
        print('  (PyYAML not installed: server-side YAML check skipped; the editor still checks)')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print()


if __name__ == '__main__':
    main()
