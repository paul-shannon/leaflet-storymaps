#!/usr/bin/env python3
"""
check_sites.py -- the blocking checks from the editor, for the command line and the publish Action.

  python tools/check_sites.py data/sites.yaml

Exits with status 1 (and lists the problems) if the file would break the map:
YAML that does not parse, a site without a title, duplicate titles, missing or impossible
coordinates, or an image path that does not exist. Install: pip install pyyaml
"""
import sys
from pathlib import Path
import yaml


def check(path):
    root = Path(path).resolve().parent.parent          # data/sites.yaml -> storymap folder
    try:
        sites = yaml.safe_load(Path(path).read_text(encoding='utf-8')) or []
    except yaml.YAMLError as e:
        return [f'YAML does not parse: {e}']
    if not isinstance(sites, list):
        return ['Top level must be a list of sites']
    problems, seen = [], {}
    for n, s in enumerate(sites, 1):
        if not isinstance(s, dict):
            problems.append(f'#{n}: not a site (expected "title:", "lat:", ...)'); continue
        title = str(s.get('title') or '').strip()
        label = f'#{n} {title or "(untitled)"}'
        if not title:
            problems.append(f'{label}: no title')
        elif title.lower() in seen:
            problems.append(f'{label}: same title as #{seen[title.lower()]}')
        else:
            seen[title.lower()] = n
        for key, limit in (('lat', 90), ('lng', 180)):
            try:
                v = float(s.get(key))
                if abs(v) > limit:
                    problems.append(f'{label}: {key} {v} is out of range')
            except (TypeError, ValueError):
                problems.append(f'{label}: {key} is missing or not a number')
        for key in ('image', 'thumbnail'):
            ref = str(s.get(key) or '').strip()
            if ref and not ref.startswith(('http://', 'https://')) and not (root / ref).is_file():
                problems.append(f'{label}: {key} file not found: {ref}')
    return problems


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    problems = check(sys.argv[1])
    for p in problems:
        print(p)
    print(f'{len(problems)} problem(s)')
    sys.exit(1 if problems else 0)
