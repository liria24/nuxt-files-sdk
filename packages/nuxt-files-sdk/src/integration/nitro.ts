import { mkdir } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ProviderSlug } from 'files-sdk'
import { getProvider } from 'files-sdk/providers'
import { formatDiagnostic } from 'nostics'

import { diagnostics as codes } from '../diagnostics'
import { dependencyIssues, diagnoseDependencies, type DependencyDiagnostic } from './diagnostics'
import { registerSdkAliases, resolveOwnedSdk, resolvePackage, sdkTypePaths } from './resolve'
import {
    gatewaySource,
    normalizePath,
    prepareFilesIntegration,
    registryOptionsSource,
    resolvedSource,
    runtimeFile,
} from './shared'
import { writeChanged as writeFile } from './update'

export interface NitroIntegration {
    logger?: { warn(message: string): void }
    meta?: { majorVersion?: number }
    options: {
        rootDir: string
        workspaceDir?: string
        buildDir: string
        dev?: boolean
        static?: boolean
        preset?: string
        plugins: string[]
        handlers?: { route: string; handler: string }[]
        alias?: Record<string, string>
        virtual?: Record<string, string>
        externals?: { inline?: unknown[] }
        rollupConfig?: { plugins?: unknown[] }
    }
    unimport?: {
        injectImports(code: string, id?: string): Promise<{ code: string }>
        getInternalContext(): {
            addons: {
                name?: string
                declaration?: (declarations: string) => string
            }[]
        }
    }
    hooks: {
        callHook?(name: 'restart'): Promise<void>
        hook(name: 'close', callback: () => void): void
        hook(
            name: 'types:extend',
            callback: (types: {
                tsConfig?: {
                    include?: string[]
                    compilerOptions?: { paths?: Record<string, string[]> }
                }
            }) => void | Promise<void>,
        ): void
    }
}

export interface NitroFilesIntegrationOptions {
    configPath: string
    environments: readonly string[]
}

const AWS_CORE_DEPENDENCIES = [
    '@aws-sdk/client-s3',
    '@aws-sdk/s3-presigned-post',
    '@aws-sdk/s3-request-presigner',
] as const
const AWS_MULTIPART_DEPENDENCY = '@aws-sdk/lib-storage'
const FETCH_CAPABLE_S3_ADAPTERS = new Set<ProviderSlug>(['minio', 'r2', 'rustfs'])
const WORKERD_PRESETS = new Set(['cloudflare-module', 'cloudflare-durable', 'cloudflare-pages'])

const awsAdapters = (adapters: ProviderSlug[]): ProviderSlug[] =>
    adapters.filter((adapter) => getProvider(adapter)?.peerDeps.includes('@aws-sdk/client-s3'))

/** Whether any selected provider can load the AWS SDK engine. */
export const usesAwsSdk = (adapters: ProviderSlug[]): boolean => awsAdapters(adapters).length > 0

export const optionalAwsSdkDependencies = (
    adapters: ProviderSlug[],
    options: { nitroMajor: number; preset?: string | undefined; resolvable: (dependency: string) => boolean },
): string[] => {
    if (options.nitroMajor >= 3 || !options.preset || !WORKERD_PRESETS.has(options.preset)) return []
    const s3Adapters = awsAdapters(adapters)
    if (s3Adapters.length === 0) return []
    const optional = s3Adapters.every((adapter) => FETCH_CAPABLE_S3_ADAPTERS.has(adapter))
        ? [...AWS_CORE_DEPENDENCIES, AWS_MULTIPART_DEPENDENCY]
        : [AWS_MULTIPART_DEPENDENCY]
    return optional.filter((dependency) => !options.resolvable(dependency))
}

// Generated workerd code stays dependency-free; the code matches the error-code reference.
const missingAwsSdkShim = (dependency: string): string =>
    `throw new Error(${JSON.stringify(`[NUXT_FILES_MISSING_OPTIONAL_DEPENDENCY] ${dependency} is required for this Files SDK operation. Install it or select the provider's fetch client.`)})\n`

const awsVirtualId = (dependency: string): string =>
    `virtual:nuxt-files-sdk/optional/${dependency.replaceAll(/[^a-z0-9]+/giu, '-')}`

/** Alias missing optional AWS engines to throwing virtual modules on Nitro 2 workerd presets. */
export const wireNuxtNitroAwsOptions = (
    value: unknown,
    options: { sdk: ReturnType<typeof resolveOwnedSdk>; adapters: ProviderSlug[]; nitroMajor: number },
): string[] => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const nitro = value as Pick<NitroIntegration, 'options'>
    const aliases = (nitro.options.alias ??= {})
    for (const dependency of [...AWS_CORE_DEPENDENCIES, AWS_MULTIPART_DEPENDENCY]) {
        const id = awsVirtualId(dependency)
        if (aliases[dependency] === id && nitro.options.virtual?.[id] === missingAwsSdkShim(dependency)) {
            delete aliases[dependency]
            delete nitro.options.virtual[id]
        }
    }
    const missing = optionalAwsSdkDependencies(options.adapters, {
        nitroMajor: options.nitroMajor,
        preset: nitro.options.preset,
        resolvable: (dependency) =>
            Object.hasOwn(aliases, dependency) ||
            resolvePackage(dependency, pathToFileURL(options.sdk.manifestPath)).status === 'resolved',
    })
    for (const dependency of missing) {
        const id = awsVirtualId(dependency)
        aliases[dependency] = id
        ;(nitro.options.virtual ??= {})[id] = missingAwsSdkShim(dependency)
    }
    return missing
}

