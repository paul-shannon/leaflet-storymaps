#!/usr/bin/env python3
"""
make_thumbs.py -- a small thumbnail for every site in data/sites.yaml, made from its full image.

  python3 tools/make_thumbs.py            # from the storymap folder (or: make thumbs)

For each site, writes media/<image name>-thumb.jpg: at most 400 px wide (never enlarged), JPEG, with any plain
white border baked into the photo trimmed off, so the gallery card fills with the picture. Then points the site's
`thumbnail:` at it in data/sites.yaml (only those lines change). Re-running is safe: it just remakes them.
Thumbnail files nothing refers to any more are listed, not deleted.  Install: pip install pillow pyyaml
"""
import os, re, sys
from pathlib import Path
import yaml
from PIL import Image, ImageChops, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SITES = ROOT / 'data' / 'sites.yaml'
WIDTH = 400


def trim_white(im, tol=18):
    """Crop away a plain white border (more than 2% on some side); leave the picture alone otherwise."""
    mask = ImageChops.difference(im, Image.new('RGB', im.size, (255, 255, 255))).convert('L').point(lambda v: 255 if v > tol else 0)
    box, (w, h) = mask.getbbox(), im.size
    if not box or (box[0] < w * .02 and box[1] < h * .02 and w - box[2] < w * .02 and h - box[3] < h * .02):
        return im
    return im.crop(box)


def main():
    os.chdir(ROOT)
    text = SITES.read_text(encoding='utf-8')
    sites = yaml.safe_load(text) or []
    old, problems = set(), 0
    for s in sites:
        title, src = s.get('title', '?'), str(s.get('image') or '').strip()
        if not src or src.startswith('http'):
            print(f'  skip  {title}: no local image'); continue
        if not Path(src).is_file():
            print(f'  MISSING  {title}: {src} not found'); problems += 1; continue
        im = trim_white(ImageOps.exif_transpose(Image.open(src)).convert('RGB'))
        w, h = im.size
        if w > WIDTH: im = im.resize((WIDTH, round(h * WIDTH / w)), Image.LANCZOS)
        dst = f'media/{Path(src).stem}-thumb.jpg'
        im.save(dst, 'JPEG', quality=82, progressive=True)
        cur = str(s.get('thumbnail') or '').strip()
        if cur != dst:
            if cur:
                pat = re.compile(rf'^(\s*)thumbnail:\s*{re.escape(cur)}\s*$', re.M)
                if len(pat.findall(text)) != 1:
                    print(f'  CHECK  {title}: could not find its thumbnail line; set thumbnail: {dst} by hand'); problems += 1
                else:
                    text = pat.sub(lambda m: f'{m.group(1)}thumbnail: {dst}', text)
                    if cur != src: old.add(cur)
            else:
                pat = re.compile(rf'^(\s*)image:\s*{re.escape(src)}\s*$', re.M)
                text = pat.sub(lambda m: f'{m.group(0)}\n{m.group(1)}thumbnail: {dst}', text, count=1)
        print(f'  {title[:30]:30} {im.size[0]:4}x{im.size[1]:<4} {os.path.getsize(dst) // 1024:3} KB  {dst}')
    SITES.write_text(text, encoding='utf-8')
    yaml.safe_load(SITES.read_text(encoding='utf-8'))          # still valid
    unused = sorted(f for f in old if f not in text and Path(f).exists())
    if unused:
        print('\nNo longer used (delete if you like):\n  ' + '\n  '.join(unused))
    print(f'\n{problems} problem(s)')
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()
