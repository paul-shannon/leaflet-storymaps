#!/usr/bin/env python3
"""
csv_to_yaml.py -- one-time conversion of csv/sites.csv to data/sites.yaml.

  python tools/csv_to_yaml.py old/sites.csv data/sites.yaml   (csv/sites.csv is in git history)

The HTML used for layout in the CSV (<br><br>, <p>, </p><p>) becomes plain blank-line
paragraph breaks, and entities like &colon; and &quot; become ordinary characters, so the
YAML reads like prose. Links (<a href=...>) and other inline markup are kept.

Install:  pip install pyyaml
"""
import csv, html, re, sys
from pathlib import Path
import yaml

FIELDS = ['title', 'artist', 'categories', 'lat', 'lng', 'image', 'thumbnail',
          'alt', 'credit', 'permission', 'description']


def tidy_description(text):
    t = text.replace('\r', '')
    t = re.sub(r"(<a\s+[^>]*?)href='([^']*)'", r'\1href="\2"', t)          # single-quoted attrs -> double
    t = re.sub(r"target='_blank'", 'target="_blank"', t)
    t = re.sub(r'\s*(<br\s*/?>\s*){2,}', '\n\n', t, flags=re.I)              # <br><br> -> paragraph
    t = re.sub(r'\s*</p>\s*<p>\s*', '\n\n', t, flags=re.I)                   # </p><p>   -> paragraph
    t = re.sub(r'\s*</?p>\s*', '\n\n', t, flags=re.I)                        # stray <p> or </p>
    t = re.sub(r'\s*<br\s*/?>\s*', '\n', t, flags=re.I)                      # single <br> -> line break
    # Decode entities outside tags, so &colon; -> ':' but href="...&amp;..." stays intact.
    parts = re.split(r'(<[^>]+>)', t)
    t = ''.join(p if p.startswith('<') else html.unescape(p).replace('\xa0', ' ') for p in parts)
    paras = []
    for block in re.split(r'\n\s*\n', t):
        lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in block.split('\n')]
        block = '\n'.join(ln for ln in lines if ln)
        if block:
            paras.append(block)
    return '\n\n'.join(paras)


def number(v):
    return float(v.strip()) if v and v.strip() else None


def convert(csv_path):
    sites = []
    with open(csv_path, newline='', encoding='utf-8') as f:
        for r in csv.DictReader(f):
            r = {k.strip().lower().replace(' ', ''): (v or '').strip() for k, v in r.items()}
            image = r.get('medialink', '')
            site = {
                'title': r.get('chapter', ''),
                'artist': r.get('artist', ''),
                'categories': [c.strip() for c in r.get('categories', '').split(';') if c.strip()],
                'lat': number(r.get('latitude')),
                'lng': number(r.get('longitude')),
                'image': image,
                'thumbnail': r.get('thumbnail', '') or image,
                'alt': r.get('alt', ''),
                'credit': r.get('credit', ''),
                'permission': r.get('permission', ''),
                'description': tidy_description(r.get('description', '')),
            }
            sites.append({k: site[k] for k in FIELDS if site[k] not in ('', None, [])})
    return sites


class Dumper(yaml.SafeDumper):
    def increase_indent(self, flow=False, indentless=False):
        return super().increase_indent(flow, False)     # indent list items, as the editor does


def str_repr(dumper, s):
    style = '|' if '\n' in s else None                 # multi-line text as a literal block
    return dumper.represent_scalar('tag:yaml.org,2002:str', s, style=style)


Dumper.add_representer(str, str_repr)


def dump(sites):
    body = yaml.dump(sites, Dumper=Dumper, sort_keys=False, allow_unicode=True, width=100)
    body = re.sub(r'\n- ', '\n\n- ', body)              # blank line between sites
    return HEADER + body


HEADER = """\
# Sites for the storymap. One entry per artwork; order here is the gallery order.
#   title, lat, lng  required
#   description      blank line = new paragraph, single line break = <br>.
#                    HTML is allowed: <a href="...">, <em>, <strong>, <ul>/<li>, <blockquote>.
#   categories       a list; each one becomes a filter button
#   image/thumbnail  paths relative to index.html (thumbnail falls back to image)
#   thumbnailCrop    top | upper | center | lower | bottom: the part of the picture the small cards show
# Edit by hand or with the site editor (make edit).

"""

if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    out = Path(sys.argv[2])
    out.parent.mkdir(parents=True, exist_ok=True)
    sites = convert(sys.argv[1])
    out.write_text(dump(sites), encoding='utf-8')
    yaml.safe_load(out.read_text(encoding='utf-8'))    # round-trip check
    print(f'wrote {len(sites)} sites to {out}')
