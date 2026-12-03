---
name: verify-release
description: Verify nuxt-files-sdk changes, diagnose its local or CI test failures, and assess release readiness using the repository's test projects and exact packed-artifact checks. Use for this repository's verification or release review, not to publish a release without authorization.
---

# Verify nuxt-files-sdk

Work from the repository root. Read [AGENTS.md](../../../AGENTS.md), the manifests, lockfiles and `.github/workflows/ci.yml` for current versions and compatibility selections; do not copy them into reports as fixed guidance.

## Local checks

- `bun run check` runs format, lint, workspace and unused checks, typecheck, every test project and the docs build. For a narrow failure, start with the affected `test:*` script in `package.json`, then run the broader checks before claiming completion. Never substitute `bun test` for `bun run test`.
- Heavy projects share fixture builds and run serially. Stable fixtures install with frozen lockfiles; the Nuxt 5 nightly fixture resolves separately and may change its lockfile. Review any resulting diff instead of committing it silently.
- After changing the package manifest or the owned SDK, run `bun run deps:sync` (optional peers plus fixture locks), then the packed consumer matrix.
- Root typecheck is not enough: real prepare/typecheck/build flows, fixture examples and negative type cases must pass against generated declarations.
- Use fixture dummy secrets only. Secret scans cover generated files, outputs, tarballs and logs.

## Packed artifact and compatibility

- `bun run test:package` checks archive metadata, publint and ATTW. `bun run test:compatibility` installs frozen consumers (`NUXT_FILES_CONSUMER_SMOKE=1` for the short package-manager matrix); `bun run test:cli` runs one real Nuxt CLI session; `bun run test:consumer` runs all three.
- For the minimum and latest-supported rows of CI's boundary matrix, set `NUXT_FILES_NUXT_VERSION` and `NUXT_FILES_NITRO2_VERSION` to that row, run `bun run test:compatibility`, and restore the environment. Use the same `NUXT_FILES_TARBALL` for every row and package manager.
- Consumer locks in `test/consumer/locks/` use an archive placeholder bound to the current archive at install time. After fixture or package dependency changes, regenerate them with `NUXT_FILES_UPDATE_LOCKS=1 bun run test:compatibility` (plus `test:cli` for pnpm), review the diff, and rerun without the flag. Never set the flag in CI.
- Given a release archive, set `NUXT_FILES_TARBALL` to its absolute path and run `bun run test:consumer`; the archive must be installed without rebuilding and keep its SHA-256.
- `bun run test:size` enforces bundle budgets on complete fixture outputs. `bun run benchmark:integration /absolute/report.json` records startup, generation and size measurements; compare only equivalent machines, toolchains and transports, and report each metric separately.

## CI and release

- `packages/nuxt-files-sdk/package.json` version is owned by `uppt`; never edit it manually.
- Inspect the failing commit and first failed job before changing workflow logic. Every blocking job must be a direct `ci-ok` dependency.
- `.github/workflows/release.yml` is the release procedure: successful push CI for the tagged SHA, exact `uppt/pack` archive verification, then publication of that archive. Do not trigger a tag, push or publish unless asked.
- Finish with the commands run and their results, material warnings, and what was not run. Distinguish local results from remote CI and publication readiness.