const nitroMajorVersion = (nitro: NitroIntegration): number => nitro.meta?.majorVersion ?? ('routing' in nitro ? 3 : 2)

const hookTypes = (moduleName: 'nitropack/types' | 'nitro/types'): string => `
declare module ${JSON.stringify(moduleName)} {
  interface NitroRuntimeHooks {
    'files:action': (payload: { event: import('#files-sdk').FilesActionEvent; storage?: string }) => void | Promise<void>
    'files:error': (payload: { event: import('#files-sdk').FilesErrorEvent; storage?: string }) => void | Promise<void>
    'files:retry': (payload: { event: import('#files-sdk').FilesRetryEvent; storage?: string }) => void | Promise<void>
  }
}
`

export const storageTypes = (
    configPath: string,
    nitroMajor: number,
): string => `import type config from ${JSON.stringify(configPath)}
import type { SingleStorage, StorageRegistry } from 'nuxt-files-sdk/runtime'

declare module 'nuxt-files-sdk/runtime' {
  interface NuxtFilesSingleStorage { value: SingleStorage<typeof config> }
  interface NuxtFilesStorageRegistry extends StorageRegistry<typeof config> {}
}
${nitroMajor === 0 ? '' : hookTypes(nitroMajor >= 3 ? 'nitro/types' : 'nitropack/types')}
export {}
`

export const setupNitroFilesIntegration = async (
    nitro: NitroIntegration,
    options: NitroFilesIntegrationOptions,
): Promise<boolean> => {
    const sdk = resolveOwnedSdk()
    nitro.options.alias = registerSdkAliases(nitro.options.alias ?? {}, sdk)
    const major = nitroMajorVersion(nitro)
    const development = Boolean(nitro.options.dev)
    const configPath = normalizePath(options.configPath)
    const warn = (message: string) => nitro.logger?.warn(message)
    const report = (diagnostics: DependencyDiagnostic[], previous: Set<string>) => {
        const issues = dependencyIssues(diagnostics, previous)
        if (issues) warn(formatDiagnostic(codes.NUXT_FILES_DEPENDENCIES({ details: issues.message })))
    }
    const integration = await prepareFilesIntegration({
        sdk,
        configPath,
        environments: options.environments,
        rootDir: nitro.options.rootDir,
        workspaceDir: nitro.options.workspaceDir,
        dev: development,
        aliases: () => nitro.options.alias ?? {},
        injectImports: nitro.unimport?.injectImports.bind(nitro.unimport),
        warn,
        reportDependencies: report,
        restart: async () => {
            await nitro.hooks.callHook?.('restart')
        },
        onClose: (close) => nitro.hooks.hook('close', close),
    })
    if (!integration) return false
    const { prepared, inputHashes, requirements, previous } = integration
    const { routes, providers, environment } = prepared
    const awsShims = wireNuxtNitroAwsOptions(nitro, { sdk, adapters: prepared.adapters, nitroMajor: major })
    const dependencies = diagnoseDependencies(sdk, requirements(nitro.options.preset), nitro.options.alias, awsShims)
    report(dependencies, previous)

    const directory = resolve(nitro.options.rootDir, nitro.options.buildDir, 'nuxt-files-sdk')
    const generated = (name: string) => normalizePath(resolve(directory, name))
    const typesPath = generated('storage-registry.d.ts')
    const mode = development ? '.dev' : ''
    const pluginPath = generated(`plugin${mode}.mjs`)
    const resolvedPath = generated(`resolved${mode}.mjs`)
    const selectedPath = generated(`selected${mode}.ts`)
    const routePaths = routes.map((_, index) => generated(`gateway-${index}${mode}.mjs`))
    const writeTypes = async (): Promise<void> => {
        await mkdir(directory, { recursive: true })
        await writeFile(typesPath, storageTypes(configPath, major))
        await writeFile(
            resolve(directory, 'tsconfig.json'),
            JSON.stringify({ compilerOptions: { paths: sdkTypePaths(sdk) }, include: [typesPath] }, null, 2),
        )
    }
    const writeRuntime = async (): Promise<void> => {
        await mkdir(directory, { recursive: true })
        await writeFile(selectedPath, prepared.source)
        await writeFile(resolvedPath, resolvedSource(selectedPath, options.environments))
        await writeFile(
            pluginPath,
            `import config from ${JSON.stringify(resolvedPath)}
${providers.imports}
import { configureFiles } from ${JSON.stringify(runtimeFile('../runtime/internal.js'))}

export default (nitroApp) => configureFiles(config, ${registryOptionsSource({
                providers,
                environment,
                dependencies: development ? dependencies : undefined,
                callHook: 'nitroApp.hooks.callHook',
            })})
`,
        )
        await Promise.all(
            routes.map((route, index) =>
                writeFile(
                    routePaths[index]!,
                    gatewaySource({
                        index,
                        path: route.path,
                        storage: route.storage,
                        resolved: resolvedPath,
                        inputHashes: development ? inputHashes : undefined,
                        nitroMajor: major,
                    }),
                ),
            ),
        )
    }
    await writeTypes()
    await writeRuntime()
    // Nuxt-style hosts may clear the build directory before type generation.
    nitro.hooks.hook('types:extend', async (types) => {
        await writeTypes()
        await writeRuntime()
        const tsConfig = (types.tsConfig ??= {})
        ;(tsConfig.include ??= []).push(typesPath)
        Object.assign(((tsConfig.compilerOptions ??= {}).paths ??= {}), sdkTypePaths(sdk))
    })
    nitro.unimport?.getInternalContext().addons.push({
        name: 'nuxt-files-sdk-jsdoc',
        declaration: (declarations) =>
            declarations.replace(
                /^([ \t]*)const (defineFilesConfig|useServerFiles|syncFiles|transferFiles): typeof .*\.\2$/gmu,
                (_, indent: string, name: string) =>
                    `${name === 'useServerFiles' ? `${indent}/** Return the project's Files client, including its configured plugin extensions. */\n` : ''}${indent}const ${name}: typeof import('nuxt-files-sdk/${name === 'defineFilesConfig' ? 'config' : 'runtime'}').${name}`,
            ),
    })
    // Bundle the integration and selected native SDK entries, including installed consumers.
    // Development also externalizes local .mjs files unless explicitly inlined.
    const inline = ((nitro.options.externals ??= {}).inline ??= [])
    inline.push('nuxt-files-sdk', pluginPath, resolvedPath, selectedPath, ...routePaths)
    // Nitro's single-file dev build would eagerly import every native provider SDK.
    if (!development) inline.push('files-sdk')
    ;((nitro.options.rollupConfig ??= {}).plugins ??= []).push(
        selectedSourcePlugin({ selected: selectedPath, source: prepared.source, configPath }),
    )
    for (const [index, route] of routes.entries()) {
        ;(nitro.options.handlers ??= []).push({ route: route.path, handler: routePaths[index]! })
    }
    nitro.options.plugins.push(pluginPath)
    return true
}

