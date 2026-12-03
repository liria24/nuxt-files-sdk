import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { expect } from 'vite-plus/test'

import { repositoryRoot, runCommand } from './fixture'

type TypeCheckOptions = { signal?: AbortSignal }

export const cleanTypeContracts = async (directory: string): Promise<void> => {
    for (const name of ['.contract-examples', '.contract-config-autoimport']) {
        await rm(resolve(directory, name), { recursive: true, force: true })
    }
}

const escapeRegExp = (value: string): string => value.replaceAll(/[\\^$.*+?()[\]{}|]/gu, '\\$&')

const expectDocumented = (source: string, names: string[]): void => {
    for (const name of names) {
        const declaration = `\\*/\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+|function\\s+|interface\\s+)?${escapeRegExp(name)}\\b`
        expect(source, name).toMatch(new RegExp(declaration, 'u'))
    }
}

const dist = (name: string) => readFile(resolve(repositoryRoot, 'packages/nuxt-files-sdk/dist', name), 'utf8')

/** Public declarations and generated globals keep the JSDoc that editors show on hover. */
export const checkDeclarationDocumentation = async (generatedDirectory: string): Promise<void> => {
    expectDocumented(await dist('module.d.ts'), ['ModuleOptions', 'config', 'devtools', '_default'])
    expectDocumented(await dist('config.d.ts'), ['defineFilesConfig', 'storage', 'adapter', 'config', '$development'])
    expectDocumented(await dist('runtime.d.ts'), ['useServerFiles', 'syncFiles', 'transferFiles'])
    const generated = await readFile(resolve(generatedDirectory, 'storage-registry.d.ts'), 'utf8')
    expectDocumented(generated, ['useServerFiles', 'syncFiles', 'transferFiles'])
}
export const checkGeneratedTypes = async (directory: string, options: TypeCheckOptions = {}): Promise<void> => {
    options.signal?.throwIfAborted()
    const imports = await readFile(resolve(directory, '.nuxt/types/nitro-imports.d.ts'), 'utf8')
    const registry = await readFile(resolve(directory, '.nuxt/nuxt-files-sdk/registry.mjs'), 'utf8').catch(() =>
        readFile(resolve(directory, 'node_modules/.cache/nuxt/.nuxt/nuxt-files-sdk/registry.mjs'), 'utf8'),
    )
    expect(imports).not.toMatch(/node_modules\/nuxt-files-sdk\/runtime/u)
    expect(registry).not.toContain('files-sdk/loader')
    const helper = imports.match(/const defineFilesConfig: typeof import\('([^']+)'\)\.defineFilesConfig/u)?.[1]
    expect(helper, 'Nitro must retain the public configuration auto-import declaration').toBeDefined()
    const referencedConfig = helper!.startsWith('.')
        ? resolve(directory, '.nuxt/types', helper!).replaceAll('\\', '/')
        : helper!
    // Compile Nitro's generated globals directly: shared declarations can otherwise hide a broken export path.
    const contract = resolve(directory, '.contract-config-autoimport')
    await mkdir(contract, { recursive: true })
    await Promise.all([
        writeFile(
            resolve(contract, 'types.ts'),
            `import type config from '../files.config'
import { defineFilesConfig as nativeDefinition } from ${JSON.stringify(referencedConfig)}
type IsAny<T> = 0 extends 1 & T ? true : false
const helperIsAny: IsAny<typeof defineFilesConfig> = false
const configIsAny: IsAny<typeof config> = false
const inferred = nativeDefinition({ storage: { adapter: 'memory' } })
inferred.storage.adapter satisfies 'memory'
void [helperIsAny, configIsAny]
`,
        ),
        writeFile(
            resolve(contract, 'tsconfig.json'),
            JSON.stringify({
                extends: '../.nuxt/tsconfig.server.json',
                compilerOptions: { types: ['node'] },
                include: [
                    '../.nuxt/types/nitro-imports.d.ts',
                    '../.nuxt/nuxt-files-sdk/storage-registry.d.ts',
                    '../node_modules/.cache/nuxt/.nuxt/nuxt-files-sdk/storage-registry.d.ts',
                    '../files.config.ts',
                    './types.ts',
                ],
            }),
        ),
    ])
    await runCommand('bun', ['x', 'vue-tsc', '--noEmit', '-p', '.contract-config-autoimport/tsconfig.json'], {
        cwd: directory,
        ...options,
    })
}

export const checkPublicExamples = async (directory: string, options: TypeCheckOptions = {}): Promise<void> => {
    options.signal?.throwIfAborted()
    const examplesDirectory = resolve(directory, '.contract-examples')
    await mkdir(examplesDirectory, { recursive: true })
    await writeFile(
        resolve(examplesDirectory, 'tsconfig.json'),
        JSON.stringify({
            extends: '../.nuxt/tsconfig.server.json',
            include: [
                '../.nuxt/types/imports.d.ts',
                '../.nuxt/types/nitro.d.ts',
                '../.nuxt/nuxt.server.d.ts',
                '../.nuxt/nuxt-files-sdk/storage-registry.d.ts',
                '../node_modules/.cache/nuxt/.nuxt/nuxt-files-sdk/storage-registry.d.ts',
                '../files.config.ts',
                '../types.contract.ts',
            ],
        }),
    )
    await runCommand('bun', ['x', 'vue-tsc', '--noEmit', '-p', '.contract-examples/tsconfig.json'], {
        cwd: directory,
        ...options,
    })
}
