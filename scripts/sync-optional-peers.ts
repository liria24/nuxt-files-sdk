import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    resolveOwnedSdk,
    sdkEntry,
    type PackageInfo,
    type PackageManifest,
} from '../packages/nuxt-files-sdk/src/integration/resolve'

interface ManagedManifest extends PackageManifest {
    filesSdkOptionalPeers?: { version: string; keys: string[] }
}

/** Peers outside the provider registry that storage config or the module's auto-imports can load. */
const storagePeers = [
    '@aws-sdk/lib-storage', // S3-family multipart, progress and unknown-length uploads
    '@opentelemetry/api', // the tracing storage plugin
    'vue', // the #files-sdk/vue composables the module auto-imports
]

/** Optional peers of the owned SDK that a Nuxt or Nitro storage configuration can load. */
export const storageOptionalPeers = async (sdk: PackageInfo): Promise<Set<string>> => {
    const providers: typeof import('files-sdk/providers') = await import(
        pathToFileURL(sdkEntry(sdk, 'files-sdk/providers')).href
    )
    const { PROVIDER_NAMES, getProvider } = providers
    return new Set([...PROVIDER_NAMES.flatMap((name) => getProvider(name)?.peerDeps ?? []), ...storagePeers])
}

/** Only entries previously managed here may be removed or have their ranges replaced. */
export const synchronizeOptionalPeers = (
    manifest: ManagedManifest,
    sdk: PackageManifest,
    selected: ReadonlySet<string>,
): ManagedManifest => {
    const result = structuredClone(manifest)
    const peers = (result.peerDependencies ??= {})
    const meta = (result.peerDependenciesMeta ??= {})
    const managed = new Set(result.filesSdkOptionalPeers?.keys)
    const upstream = Object.entries(sdk.peerDependencies ?? {}).filter(
        ([name]) => selected.has(name) && sdk.peerDependenciesMeta?.[name]?.optional,
    )
    for (const [name, range] of upstream) {
        if (
            result.dependencies?.[name] ||
            result.optionalDependencies?.[name] ||
            (!managed.has(name) &&
                peers[name] !== undefined &&
                (peers[name] !== range || meta[name]?.optional !== true))
        )
            throw new Error(`Optional peer synchronization conflicts with independent declaration: ${name}`)
    }
    for (const name of managed) {
        delete peers[name]
        delete meta[name]
    }
    for (const [name, range] of upstream) {
        peers[name] = range
        meta[name] = { optional: true }
    }
    result.peerDependencies = Object.fromEntries(Object.entries(peers).toSorted(([a], [b]) => a.localeCompare(b)))
    result.peerDependenciesMeta = Object.fromEntries(Object.entries(meta).toSorted(([a], [b]) => a.localeCompare(b)))
    result.filesSdkOptionalPeers = { version: sdk.version, keys: upstream.map(([name]) => name).toSorted() }
    return result
}

if (import.meta.main) {
    const mode = process.argv[2]
    if (mode !== '--write' && mode !== '--check') throw new Error('Use --write or --check.')
    const path = fileURLToPath(new URL('../packages/nuxt-files-sdk/package.json', import.meta.url))
    const source = await readFile(path, 'utf8')
    const manifest: ManagedManifest = JSON.parse(source)
    const sdk = resolveOwnedSdk()
    const synced = synchronizeOptionalPeers(manifest, sdk.manifest, await storageOptionalPeers(sdk))
    if (mode === '--write') await writeFile(path, `${JSON.stringify(synced, null, 4)}\n`)
    else if (JSON.stringify(manifest) !== JSON.stringify(synced)) {
        throw new Error('Files SDK optional peers are out of sync. Run bun run peers:sync --write.')
    }
}
