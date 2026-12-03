import { pathToFileURL } from 'node:url'

import { satisfies } from 'verkit'

import type { DependencyRequirement } from './dependencies'
import { packageName, resolvePackage, sdkEntry, type PackageInfo } from './resolve'

export interface DependencyDiagnostic extends DependencyRequirement {
    status: 'satisfied' | 'missing' | 'incompatible' | 'unresolved' | 'unknown'
    range?: string
    version?: string
}

/** Resolution and version inspection are silent, even for uncertain aliases and optional operations. */
export const diagnoseDependencies = (
    sdk: PackageInfo,
    requirements: DependencyRequirement[],
    aliases: Record<string, string> = {},
    shims: readonly string[] = [],
): DependencyDiagnostic[] =>
    requirements.map((requirement) => {
        const range = sdk.manifest.peerDependencies?.[packageName(requirement.dependency)]
        const base = { ...requirement, ...(range ? { range } : {}) }
        if (requirement.necessity !== 'required') return { ...base, status: 'unknown' }
        if (
            Object.keys(aliases).some(
                (alias) =>
                    !shims.includes(alias) &&
                    (requirement.dependency === alias || requirement.dependency.startsWith(`${alias}/`)),
            )
        ) {
            return { ...base, status: 'unknown' }
        }
        const resolved = resolvePackage(
            requirement.dependency,
            pathToFileURL(sdkEntry(sdk, requirement.subpath)),
            requirement.conditions,
        )
        if (resolved.status !== 'resolved') return { ...base, status: resolved.status }
        const version = resolved.package.manifest.version
        if (!version || !range) return { ...base, status: 'unknown' }
        try {
            return { ...base, version, status: satisfies(version, range) ? 'satisfied' : 'incompatible' }
        } catch {
            return { ...base, status: 'unknown' }
        }
    })

export interface DependencyIssues {
    message: string
    /** Installable `name@range` specifiers for missing or incompatible dependencies. */
    packages: string[]
}

/** Return confirmed problems not yet reported; the caller retains `previous` across restarts. */
export const dependencyIssues = (
    diagnostics: DependencyDiagnostic[],
    previous: Set<string>,
): DependencyIssues | undefined => {
    const issues = new Map(
        diagnostics
            .filter(
                (entry) =>
                    entry.necessity === 'required' &&
                    (entry.status === 'missing' || entry.status === 'incompatible' || entry.status === 'unresolved'),
            )
            .map((entry) => [
                JSON.stringify([
                    entry.storage,
                    entry.subpath,
                    entry.dependency,
                    entry.status,
                    entry.range,
                    entry.version,
                ]),
                entry,
            ]),
    )
    const fresh = [...issues].filter(([key]) => !previous.has(key)).map(([, entry]) => entry)
    previous.clear()
    for (const key of issues.keys()) previous.add(key)
    if (!fresh.length) return undefined
    const lines = fresh.map((entry) => {
        const scope = entry.storage === undefined ? entry.subpath : `${entry.storage} (${entry.subpath})`
        const advice =
            entry.status === 'unresolved'
                ? 'check its public exports and aliases'
                : `install a version matching ${entry.range}`
        return `${scope}: ${entry.dependency} ${entry.status}${entry.version ? ` (${entry.version})` : ''}; ${advice}`
    })
    const packages = fresh
        .filter((entry) => entry.status !== 'unresolved')
        .map((entry) =>
            entry.range ? `${packageName(entry.dependency)}@${entry.range}` : packageName(entry.dependency),
        )
    return { message: [...new Set(lines)].join('\n'), packages: [...new Set(packages)] }
}
const sessions = new Map<string, Set<string>>()
export const dependencySession = (root: string): Set<string> => {
    let state = sessions.get(root)
    if (!state) {
        state = new Set()
        sessions.set(root, state)
    }
    return state
}

const unconfiguredSessions = new Set<string>()

/** Keep an unchanged missing-storage warning quiet across development rebuilds. */
export const reportStorageConfiguration = (
    configPath: string,
    unconfigured: boolean,
    development: boolean,
    warn: (message: string) => void,
): void => {
    if (!unconfigured) {
        unconfiguredSessions.delete(configPath)
        return
    }
    if (development && unconfiguredSessions.has(configPath)) return
    if (development) unconfiguredSessions.add(configPath)
    warn(
        `[nuxt-files-sdk:not-configured] No storage is configured. Set storage in ${configPath} with defineFilesConfig({ storage: { adapter: 'fs', config: { root: '.data/files' } } }). Files integration is inactive until storage is configured.`,
    )
}
