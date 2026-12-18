.PHONY: check format lint verify diagrams lint-diagrams showcase showcase-meta doc-page install test validate

check:
	.venv/bin/ruff check .
	.venv/bin/ruff format --check .
	python3 scripts/build_showcase_meta.py --check
	cd web && corepack pnpm build && corepack pnpm exec tsc --noEmit

lint:
	.venv/bin/ruff check .

format:
	.venv/bin/ruff format .

verify:
	./scripts/verify.sh

diagrams:
	python3 scripts/gen-arch-diagrams.py

lint-diagrams:
	@for d in "$$AGENT_CONFIG_HOME/skills" .agents/skills ../.agents/skills ../../.agents/skills "$$HOME/.agents/skills"; do \
		s="$$d/devartslab-arch-diagram/scripts/lint-diagrams.py"; \
		if [ -f "$$s" ]; then python3 "$$s" docs/diagrams; exit; fi; \
	done; echo "devartslab-arch-diagram skill not installed" >&2; exit 1

showcase-meta:
	python3 scripts/build_showcase_meta.py

showcase:
	python3 scripts/build_showcase.py

doc-page:
	python3 scripts/build_showcase.py --mode doc --out notes/readme.html

install:
	uv sync

test:
	.venv/bin/python -m pytest || [ $$? = 5 ]

validate: check test