/** Compile selected TypeScript outside node_modules and resolve its imports from the original config. */
export const selectedSourcePlugin = (options: { selected: string; source: string; configPath: string }) => {
    const selected = normalizePath(options.selected)
    const id = `nuxt-files-sdk:${basename(selected)}`
    return {
        name: 'nuxt-files-sdk-selected-source',
        resolveId(
            this: {
                resolve(source: string, importer: string, options: { skipSelf: true }): Promise<{ id: string } | null>
            },
            source: string,
            importer?: string,
        ) {
            if (normalizePath(source) === selected) return id
            if (importer === id) return this.resolve(source, options.configPath, { skipSelf: true })
            return null
        },
        load(source: string) {
            return source === id ? options.source : null
        },
    }
}

/** Preserve Nuxt's runtime inline rules when Nitro 2 receives native Windows resolver paths. */
export const inlineNuxtRuntime = (id: string): boolean =>
    id.includes('\\') && /^(?:nuxt|nuxt3|nuxt-nightly)\/dist\//u.test(normalizePath(id).split('node_modules/').at(-1)!)

/** Native bundle settings stay in the Nitro adapter, including Nuxt's Nitro-backed path. */
export const wireNuxtNitroOptions = (
    value: unknown,
    options: {
        sdk: ReturnType<typeof resolveOwnedSdk>
        runtime: string
        registry: string
        resolved: string
        selected: string
        selectedSource: string
        configPath: string
        development: boolean
    },
): void => {
    // The public schema deliberately does not embed Nitro's native option types.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const config = value as Pick<NitroIntegration['options'], 'alias' | 'externals' | 'rollupConfig'>
    config.alias = registerSdkAliases(
        { ...config.alias, 'nuxt-files-sdk/runtime': options.runtime, '#nuxt-files-sdk/registry': options.registry },
        options.sdk,
    )
    const inline = ((config.externals ??= {}).inline ??= [])
    inline.push('nuxt-files-sdk', options.runtime, options.registry, options.resolved, options.selected)
    // Nitro 2 normalizes the original ID, but checks resolved Windows IDs without normalization.
    // A public inline callback preserves only the runtime prefixes Nuxt already inlines.
    inline.push(inlineNuxtRuntime)
    if (!options.development) inline.push('files-sdk')
    const plugins = ((config.rollupConfig ??= {}).plugins ??= [])
    plugins.push(
        selectedSourcePlugin({
            selected: options.selected,
            source: options.selectedSource,
            configPath: options.configPath,
        }),
    )
}
