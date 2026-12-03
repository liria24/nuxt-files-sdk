import { resolve } from 'node:path'

import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { expectLeanOutput } from '../utils/assertions'
import { directorySize, fixtureDirectory, outputPaths, readOutput, runFixture } from '../utils/fixture'

let nuxtOutput = ''
let nitroOutput = ''
let generatedOutput = ''
let generatedRuntime = ''
let paths: string[] = []
let nuxtServerBytes = 0
let nuxtClientBytes = 0
let nitroServerBytes = 0
const secret = 'NUXT_FILES_TEST_SECRET_123456'

describe('Bundle contract', () => {
    beforeAll(async () => {
        process.env.NUXT_AWS_SECRET_ACCESS_KEY = secret
        try {
            await runFixture('nuxt4')
            await runFixture('nitro-v2')
        } finally {
            delete process.env.NUXT_AWS_SECRET_ACCESS_KEY
        }
        const nuxt = fixtureDirectory('nuxt4')
        const nitro = fixtureDirectory('nitro-v2')
        nuxtOutput = await readOutput(resolve(nuxt, '.output'))
        nitroOutput = await readOutput(resolve(nitro, '.output'))
        generatedOutput = await readOutput(resolve(nuxt, '.nuxt/nuxt-files-sdk'))
        generatedRuntime = await readOutput(resolve(nuxt, '.nuxt/nuxt-files-sdk'), true)
        paths = [...(await outputPaths(resolve(nuxt, '.output'))), ...(await outputPaths(resolve(nitro, '.output')))]
        ;[nuxtServerBytes, nuxtClientBytes, nitroServerBytes] = await Promise.all([
            directorySize(resolve(nuxt, '.output/server')),
            directorySize(resolve(nuxt, '.output/public')),
            directorySize(resolve(nitro, '.output/server')),
        ])
    })

    test('outputs contain only the selected providers, plugins and runtime graph', () => {
        expect(nuxtOutput).toMatch(/name:\s*["']versioning["']/u)
        expectLeanOutput(nuxtOutput, paths, [
            'files-sdk/vue',
            'devframe',
            '@nuxt/devtools-kit',
            '@vitejs/devtools',
            // DevTools-only diagnostic hints stay out of production.
            'Check the storage shape in the active',
        ])
        expectLeanOutput(nitroOutput, paths, ['@nuxt/kit', 'devframe', '@nuxt/devtools', 'files-sdk/vue'])
        expect(generatedRuntime).toContain('from "#files-sdk/fs"')
        for (const provider of ['appwrite', 'azure', 'gcs', 'google-drive', 'r2', 's3']) {
            expect(generatedRuntime).not.toContain(`files-sdk/${provider}`)
        }
        for (const output of [nuxtOutput, nitroOutput]) {
            expect(output).not.toContain('files-sdk/loader')
            expect(output).not.toContain('files-sdk/providers')
            expect(output).not.toContain('AKAMAI_ACCESS_KEY_ID')
            expect(output).not.toContain('YANDEX_ACCESS_KEY_ID')
        }
    })

    test('measured deployment outputs stay within budget', () => {
        // oxlint-disable-next-line no-console -- These measurements are the CI size report.
        console.info({ nuxtServerBytes, nuxtClientBytes, nitroServerBytes })
        expect(nuxtServerBytes).toBeLessThanOrEqual(3_500_000)
        expect(nuxtClientBytes).toBeLessThanOrEqual(250_000)
        expect(nitroServerBytes).toBeGreaterThan(0)
        expect(nitroServerBytes).toBeLessThanOrEqual(350_000)
    })

    test('production and generated outputs contain no fixture secret', () => {
        expect(nuxtOutput).not.toContain(secret)
        expect(nuxtOutput).not.toContain('NUXT_FILES_DEV_ONLY')
        expect(nitroOutput).not.toContain(secret)
        expect(generatedOutput).not.toContain(secret)
    })
})
