import { isObject } from '../runtime/normalize'

const merge = (override: unknown, base: unknown, scope?: 'root' | 'storage' | 'entry'): unknown => {
    if (override === undefined) return base
    if (!isObject(override) || !isObject(base)) return override
    const adapter = override.adapter ?? base.adapter
    const storageEntry =
        scope === 'entry' || (scope === 'storage' && (typeof adapter === 'string' || typeof adapter === 'function'))
    const providerChanged = storageEntry && 'adapter' in override && override.adapter !== base.adapter
    const result: Record<string, unknown> = { ...base }
    if (providerChanged) delete result.config
    for (const [key, value] of Object.entries(override)) {
        result[key] = merge(
            value,
            result[key],
            scope === 'root' && key === 'storage'
                ? 'storage'
                : scope === 'storage' && !storageEntry
                  ? 'entry'
                  : undefined,
        )
    }
    return result
}

/** Merge with Files provider boundaries and replacement arrays. Sources are highest priority first. */
export const mergeFilesConfig = (...sources: unknown[]): Record<string, unknown> =>
    sources.reduceRight<Record<string, unknown>>((base, source) => {
        const value = merge(source, base, 'root')
        return isObject(value) ? value : base
    }, {})

/**
 * Apply environment overrides to a raw config, at build time and in the generated runtime alike.
 * Later environments win, and `$env.<name>` wins over `$<name>`.
 */
export const selectFilesEnvironment = (
    raw: Record<string, unknown>,
    environments: readonly string[],
): Record<string, unknown> => {
    const named = isObject(raw.$env) ? raw.$env : {}
    return mergeFilesConfig(
        ...environments.flatMap((name) => [raw[`$${name}`], named[name]]).toReversed(),
        Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith('$'))),
    )
}
