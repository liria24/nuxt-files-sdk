import type { StorageConfig } from '../config'
import { runtimeDiagnostics } from './diagnostics'

export interface StorageEntry {
    name: string | undefined
    storage: StorageConfig
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
const isStorage = (value: unknown): value is StorageConfig =>
    isObject(value) && (typeof value.adapter === 'string' || typeof value.adapter === 'function')

/** Validate one resolved config without selecting an environment or evaluating provider options. */
export const normalizeFilesConfig = (config: unknown): Map<string | undefined, StorageEntry> => {
    if (!isObject(config))
        throw runtimeDiagnostics.NUXT_FILES_INVALID_CONFIG({ reason: 'Files configuration must be an object.' })
    const { storage } = config
    if (!isObject(storage))
        throw runtimeDiagnostics.NUXT_FILES_INVALID_CONFIG({ reason: 'At least one storage is required.' })
    const entries = new Map<string | undefined, StorageEntry>()
    if (isStorage(storage)) {
        entries.set(undefined, { name: undefined, storage })
    } else {
        if (!Object.keys(storage).length)
            throw runtimeDiagnostics.NUXT_FILES_INVALID_CONFIG({ reason: 'At least one storage is required.' })
        for (const [name, value] of Object.entries(storage)) {
            if (!isStorage(value))
                throw runtimeDiagnostics.NUXT_FILES_INVALID_CONFIG({ reason: `Invalid storage "${name}".` })
            entries.set(name, { name, storage: value })
        }
    }
    return entries
}
