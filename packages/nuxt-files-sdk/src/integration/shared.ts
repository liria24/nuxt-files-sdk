import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { Diagnostic, formatDiagnostic } from 'nostics'

import { prepareFilesConfig } from '../config/prepare'
import { diagnostics } from '../diagnostics'
import { fileHash } from '../runtime/development'
import { deploymentTarget, storageDependencies, type DependencyRequirement } from './dependencies'
import {
    dependencySession,
    diagnoseDependencies,
    reportStorageConfiguration,
    type DependencyDiagnostic,
} from './diagnostics'
import { configSources, subpathDependencies } from './imports'
import { resolvePackage, type PackageInfo } from './resolve'
import { watchFiles } from './update'

/** Generated imports always use forward slashes, including on Windows. */
export const normalizePath = (path: string): string => path.replaceAll('\\', '/')
/** An absolute import path for a distributed module, relative to this integration directory. */
export const runtimeFile = (path: string): string => normalizePath(fileURLToPath(new URL(path, import.meta.url)))

const lockfiles = [
    'package.json',
    'bun.lock',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'node_modules/.package-lock.json',
]

export interface FilesPipelineOptions {
    sdk: PackageInfo
    configPath: string
    environments: readonly string[]
    rootDir: string
    workspaceDir?: string | undefined
    dev: boolean
    /** Aliases at the time of each preparation; frameworks may still register more. */
    aliases: () => Record<string, string>
    injectImports?: ((code: string, id?: string) => Promise<{ code: string }>) | undefined
    warn: (message: string) => void
    /** Advise on confirmed dependency problems after a failed preparation. */
    reportDependencies: (diagnostics: DependencyDiagnostic[], previous: Set<string>) => void | Promise<void>
    /** Make long preparation visible; short work stays quiet. */
    task?: <T>(label: string, work: () => Promise<T>) => Promise<T>
    restart: () => Promise<void>
    onClose: (close: () => void) => void
}

/**
 * Prepare the Files configuration shared by Nuxt and standalone Nitro: evaluate it once, reject a
 * graph that changed meanwhile, and in development re-prepare before restarting on input changes.
 */
export const prepareFilesIntegration = async (options: FilesPipelineOptions) => {
    const { sdk, configPath, dev, warn } = options
    const task = options.task ?? (<T>(_label: string, work: () => Promise<T>) => work())
    const graph = configSources(configPath, options.aliases())
    const inputHashes = Object.fromEntries(graph.files.map((path) => [path, fileHash(path)]))
    const previous = dependencySession(options.rootDir)
    let watcher: ReturnType<typeof watchFiles> | undefined
    const prepare = async () => {
        let unconfigured = false
        const result = await prepareFilesConfig({
            configPath,
            environments: options.environments,
            alias: options.aliases(),
            injectImports: options.injectImports,
            onUnconfigured: () => {
                unconfigured = true
            },
            onSource: (filename) => {
                const path = resolve(filename)
                if (watcher) watcher.add([path])
                else {
                    if (!graph.files.includes(path)) graph.files.push(path)
                    if (!Object.hasOwn(inputHashes, path)) inputHashes[path] = fileHash(path)
                }
            },
        })
        reportStorageConfiguration(configPath, unconfigured, dev, warn)
        return result
    }
    let prepared: Awaited<ReturnType<typeof prepare>>
    try {
        prepared = await task('Preparing Files configuration', prepare)
    } catch (error) {
        try {
            const requirements = graph.sdkImports.flatMap((subpath) => subpathDependencies(sdk, subpath))
            await options.reportDependencies(diagnoseDependencies(sdk, requirements, options.aliases()), previous)
        } catch {
            /* Supplementary advice must not replace the original configuration error. */
        }
        throw error
    }
    if (Object.entries(inputHashes).some(([path, hash]) => fileHash(path) !== hash)) {
        throw diagnostics.NUXT_FILES_CONFIG_CHANGED()
    }
    if (dev) {
        const roots = new Set([options.rootDir, options.workspaceDir ?? options.rootDir, ...graph.files.map(dirname)])
        watcher = watchFiles(
            [
                ...graph.files,
                sdk.manifestPath,
                ...[...roots].flatMap((root) => lockfiles.map((name) => resolve(root, name))),
            ],
            async () => {
                watcher?.add(configSources(configPath, options.aliases()).files)
                // Keep the current watcher alive while invalid config is being repaired.
                await task('Updating Files configuration', prepare)
                await options.restart()
            },
            (error) =>
                warn(
                    error instanceof Diagnostic
                        ? formatDiagnostic(error)
                        : error instanceof Error
                          ? error.message
                          : String(error),
                ),
        )
        options.onClose(() => watcher?.close())
    }
    if (!prepared) return undefined

    const adapterDependencies = new Map(
        prepared.adapters.map((adapter) => [adapter, subpathDependencies(sdk, `files-sdk/${adapter}`)]),
    )
    /** Requirements of the selected storages and SDK imports for a deployment preset. */
    const requirements = (preset?: string): DependencyRequirement[] => [
        ...[...prepared.entries.values()].flatMap((entry) =>
            storageDependencies(
                entry,
                deploymentTarget(preset),
                typeof entry.storage.adapter === 'string' ? adapterDependencies.get(entry.storage.adapter)! : [],
            ),
        ),
        ...graph.sdkImports.flatMap((subpath) => subpathDependencies(sdk, subpath)),
    ]
    // An installed or replaced dependency re-runs preparation and its diagnostics.
    watcher?.add(
        requirements().flatMap(({ dependency, conditions }) => {
            const result = resolvePackage(dependency, pathToFileURL(sdk.manifestPath), conditions)
            return result.status === 'missing' ? [] : [result.package.manifestPath]
        }),
    )
    return { prepared, inputHashes, requirements, previous }
}

