# Repository guide

## Sources of truth

- Versions and compatibility ranges live in `package.json`, fixture manifests, lockfiles, and `.github/workflows/ci.yml`, not prose. CI reads Bun from the root `packageManager` field.
- Vite+ owns formatting, linting, tests and package builds (`vite.config.ts`). Run `bun run test` or a `test:*` script, never `bun test`.
- Tests live under `test/`. Test integration-owned behavior: resolution, aliases, configuration, generation, diagnostics, lifecycle and framework wiring. Do not re-test Files SDK operations, token validation, request conversion, framework CLIs, or the test harness itself.
- Canonical public examples live in `test/fixtures/nuxt4/`; generated-type tests compile them locally and in a packed consumer. Keep `docs/content/` aligned with those fixtures and the source types. README is a short entry point to the docs site.
- The docs app reads `docs/content/` from the filesystem in development and from an immutable GitHub commit through `comark-content` in production. Content-only commits must not require a deploy; validate a revision before switching to it and scope Cloudflare KV keys by parser version and commit SHA.
- Use `.agents/skills/verify-release/SKILL.md` for verification and release procedures.

## Architecture and invariants

- `integration/shared.ts` owns configuration preparation, change detection, development watching, dependency requirements and generated runtime sources for both Nuxt and standalone Nitro. `integration/nuxt.ts` and `integration/nitro.ts` keep only framework registration, hooks, externals and compatibility shims. Generated import paths use forward slashes.
- Nuxt uses its public server APIs and generated templates; explicit runtime imports and server auto-imports share one registry import graph. Do not add a Nuxt Nitro startup plugin. Nitro 2's tree-shaking treats generated modules as side-effect free, so templates must reference the registry binding, never rely on a bare import. Standalone Nitro keeps its native plugin lifecycle.
- Build-time and runtime environment selection use the same `selectFilesEnvironment`. Resolve `$development`, `$production`, `$test`, `$prerender` and `$env.<name>` before normalization and provider discovery; later environments and `$env.<name>` win.
- Missing or empty configuration and absent, null or empty storage warn once and skip integration without blocking prepare, dev or build; storage that exists only in another environment is skipped silently; malformed configuration is an error. Other environments' providers are never generated.
- Generate static imports only for providers used by the active mode. Keep credentials and provider construction lazy until `useServerFiles`; never add an all-provider fallback loader. Do not override a consuming app's Nitro minify setting.
- `useServerFiles` constructs and memoizes the selected native client synchronously; failed construction is not cached. Single storage allows unnamed access; multiple storages always require a name. Never switch provider after a construction or operation failure. Environment overrides keep unspecified common options, plugins and hooks; changing adapter replaces provider config.
- Native environment keys and aliases take priority over `NUXT_` aliases. Inject only the selected provider's declared keys during construction and remove them afterwards.
- Keep native error identity and user-before-bridge hook order; a hook rejection must not replace an operation result.
- Authorization callbacks receive the public `RequestEvent` with the original Request, URL, context, response and signal; standalone Nitro adapts to it. Forwarding a signal does not prove client-disconnect cancellation.
- Resolve Gateway secrets on the server at runtime: route secret, then `FILES_API_SECRET`, then a purpose-derived Nuxt `appSecret`. Standalone Nitro requires an explicit secret. Never serialize resolved secrets or accept old SDK tokens.
- Preserve the root/config/nitro/runtime entrypoints. Consumers import `#files-sdk` and its public subpaths; package code may import the owned `files-sdk`. Resolve the owned SDK from this package, optional peers from their SDK importer, and user imports from their configuration module. Do not rely on hoisting, override bare `files-sdk`, or expose private SDK directories. Layers affect import origins, not config discovery.
- `scripts/sync-optional-peers.ts` mirrors only the optional peers a storage configuration can load (provider registry peers, S3 multipart, storage-plugin peers, `vue`); prepack checks it. Never mutate a consumer manifest.
- Dependency diagnostics are static: never run resolvers, factories or credential discovery. Report only confirmed problems, once per unchanged development state; unknown runtime conditions stay silent.
- Module errors and warnings are nostics diagnostics with `NUXT_FILES_*` codes: build-time codes in `src/diagnostics.ts`, server-runtime codes in `src/runtime/diagnostics.ts` (shipped in server bundles, keep it small). Every code has a section in `docs/content/4.reference/5.error-codes.md`. Throw diagnostics; print warnings with `formatDiagnostic`. Never wrap native Files SDK or user-config errors.
- Development uses one shared DevFrame UI and a metadata-only snapshot from the Nitro worker. Production, module opt-out and disabled DevTools stay inactive. Snapshots never expose storage config, credentials or file contents. DevTools v3 (still bundled by Nuxt 4) and v4 hosts are both supported.
- Generated declarations augment the public runtime entrypoint and the installed Nitro hook namespace. Standalone Nitro fixtures use native commands without Nuxt.

## Verification boundaries

- Keep GitHub's default CodeQL setup for JavaScript/TypeScript and Actions.
- `ci-ok` directly awaits every blocking job and accepts only `success`; experimental jobs (Nuxt 5 nightly, Vite server builder) are visible but non-blocking. Required checks also run for documentation and workflow changes.
- Stable Nuxt/Nitro, Nuxt prereleases and non-Nitro builders are separate targets. The Vite server builder supports basic Files SSR only; configured Gateway routes must fail clearly there.
- Release verifies successful push CI for the tagged commit, then tests the exact `uppt/pack` archive through `NUXT_FILES_TARBALL` without rebuilding, and publishes that same archive with an unchanged SHA-256.
- Package checks cover exports, declarations, dependency boundaries, publint/ATTW, contents, packed consumers (bun/npm/pnpm, minimum and latest supported versions) and secret absence.
- Bundle budgets are complete fixture outputs, enforced in `test/bundle/bundle.test.ts`; do not loosen them to hide regressions. Outputs exclude unused Vue, production DevFrame, Nuxt Kit in Nitro-only apps, unused plugins and providers, and cloud SDKs in fs-only apps.
- CI does not prove real cloud credentials, every deploy preset, application authorization, or full interactive GUI behavior. Application-facing file UIs, MCP and advanced telemetry are out of scope.
