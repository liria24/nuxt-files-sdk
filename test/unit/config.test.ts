import type { ProviderSlug } from 'files-sdk'
import { fs } from 'files-sdk/fs'
import type { FsAdapter } from 'files-sdk/fs'
import type { MemoryAdapter } from 'files-sdk/memory'
import type { R2Adapter } from 'files-sdk/r2'
import type { RailwayAdapter } from 'files-sdk/railway'
import type { RustfsAdapter } from 'files-sdk/rustfs'
import { versioning } from 'files-sdk/versioning'
import { describe, expectTypeOf, test } from 'vite-plus/test'

import { defineFilesConfig, type FilesConfigInput, type StorageConfig } from '../../packages/nuxt-files-sdk/src/config'
import type { ProviderFactories } from '../../packages/nuxt-files-sdk/src/runtime/provider-types'
import {
    FilesRegistry,
    type SingleStorage,
    type StorageRegistry,
} from '../../packages/nuxt-files-sdk/src/runtime/registry'

// These are compile-time contracts: root typecheck evaluates expectTypeOf and @ts-expect-error.
describe('configuration types', () => {
    test('covers every native provider and preserves Railway adapter types', () => {
        expectTypeOf<keyof ProviderFactories>().toEqualTypeOf<ProviderSlug>()
        const config = defineFilesConfig({ storage: { adapter: 'railway', config: { bucket: 'files' } } })
        expectTypeOf<SingleStorage<typeof config>['adapter']>().toEqualTypeOf<RailwayAdapter>()
    })

    test('accepts unconfigured storage in base and environment inputs', () => {
        defineFilesConfig({})
        defineFilesConfig({ storage: {} })
        defineFilesConfig({ storage: null, $development: { storage: null } })
        const input: FilesConfigInput = { storage: null, $env: { staging: { storage: null } } }
        defineFilesConfig(input)
        const configured = defineFilesConfig({ storage: null, $production: { storage: { adapter: 'memory' } } })
        expectTypeOf<SingleStorage<typeof configured>['adapter']>().toEqualTypeOf<MemoryAdapter>()
    })

    test('preserves annotated inputs and rejects incomplete unbound environments', () => {
        const config: FilesConfigInput = { $development: { storage: { adapter: 'fs', config: { root: '.' } } } }
        defineFilesConfig(config)
        // @ts-expect-error no known base config can fulfill this environment's required options
        const invalid: FilesConfigInput = { $development: { storage: { adapter: 'fs' } } }
        void invalid
        const storage: StorageConfig<'fs'> = { adapter: 'fs', config: { root: '.' } }
        const single = defineFilesConfig({ storage, $development: { storage: { prefix: 'dev' } } })
        expectTypeOf<SingleStorage<typeof single>['adapter']>().toEqualTypeOf<FsAdapter>()
        const namedStorage: Record<'archive', StorageConfig<'fs'>> = { archive: storage }
        defineFilesConfig({ storage: namedStorage, $development: { storage: { archive: { prefix: 'dev' } } } })
    })

    test('inherits the base adapter for partial environment overrides', () => {
        const single = defineFilesConfig({
            storage: { adapter: 'fs', config: { root: '.' }, plugins: [versioning()] },
            $development: { storage: { prefix: 'dev' } },
            $production: { storage: { adapter: 'fs', config: { urlBaseUrl: 'https://example.test' } } },
            $test: { storage: { config: { root: 'test' } } },
            $prerender: { storage: { readonly: true } },
            $env: { preview: { storage: { prefix: 'preview' } } },
        })
        expectTypeOf<SingleStorage<typeof single>['adapter']>().toEqualTypeOf<FsAdapter>()
        expectTypeOf<SingleStorage<typeof single>>().toHaveProperty('versions')
        const named = defineFilesConfig({
            storage: { archive: { adapter: 'fs', config: { root: '.' }, plugins: [versioning()] } },
            $development: { storage: { archive: { prefix: 'dev' }, debug: { adapter: 'memory' } } },
            $env: { preview: { storage: { archive: { config: { urlBaseUrl: 'https://example.test' } } } } },
            routes: [{ path: '/files', storage: 'archive' }],
        })
        expectTypeOf<StorageRegistry<typeof named>['archive']['adapter']>().toEqualTypeOf<FsAdapter>()
        expectTypeOf<StorageRegistry<typeof named>['archive']>().toHaveProperty('versions')
        expectTypeOf<StorageRegistry<typeof named>['debug']['adapter']>().toEqualTypeOf<MemoryAdapter>()
    })

    test('unions adapters and retains base plugins across every environment', () => {
        const single = defineFilesConfig({
            storage: { adapter: 'r2', config: { bucket: 'files' }, plugins: [versioning()] },
            $development: { storage: { adapter: 'fs', config: { root: '.' } } },
            $production: { storage: { adapter: 'r2', config: { bucket: 'production' } } },
            $test: { storage: { adapter: 'memory' } },
            $prerender: { storage: { adapter: 'fs', config: { root: 'dist' } } },
            $env: { preview: { storage: { adapter: 'memory' } } },
        })
        expectTypeOf<SingleStorage<typeof single>['adapter']>().toEqualTypeOf<R2Adapter | FsAdapter | MemoryAdapter>()
        expectTypeOf<SingleStorage<typeof single>>().toHaveProperty('versions')
    })

    test('unions named and environment-only storages', () => {
        const named = defineFilesConfig({
            storage: {
                archive: { adapter: 'fs', config: { root: 'archive' }, plugins: [versioning()] },
                blob: { adapter: 'memory' },
            },
            $development: { storage: { archive: { adapter: 'memory' }, debug: { adapter: 'memory' } } },
            $env: { staging: { storage: { blob: { adapter: 'fs', config: { root: 'staging' } } } } },
        })
        expectTypeOf<StorageRegistry<typeof named>['archive']['adapter']>().toEqualTypeOf<FsAdapter | MemoryAdapter>()
        expectTypeOf<StorageRegistry<typeof named>['blob']['adapter']>().toEqualTypeOf<MemoryAdapter | FsAdapter>()
        expectTypeOf<StorageRegistry<typeof named>>().toHaveProperty('debug')
        expectTypeOf<StorageRegistry<typeof named>['archive']>().toHaveProperty('versions')
        const registry = new FilesRegistry({ storage: named.storage }, { factories: { fs } })
        const requiresName = (): void => {
            // @ts-expect-error named registries require a storage name
            registry.get()
        }
        void requiresName
        const only = defineFilesConfig({ $test: { storage: { adapter: 'memory' } } })
        expectTypeOf<SingleStorage<typeof only>['adapter']>().toEqualTypeOf<MemoryAdapter>()
        const environmentOnly = defineFilesConfig({ $test: { storage: { debug: { adapter: 'memory' } } } })
        expectTypeOf<StorageRegistry<typeof environmentOnly>>().toHaveProperty('debug')
    })

    test('does not promise plugins explicitly removed by an environment', () => {
        const config = defineFilesConfig({
            storage: { adapter: 'memory', plugins: [versioning()] },
            $development: { storage: { adapter: 'memory', plugins: [] } },
        })
        expectTypeOf<SingleStorage<typeof config>['adapter']>().toEqualTypeOf<MemoryAdapter>()
        const check = (files: SingleStorage<typeof config>) => {
            // @ts-expect-error the development branch removes versioning
            files.versions()
        }
        void check
    })

    test('accepts lazy resolvers, routes, RustFS and native common options', () => {
        defineFilesConfig({
            storage: { adapter: 'fs', config: () => ({ root: '.data/files' }) },
            routes: [{ path: '/api/files', operations: ['list'] }],
            $development: { routes: [{ path: '/api/files', operations: ['list', 'upload'] }] },
        })
        const rustfs = defineFilesConfig({
            storage: {
                adapter: 'rustfs',
                config: { bucket: 'files', endpoint: 'http://localhost:9000', client: 'fetch' },
                prefix: 'uploads',
                readonly: true,
                receipts: { sha256: true },
                retries: { max: 2, backoff: () => 0 },
            },
        })
        expectTypeOf<SingleStorage<typeof rustfs>['adapter']>().toEqualTypeOf<RustfsAdapter>()
    })
})

