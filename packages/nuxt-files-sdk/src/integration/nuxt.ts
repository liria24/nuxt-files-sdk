import {
    addServerHandler,
    addTemplate,
    addTypeTemplate,
    getAddDependencyCommand,
    resolveServerVariant,
    useLogger,
    useTerminal,
} from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { formatDiagnostic } from 'nostics'
import { parseSync } from 'oxc-parser'

import { diagnostics as codes } from '../diagnostics'
import { requireFilesGateway } from './capabilities'
import { dependencyIssues, diagnoseDependencies, type DependencyDiagnostic } from './diagnostics'
import { storageTypes, usesAwsSdk, wireNuxtNitroAwsOptions, wireNuxtNitroOptions } from './nitro'
import { stopNitroDevReloadOnClose } from './nitro-dev-close'
import { registerSdkAliases, resolveOwnedSdk, sdkTypePaths } from './resolve'
import {
    gatewaySource,
    normalizePath,
    prepareFilesIntegration,
    registryOptionsSource,
    resolvedSource,
    runtimeFile,
} from './shared'
import { withFilesTask } from './terminal'

/** Supply the module's configuration helper without evaluating any runtime resolver. */
const injectConfigImports = async (source: string, filename?: string): Promise<{ code: string }> => {
    const body = parseSync(filename ?? 'files.config.ts', source, { lang: 'ts' }).program.body
    const declared = body.some((node) =>
        node.type === 'ImportDeclaration'
            ? node.specifiers.some((specifier) => specifier.local.name === 'defineFilesConfig')
            : node.type === 'FunctionDeclaration'
              ? node.id?.name === 'defineFilesConfig'
              : node.type === 'VariableDeclaration' &&
                node.declarations.some(
                    (declaration) =>
                        declaration.id.type === 'Identifier' && declaration.id.name === 'defineFilesConfig',
                ),
    )
    return {
        code: declared
            ? source
            : `import { defineFilesConfig } from ${JSON.stringify(runtimeFile('../config.js'))}\n${source}`,
    }
}

const template = (filename: string, contents: string): string =>
    normalizePath(addTemplate({ filename, write: true, getContents: () => contents }).dst)

export interface NuxtFilesIntegrationOptions {
    configPath: string
}

