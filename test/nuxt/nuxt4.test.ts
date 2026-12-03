import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { assertGatewayListing } from '../utils/assertions'
import {
    cleanFixture,
    fixtureDirectory,
    nuxtBuildDirectory,
    runCommand,
    runFixture,
    startFixtureServer,
} from '../utils/fixture'
import {
    checkDeclarationDocumentation,
    checkGeneratedTypes,
    checkPublicExamples,
    cleanTypeContracts,
} from '../utils/generated-types'
import { unconfiguredSuite } from '../utils/unconfigured'

const directory = fixtureDirectory('nuxt4')

describe('Nuxt 4', () => {
    beforeAll(() => runFixture('nuxt4'))
    afterAll(async () => {
        await cleanTypeContracts(directory)
        await cleanFixture('nuxt4')
    })

    test('serves the root config, shared registry and configured Gateway route', async () => {
        const server = await startFixtureServer('nuxt4')
        try {
            const files = await fetch(`${server.url}/api/files`)
            expect(await files.json()).toEqual({ adapter: 'fs', defaultAdapter: 'fs', versions: 0 })
            await assertGatewayListing(`${server.url}/api/gateway`, [])
        } finally {
            await server.close()
        }
    })

    test('generated named, default, native and plugin types pass actual typecheck', () =>
        expect(checkGeneratedTypes(directory)).resolves.toBeUndefined())

    test('fixture examples compile against generated consumer declarations', () =>
        expect(checkPublicExamples(directory)).resolves.toBeUndefined())

    test('public declarations and generated globals keep their documentation', async () => {
        const generated = resolve(await nuxtBuildDirectory(directory), 'nuxt-files-sdk')
        await expect(checkDeclarationDocumentation(generated)).resolves.toBeUndefined()
    })

    test('--envName staging selects $env.staging before provider generation', async () => {
        await cleanFixture('nuxt4')
        await runCommand('bunx', ['nuxt', 'prepare', '--envName', 'staging'], { cwd: directory })
        const generated = resolve(await nuxtBuildDirectory(directory), 'nuxt-files-sdk')
        const registry = await readFile(resolve(generated, 'registry.mjs'), 'utf8')
        const selected = await readFile(resolve(generated, 'selected.ts'), 'utf8')
        expect(registry).toContain('files-sdk/memory')
        expect(selected).toContain('staging')
        expect(selected).not.toContain('NUXT_FILES_DEV_ONLY')
        expect(selected).not.toContain('production-archive')
    })

    test('generate applies production then prerender', async () => {
        await cleanFixture('nuxt4')
        await runCommand('bunx', ['nuxt', 'generate'], { cwd: directory })
        const generated = resolve(await nuxtBuildDirectory(directory), 'nuxt-files-sdk')
        const resolved = await readFile(resolve(generated, 'resolved.mjs'), 'utf8')
        const selected = await readFile(resolve(generated, 'selected.ts'), 'utf8')
        expect(resolved.indexOf('raw["$prerender"]')).toBeLessThan(resolved.indexOf('raw["$production"]'))
        expect(selected).toContain('production-archive')
        expect(selected).toContain('$prerender')
        expect(selected).not.toContain('NUXT_FILES_DEV_ONLY')
    })
})

unconfiguredSuite('nuxt4')
