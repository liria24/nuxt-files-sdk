import { defineDiagnostics } from 'nostics'

import { errorDocs } from './runtime/diagnostics'

/**
 * Errors and warnings raised while Nuxt or Nitro prepares Files. Nuxt's CLI prints a thrown
 * `NUXT_*` diagnostic with its fix and docs link; loggers print warnings through `formatDiagnostic`.
 */
export const diagnostics = /* @__PURE__ */ defineDiagnostics({
    docsBase: errorDocs,
    codes: {
        NUXT_FILES_NO_STORAGE: {
            why: ({ configPath }: { configPath: string }) =>
                `No storage is configured in ${configPath}. Files integration is inactive.`,
            fix: "Set storage with defineFilesConfig({ storage: { adapter: 'fs', config: { root: '.data/files' } } }).",
        },
        NUXT_FILES_CONFIG_SOURCE: {
            why: ({ reason }: { reason: string }) => reason,
            fix: 'Default-export a static object literal from files.config.ts, optionally wrapped in defineFilesConfig().',
        },
        NUXT_FILES_CONFIG_CHANGED: {
            why: 'Files configuration changed during preparation.',
            fix: 'Retry preparation once the configuration files are saved.',
        },
        NUXT_FILES_UNKNOWN_ADAPTER: {
            why: ({ adapter }: { adapter: string }) => `Unknown adapter "${adapter}".`,
            fix: 'Use a Files SDK provider slug or an adapter factory.',
        },
        NUXT_FILES_INVALID_ROUTE: {
            why: ({ reason }: { reason: string }) => reason,
            fix: 'Give each Gateway route a unique static absolute path and, when set, an authorize function.',
        },
        NUXT_FILES_ROUTE_STORAGE: {
            why: ({ path }: { path: string }) => `Invalid storage for route "${path}".`,
            fix: 'Omit storage for a single storage; with named storages, set a configured name.',
        },
        NUXT_FILES_GATEWAY_UNAVAILABLE: {
            why: 'The selected server builder cannot mount Files Gateway routes.',
            fix: 'Remove routes from files.config.ts or use a Nitro server builder.',
        },
        NUXT_FILES_DEVTOOLS_UNAVAILABLE: {
            why: 'Files DevTools is unavailable with this server builder. The basic Files runtime remains enabled.',
            fix: 'Use a Nitro server builder, or set files.devtools to false.',
        },
        NUXT_FILES_DEPENDENCIES: {
            why: ({ details }: { details: string; command?: string | undefined }) =>
                `Confirmed dependency problems:\n${details}`,
            fix: ({ command }: { details: string; command?: string | undefined }) => command ?? '',
        },
        NUXT_FILES_SDK_RESOLUTION: {
            why: 'The owned Files SDK dependency could not be resolved.',
            fix: 'Reinstall dependencies so nuxt-files-sdk can resolve its files-sdk dependency.',
        },
        NUXT_FILES_SDK_EXPORTS: {
            why: ({ reason }: { reason: string }) => reason,
            fix: 'Install the files-sdk version that nuxt-files-sdk depends on.',
        },
        NUXT_FILES_RESERVED_ALIAS: {
            why: ({ alias }: { alias: string }) => `${alias} must refer to the owned Files SDK.`,
            fix: 'Remove the custom #files-sdk alias; the module provides it.',
        },
    },
})
