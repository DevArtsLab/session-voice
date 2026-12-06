check:
	cd web && pnpm exec tsc --noEmit && pnpm build

verify:
	./scripts/verify.sh
