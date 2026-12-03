# Editing the sites

All sites live in **`data/sites.yaml`**. The storymap reads it every time the page loads,
so after any change just reload the map.

There are two ways to run the same editor:

- **On the web**, at <https://pshannon.net/storymap/editor/>. Saving commits to GitHub, and a
  GitHub Action republishes the site a minute or two later. This is the one Crisca and Paul use
  day to day. Setup is described below under *Publishing the editor*.
- **On your own computer** with `make edit`. Saves go straight into your checkout.

## On the web

1. Open <https://pshannon.net/storymap/editor/> and click **Sign in to edit**. Paste a GitHub token
   (the dialog explains how to make one). The browser remembers it, so you do this once per computer.
2. Edit, then **Save**. Each save is a commit by your GitHub account, so **History ↗** shows who
   changed what and when, and any older version can be restored from GitHub.
3. The live map updates when the Action finishes (follow the *progress* link in the save message).

**If you both save at nearly the same time**, the second save notices. If you changed different
sites, the editor offers to combine both sets of changes. If you both changed the same site, it
stops, explains what happened, lets you download your version, and reloads the latest one so you
can redo your edit.

## On your own computer

```sh
cd current
make edit          # or: python3 tools/editor_server.py
```

This opens <http://localhost:6882/editor/> (Ctrl-C in the terminal stops it).

**Important:** `git pull` before `make edit`, and commit and push afterwards. Otherwise your local
edits and the web edits will diverge.

The same applies to editing the file by hand.

## What the editor does

Both versions work the same way. In the editor you can:

- **Add** a site (`+ Add a site`), **delete** one (click *Delete site* twice), or **reorder** them
  with *Move up / Move down*. The order is the gallery order on the map.
- Set the **location** by clicking the map, dragging the pin, searching an address, or pasting
  `47.5605, -122.2873` (as copied from Google Maps) into the latitude box.
- **Thumbnail crop**: gallery cards are short and wide, so tall photos lose their top and bottom.
  Pick *Top* or *Upper* to keep heads in view; the card-shaped previews show the result.
- **Upload an image**: it is resized to 1600 px with a 400 px thumbnail, location metadata is
  stripped, and both are saved in `media/` (existing files are never overwritten).
- Write the **description** with a live preview that uses exactly the same rendering as the map.
- **Save** (or Ctrl/Cmd-S). Locally, the previous version of `sites.yaml` is copied to `data/backups/`
  first (last 50 kept). On the web, every save is a commit, so GitHub keeps every version.

### Checks

Each site shows its problems at the top of the form; the list on the left shows counts.

| Level | Examples | Effect |
|---|---|---|
| Error | missing title or coordinates, duplicate title, latitude/longitude swapped, missing minus sign | blocks saving |
| Check | artist or category spelled almost like an existing one (e.g. *Martin Oliver* vs *Marvin Oliver*, *Salmom* vs *Salmon*), image file not found, image over 800 KB, broken/unbalanced HTML, links without `https://`, tags the map will strip, location outside the Puget Sound area | saved, but take a look |
| Note | sites less than 20 m apart, new category, no alt text | informational |

The region box and thresholds are at the top of `editor/qc.js`.

If `sites.yaml` changes underneath you (a web save, or a hand edit while the local editor is open),
the editor merges or stops as described above rather than overwriting.

## By hand

`sites.yaml` is plain text; the comment at the top explains the fields. In `description`,
a blank line starts a new paragraph and a single line break becomes a line break. HTML is
allowed: `<a href="https://...">`, `<em>`, `<strong>`, `<ul><li>`, `<blockquote>`.

## Command-line checks

- `python3 tools/check_sites.py data/sites.yaml` runs the blocking checks. The publish Action runs
  them too and refuses to publish a broken file.
- `python3 tools/make_images.py audit data/sites.yaml .` lists missing or oversized images.

## Publishing the editor (one-time setup)

The Action in `.github/workflows/publish-storymap.yml` copies `index.html`, `scripts/`, `css/`,
`data/sites.yaml`, `media/` and `editor/` to pshannon.net whenever `current/` changes on `main`.
It needs an SSH key that can log in to pshannon.net.

1. **Make a deploy key** (on your Mac; no passphrase, used only for this):
   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/storymap_deploy -N "" -C "github-actions storymap"
   ssh-copy-id -i ~/.ssh/storymap_deploy.pub paulshannnon@pshannon.net
   ssh -i ~/.ssh/storymap_deploy paulshannnon@pshannon.net echo it works
   ```
   (Use the same login as `DEST` in the makefile. If `ssh-copy-id` is missing, append the `.pub`
   file to `~/.ssh/authorized_keys` on the server.)

2. **Give it to GitHub** as three repository secrets. Either go to *Settings → Secrets and variables
   → Actions → New repository secret*, or use the `gh` CLI from the repo folder:
   ```sh
   gh secret set DEPLOY_SSH_KEY < ~/.ssh/storymap_deploy
   ssh-keyscan pshannon.net | gh secret set DEPLOY_KNOWN_HOSTS
   gh secret set DEPLOY_DEST --body "paulshannnon@pshannon.net:public_html/pshannon.net/storymap"
   ```

3. **Publish once**: push to `main` (or use *Actions → Publish storymap → Run workflow*). When it
   is green, the editor is live at <https://pshannon.net/storymap/editor/>.

4. **Add Crisca**: *Settings → Collaborators → Add people*. Once she accepts, she makes a classic
   token with only `public_repo` ticked and signs in. Paul can use a fine-grained token limited to
   this repository with *Contents: read and write*.

The editor page itself is public, but without a token that can write to the repository it is
read-only. To revoke someone's access, remove them as a collaborator or delete the token on GitHub.

`make publish` still works for publishing by hand from your computer.
