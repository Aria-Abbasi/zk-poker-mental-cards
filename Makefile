PYTHON ?= python3
NPM ?= npm
PORT ?= 8765

.PHONY: install test typecheck lint run web-build signaling

install:
	$(PYTHON) -m pip install -e ".[dev]"
	cd web && $(NPM) install --no-audit --no-fund

test:
	$(PYTHON) -m pytest -q
	cd web && $(NPM) run test

typecheck:
	cd web && $(NPM) run typecheck

lint:
	$(PYTHON) -m ruff check .
	cd web && $(NPM) run typecheck

run: signaling

signaling:
	$(PYTHON) -m uvicorn signaling.server:app --host 0.0.0.0 --port $(PORT)

web:
	cd web && $(NPM) run dev

web-build:
	cd web && $(NPM) run build