/** Select the active environments from the generated config source at runtime. */
export const resolvedSource = (selected: string, environments: readonly string[]): string =>
    `import raw from ${JSON.stringify(selected)}
import { selectFilesEnvironment } from ${JSON.stringify(runtimeFile('../config/merge.js'))}
const resolved = selectFilesEnvironment(raw, ${JSON.stringify(environments)})
export default { storage: resolved.storage, routes: resolved.routes }
`

/** Registry options for `configureFiles`, bridging native hooks to Nitro runtime hooks when available. */
export const registryOptionsSource = (options: {
    providers: { factories: string }
    environment: unknown
    dependencies?: DependencyDiagnostic[] | undefined
    callHook?: string | undefined
}): string => {
    const bridge = (name: string) => `(event, storage) => ${options.callHook}('files:${name}', { event, storage })`
    return `{
  factories: { ${options.providers.factories} },
  environment: ${JSON.stringify(options.environment)},${options.dependencies ? `\n  dependencies: ${JSON.stringify(options.dependencies)},` : ''}${
      options.callHook
          ? `\n  hooks: { onAction: ${bridge('action')}, onError: ${bridge('error')}, onRetry: ${bridge('retry')} },`
          : ''
  }
}`
}
/**
 * One Gateway route handler. Nuxt passes its native RequestEvent and derives a fallback secret
 * from appSecret; standalone Nitro adapts its event to the same public RequestEvent contract.
 */
export const gatewaySource = (options: {
    index: number
    path: string
    storage?: string | undefined
    resolved: string
    inputHashes?: Record<string, string> | undefined
    nitroMajor?: number | undefined
}): string => {
    const nuxt = options.nitroMajor === undefined
    const imports = nuxt
        ? `import { defineEventHandler, deriveSecret } from 'nuxt/server'
import { useServerFiles as getFiles } from 'nuxt-files-sdk/runtime'`
        : `import { getFiles } from ${JSON.stringify(runtimeFile('../runtime/internal.js'))}
import { nitroRequestEvent, nitroResponse } from ${JSON.stringify(runtimeFile('./nitro-event.js'))}${options.nitroMajor! >= 3 ? '' : "\nimport { toWebRequest } from 'h3'"}`
    const development = options.inputHashes
        ? `import { developmentConfigCurrent } from ${JSON.stringify(runtimeFile('../runtime/development.js'))}
const inputHashes = ${JSON.stringify(options.inputHashes)}`
        : ''
    const guard = options.inputHashes
        ? "\n  if (!developmentConfigCurrent(inputHashes)) return new Response('Files configuration is being updated.', { status: 503 })"
        : ''
    return `import config from ${JSON.stringify(options.resolved)}
import { createFilesRouter } from '#files-sdk/api'
import { resolveGatewaySecret } from ${JSON.stringify(runtimeFile('../runtime/gateway-secret.js'))}
${imports}
${development}
const route = config.routes[${options.index}]
let secretPromise
const gatewaySecret = () => secretPromise ??= resolveGatewaySecret(
  route.secret,
  typeof process === 'undefined' ? undefined : process.env?.FILES_API_SECRET,${nuxt ? `\n  () => deriveSecret(${JSON.stringify(`nuxt-files-sdk:gateway:${options.path}`)}),` : ''}
).catch(error => {
  secretPromise = undefined
  throw error
})
let sharedRouter
const makeRouter = (event, secret) => createFilesRouter({
  ...route,
  files: () => getFiles(${options.storage === undefined ? '' : JSON.stringify(options.storage)}),
  secret,
  authorize: route.authorize && ((context) => route.authorize({ ...context, event })),
})
const handle = async event => {${guard}
  const secret = await gatewaySecret()
  const router = route.authorize ? makeRouter(event, secret) : (sharedRouter ??= makeRouter(event, secret))
  return router.handle(event.req)
}
${
    nuxt
        ? 'export default defineEventHandler(handle)'
        : `export default async event => {
  const portable = nitroRequestEvent(${options.nitroMajor! >= 3 ? 'event.req' : 'toWebRequest(event)'}, event.context)
  return nitroResponse(await handle(portable), portable)
}`
}
`
}