const custom = (options: { root: string }): ReturnType<typeof fs> => {
    throw new Error(options.root)
}
const sameShape = (options: { root: string }): ReturnType<typeof fs> => {
    throw new Error(options.root)
}

// Each directive sits on the line where the compiler reports that rejection.
const rejectedConfigurations = (): void => {
    // @ts-expect-error unknown adapter
    defineFilesConfig({ storage: { adapter: 'r222', config: {} } })
    // @ts-expect-error missing provider config
    defineFilesConfig({ storage: { adapter: 'fs' } })
    // @ts-expect-error flat provider config
    defineFilesConfig({ storage: { adapter: 'fs', root: '.data/files' } })
    // @ts-expect-error async provider config
    defineFilesConfig({ storage: { adapter: 'fs', config: async () => ({ root: '.data/files' }) } })
    // @ts-expect-error removed devStorage key
    defineFilesConfig({ storage: { adapter: 'memory' }, devStorage: { adapter: 'memory' } })
    // @ts-expect-error mistyped environment key
    defineFilesConfig({ storage: { adapter: 'memory' }, $develpoment: { storage: { adapter: 'memory' } } })
    // @ts-expect-error removed default selector
    defineFilesConfig({ default: 'blob', storage: { blob: { adapter: 'memory' } } })
    // @ts-expect-error invalid environment storage shape
    defineFilesConfig({ storage: { adapter: 'memory' }, $test: { storage: { debug: { config: {} } } } })
    // @ts-expect-error gateway route without named storage
    defineFilesConfig({ storage: { blob: { adapter: 'memory' } }, routes: [{ path: '/api/files' }] })
    // @ts-expect-error gateway route with unknown storage
    defineFilesConfig({ storage: { blob: { adapter: 'memory' } }, routes: [{ path: '/files', storage: 'missing' }] })
    defineFilesConfig({
        storage: { adapter: custom, config: { root: '.' } },
        // @ts-expect-error a custom factory switch cannot inherit config by structural identity
        $test: { storage: { adapter: sameShape } },
    })
    // @ts-expect-error an adapter switch still needs config
    defineFilesConfig({ storage: { adapter: 'memory' }, $development: { storage: { adapter: 'fs' } } })
    // @ts-expect-error an adapter switch cannot inherit config
    defineFilesConfig({ storage: { adapter: 'r2', config: { bucket: 'b' } }, $test: { storage: { adapter: 's3' } } })
    defineFilesConfig({
        storage: { a: { adapter: 'fs', config: { root: '.' } } },
        // @ts-expect-error a new storage still needs config
        $test: { storage: { b: { adapter: 'fs' } } },
    })
    // @ts-expect-error a new storage cannot inherit an adapter
    defineFilesConfig({ storage: { archive: { adapter: 'memory' } }, $test: { storage: { debug: { prefix: 'dev' } } } })
    // @ts-expect-error environment-only storage still needs an adapter
    defineFilesConfig({ $development: { storage: { prefix: 'dev' } } })
    // @ts-expect-error a resolver replacement still needs complete config
    defineFilesConfig({ storage: { adapter: 'fs', config: { root: '.' } }, $test: { storage: { config: () => ({}) } } })
    // @ts-expect-error an object cannot inherit config from a resolver
    defineFilesConfig({ storage: { adapter: 'fs', config: () => ({ root: '.' }) }, $test: { storage: { config: {} } } })
    // @ts-expect-error a partial override rejects unknown options
    defineFilesConfig({ storage: { adapter: 'fs', config: { root: '.' } }, $test: { storage: { prefx: 'dev' } } })
    // @ts-expect-error a partial override checks option values
    defineFilesConfig({ storage: { adapter: 'fs', config: { root: '.' } }, $env: { a: { storage: { prefix: 1 } } } })
}
void rejectedConfigurations
