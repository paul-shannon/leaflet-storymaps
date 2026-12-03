default:
	@echo venv
	@echo server
	@echo edit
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
	python3 tools/editor_server.py --port $(EDIT_PORT)

view:
	open http://localhost:$(PORT)/index.html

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
