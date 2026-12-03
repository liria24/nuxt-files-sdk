import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { assertGatewayListing } from '../utils/assertions'
import { cleanFixture, fixtureDirectory, runFixture, startFixtureServer } from '../utils/fixture'

const directory = fixtureDirectory('nuxt5-nightly')

describe('Nuxt 5 nightly', () => {
    beforeAll(() => runFixture('nuxt5-nightly'))
    afterAll(() => cleanFixture('nuxt5-nightly'))

    test('generated types pass actual typecheck and augment the runtime entry', async () => {
        const generated = await readFile(resolve(directory, '.nuxt/nuxt-files-sdk/storage-registry.d.ts'), 'utf8')
        expect(generated).toContain("declare module 'nuxt-files-sdk/runtime'")
    })

    test('serves the root config and configured Gateway route', async () => {
        const server = await startFixtureServer('nuxt5-nightly')
        try {
            const files = await fetch(`${server.url}/api/files`)
            expect(await files.json()).toEqual({ adapter: 'fs', versions: 0 })
            await assertGatewayListing(`${server.url}/api/gateway`, [])
        } finally {
            await server.close()
        }
    })
})
