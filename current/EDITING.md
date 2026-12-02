# Editing the sites

All sites live in **`data/sites.yaml`**. The storymap reads it every time the page loads,
so after any change just reload the map.

## With the site editor (recommended)

```sh
cd current
make edit          # or: python3 tools/editor_server.py
```

This opens <http://localhost:6882/editor/> (Ctrl-C in the terminal stops it). In the editor you can:

- **Add** a site (`+ Add a site`), **delete** one (click *Delete site* twice), or **reorder** them
  with *Move up / Move down*. The order is the gallery order on the map.
- Set the **location** by clicking the map, dragging the pin, searching an address, or pasting
  `47.5605, -122.2873` (as copied from Google Maps) into the latitude box.
- **Upload an image**: it is resized to 1600 px with a 400 px thumbnail, location metadata is
  stripped, and both are saved in `media/` (existing files are never overwritten).
- Write the **description** with a live preview that uses exactly the same rendering as the map.
- **Save** (or Ctrl/Cmd-S). The previous version of `sites.yaml` is copied to `data/backups/`
  first (last 50 kept), so a bad save is easy to undo.

### Checks

Each site shows its problems at the top of the form; the list on the left shows counts.

| Level | Examples | Effect |
|---|---|---|
| Error | missing title or coordinates, duplicate title, latitude/longitude swapped, missing minus sign | blocks saving |
| Check | artist or category spelled almost like an existing one (e.g. *Martin Oliver* vs *Marvin Oliver*, *Salmom* vs *Salmon*), image file not found, image over 800 KB, broken/unbalanced HTML, links without `https://`, tags the map will strip, location outside the Puget Sound area | saved, but take a look |
| Note | sites less than 20 m apart, new category, no alt text | informational |

The region box and thresholds are at the top of `editor/qc.js`.

If someone edits `sites.yaml` by hand while the editor is open, the editor refuses to save over
those changes and asks you to reload.

## By hand

`sites.yaml` is plain text; the comment at the top explains the fields. In `description`,
a blank line starts a new paragraph and a single line break becomes a line break. HTML is
allowed: `<a href="https://...">`, `<em>`, `<strong>`, `<ul><li>`, `<blockquote>`.

## Publishing

`make publish` copies `data/sites.yaml` (not the editor or backups) to the web server.
`python3 tools/make_images.py audit data/sites.yaml .` lists missing or oversized images.