/** Generate one runtime import graph; Nuxt never initializes Files through a Nitro startup plugin. */
export const setupNuxtFilesIntegration = async (
    nuxt: Nuxt,
    options: NuxtFilesIntegrationOptions,
): Promise<{ active: boolean; nitro: boolean }> => {
    const logger = useLogger('nuxt-files-sdk')
    const terminal = useTerminal()
    const configPath = normalizePath(options.configPath)
    const sdk = resolveOwnedSdk()
    const major = resolveServerVariant({ nitro2: 2, nitro3: 3, nuxt: 0 }) ?? 0
    nuxt.options.alias = registerSdkAliases(nuxt.options.alias, sdk, ['browser', 'import'])
    // Nitro gives its server-only aliases precedence over general Nuxt aliases.
    const preparationAliases = () => {
        const native = nuxt.options.nitro
        const aliases = 'alias' in native && native.alias && typeof native.alias === 'object' ? native.alias : {}
        return registerSdkAliases(
            {
                ...nuxt.options.alias,
                ...Object.fromEntries(
                    Object.entries(aliases).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
                ),
            },
            sdk,
            ['node', 'import'],
        )
    }
    /** Advice only: Nuxt's installer cannot guarantee zero prompts/installs on every host. */
    const report = async (diagnostics: DependencyDiagnostic[], previous: Set<string>) => {
        const issues = dependencyIssues(diagnostics, previous)
        if (!issues) return
        const command = issues.packages.length
            ? await getAddDependencyCommand(issues.packages, nuxt.options.rootDir, { dev: false }).catch(
                  () => undefined,
              )
            : undefined
        const fix = command
            ? `Run: ${command}`
            : issues.packages.length
              ? `Add production dependencies: ${issues.packages.join(', ')}`
              : undefined
        logger.warn(formatDiagnostic(codes.NUXT_FILES_DEPENDENCIES({ details: issues.message, command: fix })))
    }
    const environments = nuxt.options.nitro.static
        ? ['production', 'prerender']
        : [nuxt.options.envName || (nuxt.options.dev ? 'development' : 'production')]
    const integration = await prepareFilesIntegration({
        sdk,
        configPath,
        environments,
        rootDir: nuxt.options.rootDir,
        workspaceDir: nuxt.options.workspaceDir,
        dev: nuxt.options.dev,
        aliases: preparationAliases,
        injectImports: injectConfigImports,
        warn: (message) => logger.warn(message),
        reportDependencies: report,
        task: (label, work) => withFilesTask(terminal, label, work),
        restart: async () => {
            await nuxt.callHook('restart')
        },
        onClose: (close) => nuxt.hook('close', close),
    })
    if (!integration) return { active: false, nitro: major !== 0 }
    const { prepared, inputHashes, requirements, previous } = integration
    requireFilesGateway(prepared.routes.length, major !== 0)

    // This observes native development shutdown; Registry initialization stays in generated runtime imports.
    if (nuxt.options.dev && major === 2) nuxt.hook('nitro:init', stopNitroDevReloadOnClose)
    let awsShims: string[] = []
    if (major === 2 && usesAwsSdk(prepared.adapters)) {
        nuxt.hook('nitro:init', (nitro) => {
            awsShims = wireNuxtNitroAwsOptions(nitro, { sdk, adapters: prepared.adapters, nitroMajor: major })
        })
    }
    const preset =
        'preset' in nuxt.options.nitro && typeof nuxt.options.nitro.preset === 'string'
            ? nuxt.options.nitro.preset
            : undefined
    const diagnostics = diagnoseDependencies(sdk, requirements(preset), preparationAliases())
    // Native Nitro resolves environment presets and server aliases after module setup.
    // Report its requirements only after that resolution and compatibility alias registration.
    if (!major) await report(diagnostics, previous)
    else if (requirements(preset).length) {
        nuxt.hook('nitro:init', async (value) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            const native = value as { options: { preset: string; alias: Record<string, string> } }
            await report(
                diagnoseDependencies(sdk, requirements(native.options.preset), native.options.alias, awsShims),
                previous,
            )
        })
    }

    const mode = nuxt.options.dev ? '.dev' : ''
    const selected = template(`nuxt-files-sdk/selected${mode}.ts`, prepared.source)
    const resolved = template(`nuxt-files-sdk/resolved${mode}.mjs`, resolvedSource(selected, environments))
    const hooksImport =
        major === 2
            ? "import { useNitroApp } from 'nitropack/runtime'"
            : major === 3
              ? "import { useNitroHooks } from 'nitro/app'"
              : ''
    const registry = template(
        `nuxt-files-sdk/registry${mode}.mjs`,
        `import config from ${JSON.stringify(resolved)}
${prepared.providers.imports}
import { configureFiles } from ${JSON.stringify(runtimeFile('../runtime/internal.js'))}
${hooksImport}

export const registry = configureFiles(config, ${registryOptionsSource({
            providers: prepared.providers,
            environment: prepared.environment,
            dependencies: nuxt.options.dev ? diagnostics : undefined,
            callHook:
                major === 2 ? 'useNitroApp().hooks.callHook' : major === 3 ? 'useNitroHooks().callHook' : undefined,
        })})
`,
    )
    // Explicit imports and server auto-imports share the registry's import graph. Reference the
    // registry binding: Nitro treats generated modules as side-effect free, so a bare import can be dropped.
    const runtime = template(
        `nuxt-files-sdk/runtime${mode}.mjs`,
        `import { registry } from '#nuxt-files-sdk/registry'
import { sync, transfer } from '#files-sdk'
export const useServerFiles = name => name === undefined ? registry.get() : registry.get(name)
const files = value => typeof value === 'string' ? registry.get(value) : value
export const syncFiles = (source, destination, options) => sync(files(source), files(destination), options)
export const transferFiles = (source, destination, options) => transfer(files(source), files(destination), options)
`,
    )
    nuxt.options.alias['nuxt-files-sdk/runtime'] = runtime
    nuxt.options.alias['#nuxt-files-sdk/registry'] = registry
    nuxt.hook('nitro:config', (config) =>
        wireNuxtNitroOptions(config, {
            sdk,
            runtime,
            registry,
            resolved,
            selected,
            selectedSource: prepared.source,
            configPath,
            development: nuxt.options.dev,
        }),
    )

    const declarations = addTypeTemplate(
        {
            filename: 'nuxt-files-sdk/storage-registry.d.ts',
            getContents: () =>
                storageTypes(configPath, major) +
                `
declare global {
  /** Return the project's Files client, including its configured plugin extensions. */
  const useServerFiles: typeof import('nuxt-files-sdk/runtime').useServerFiles
  /** Delegate a mirror operation to the native Files SDK. */
  const syncFiles: typeof import('nuxt-files-sdk/runtime').syncFiles
  /** Delegate a transfer operation to the native Files SDK. */
  const transferFiles: typeof import('nuxt-files-sdk/runtime').transferFiles
}
`,
        },
        { nuxt: true, nitro: true, shared: true },
    )
    nuxt.hook(
        'prepare:types',
        ({
            references,
            nodeReferences,
            sharedReferences,
            serverReferences,
            tsConfig,
            nodeTsConfig,
            sharedTsConfig,
            serverTsConfig,
        }) => {
            for (const values of [references, nodeReferences, sharedReferences, serverReferences]) {
                if (!values.some((entry) => 'path' in entry && entry.path === declarations.dst))
                    values.push({ path: declarations.dst })
            }
            for (const config of [tsConfig, nodeTsConfig, sharedTsConfig, serverTsConfig]) {
                ;(config.include ??= []).push(configPath)
                Object.assign(((config.compilerOptions ??= {}).paths ??= {}), sdkTypePaths(sdk), {
                    'nuxt-files-sdk/runtime': [runtimeFile('../runtime.d.ts')],
                })
            }
        },
    )

    for (const [index, route] of prepared.routes.entries()) {
        const handler = template(
            `nuxt-files-sdk/gateway-${index}${mode}.mjs`,
            gatewaySource({
                index,
                path: route.path,
                storage: route.storage,
                resolved,
                inputHashes: nuxt.options.dev ? inputHashes : undefined,
            }),
        )
        addServerHandler({ route: route.path, handler: { nuxt: handler } })
    }
    return { active: true, nitro: major !== 0 }
}
