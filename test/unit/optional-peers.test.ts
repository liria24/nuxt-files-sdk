import { expect, test } from 'vite-plus/test'

import { resolveOwnedSdk } from '../../packages/nuxt-files-sdk/src/integration/resolve'
import { storageOptionalPeers, synchronizeOptionalPeers } from '../../scripts/sync-optional-peers'

test('synchronizes selected upstream optional peers without rewriting independent dependencies', () => {
    const manifest = {
        name: 'nuxt-files-sdk',
        version: '1.0.0',
        dependencies: { independent: '^1' },
        peerDependencies: { old: '^1', changed: '^1', required: '^1' },
        peerDependenciesMeta: { old: { optional: true }, changed: { optional: true } },
        filesSdkOptionalPeers: { version: '2.6.1', keys: ['old', 'changed'] },
    }
    const sdk = {
        name: 'files-sdk',
        version: '2.6.2',
        dependencies: { old: '^2' },
        optionalDependencies: { optional: '^1' },
        peerDependencies: { changed: '^2', added: '^3', required: '^1', framework: '^4' },
        peerDependenciesMeta: { changed: { optional: true }, added: { optional: true }, framework: { optional: true } },
    }
    const selected = new Set(['changed', 'added', 'required'])
    const result = synchronizeOptionalPeers(manifest, sdk, selected)
    expect(result.peerDependencies).toEqual({ added: '^3', changed: '^2', required: '^1' })
    expect(result.peerDependenciesMeta).toEqual({ added: { optional: true }, changed: { optional: true } })
    expect(result.filesSdkOptionalPeers).toEqual({ version: '2.6.2', keys: ['added', 'changed'] })
    expect(result.dependencies).toEqual(manifest.dependencies)
    expect(manifest.peerDependencies.old).toBe('^1')
    expect(synchronizeOptionalPeers(result, sdk, selected)).toEqual(result)
    expect(() =>
        synchronizeOptionalPeers({ ...manifest, filesSdkOptionalPeers: { version: '', keys: [] } }, sdk, selected),
    ).toThrow('changed')
    expect(() => synchronizeOptionalPeers({ ...manifest, dependencies: { added: '^3' } }, sdk, selected)).toThrow(
        'added',
    )
})

test('storage peers cover provider engines, plugins and auto-imported composables, not framework integrations', async () => {
    const peers = await storageOptionalPeers(resolveOwnedSdk())
    for (const name of ['@aws-sdk/client-s3', '@aws-sdk/lib-storage', '@opentelemetry/api', 'firebase-admin', 'vue'])
        expect(peers, name).toContain(name)
    for (const name of ['next', 'react', 'astro', 'openai', 'zod']) expect(peers, name).not.toContain(name)
})
