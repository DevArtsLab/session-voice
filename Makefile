.PHONY: check format lint verify diagrams lint-diagrams showcase doc-page install test validate

check:
	.venv/bin/ruff check .
	.venv/bin/ruff format --check .
	cd web && pnpm exec tsc --noEmit && pnpm build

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

showcase:
	python3 scripts/build_showcase.py

doc-page:
	python3 scripts/build_showcase.py --mode doc --out notes/readme.html

install:
	uv sync

test:
	.venv/bin/python -m pytest || [ $$? = 5 ]

validate: check test
