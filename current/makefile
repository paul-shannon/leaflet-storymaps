default:
	@echo venv
	@echo server
	@echo edit
	@echo local
	@echo check
	@echo thumbs
	@echo pid
	@echo view
	@echo view-remote
	@echo publish

venv:
	@echo source /Users/paul/github/slexil2/py3119slexil/bin/activate

PORT =  6881

server:
	python -m http.server $(PORT) &

pid:
	lsof -i -n -P | grep $(PORT)

EDIT_PORT = 6882

# local site editor: add, edit, delete sites in data/sites.yaml (Ctrl-C to stop)
edit:
	@(sleep 1; open http://localhost:$(EDIT_PORT)/editor/) &
	python3 tools/editor_server.py --port $(EDIT_PORT) &

view:
	open http://localhost:$(PORT)/index.html

# check data/sites.yaml, start the local server if it isn't running, open the map.
# No build step: the map reads data/sites.yaml each time the page loads, so just reload after an edit.
local: check
	@lsof -i :$(PORT) -sTCP:LISTEN >/dev/null 2>&1 || (python3 -m http.server $(PORT) >/dev/null 2>&1 &)
	@sleep 1
	open http://localhost:$(PORT)/index.html

# the checks the publish Action runs: titles, coordinates, image files
check:
	python3 tools/check_sites.py data/sites.yaml

# remake every site's thumbnail (400 px JPEG) from its full image, and point sites.yaml at them
thumbs:
	python3 tools/make_thumbs.py

view-remote:
	open http://pshannon.net/storymap


DEST=paulshannnon@pshannon.net:public_html/pshannon.net/storymap

publish:
	scp index.html .htaccess $(DEST)/
	rsync -a scripts/ $(DEST)/scripts
	rsync -a data/sites.yaml $(DEST)/data/
	rsync css/adaptive.css $(DEST)/css/adaptive.css
	rsync -a media/ $(DEST)/media/
	rsync -a editor/ $(DEST)/editor/
