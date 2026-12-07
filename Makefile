.PHONY: check format lint verify

check:
	uvx ruff@0.17.6 check .
	uvx ruff@0.17.6 format --check .
	cd web && pnpm exec tsc --noEmit && pnpm build

lint:
	uvx ruff@0.17.6 check .

format:
	uvx ruff@0.17.6 format .

verify:
	./scripts/verify.sh
