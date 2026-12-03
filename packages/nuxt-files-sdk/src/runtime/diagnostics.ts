import { defineDiagnostics } from 'nostics'

/** Each code links to its section of the error-code reference. */
export const errorDocs = (code: string): string =>
    `https://nuxt-files-sdk.liria.me/reference/error-codes#${code.toLowerCase()}`

/** Errors raised by the server runtime; kept small because this catalog ships in server bundles. */
export const runtimeDiagnostics = /* @__PURE__ */ defineDiagnostics({
    docsBase: errorDocs,
    codes: {
        NUXT_FILES_NOT_CONFIGURED: {
            why: 'The Files registry has not been configured.',
            fix: 'Configure storage in files.config.ts and call Files from server code. Standalone Nitro must register nuxt-files-sdk/nitro.',
        },
        NUXT_FILES_INVALID_CONFIG: {
            why: ({ reason }: { reason: string }) => reason,
            fix: 'Set storage to one { adapter, config } entry or to a record of named entries.',
        },
        NUXT_FILES_STORAGE_NAME_REQUIRED: {
            why: 'Multiple storages are configured, so a storage name is required.',
            fix: "Pass a configured name, for example useServerFiles('uploads').",
        },
        NUXT_FILES_UNKNOWN_STORAGE: {
            why: ({ name }: { name?: string | undefined }) =>
                name === undefined ? 'No storage was selected.' : `Unknown storage "${name}".`,
            fix: 'Use a storage name defined in files.config.ts.',
        },
        NUXT_FILES_CIRCULAR_INITIALIZATION: {
            why: ({ name }: { name?: string | undefined }) =>
                `Circular storage dependency${name === undefined ? '' : ` at "${name}"`}.`,
            fix: 'A plugin resolver must not request the storage that is being created.',
        },
        NUXT_FILES_ADAPTER_NOT_GENERATED: {
            why: ({ adapter }: { adapter: string }) => `Adapter "${adapter}" is not available in this build.`,
            fix: 'Select the adapter in the active environment of files.config.ts, then rebuild.',
        },
        NUXT_FILES_ASYNC_CONFIG: {
            why: 'Storage config functions must be synchronous.',
            fix: 'Return provider options directly from the config function.',
        },
        NUXT_FILES_GATEWAY_SECRET: {
            why: 'Standalone Nitro requires route.secret or FILES_API_SECRET.',
            fix: 'Set FILES_API_SECRET at runtime, or pass route.secret from a runtime source.',
        },
    },
})
