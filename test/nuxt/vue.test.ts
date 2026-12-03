import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

import { fixtureDirectory, runFixture, startFixtureServer } from '../utils/fixture'

test('[NUXT-002][TYPE-018] Nuxt 4 with Nitro v3 typechecks and builds native Vue composable auto-imports', async () => {
    await expect(runFixture('nuxt4-vue')).resolves.toBeUndefined()
    const output = await readFile(resolve(fixtureDirectory('nuxt4-vue'), '.output/nitro.json'), 'utf8')
    expect(JSON.parse(output).versions.nitro).toMatch(/^3\./u)

    const server = await startFixtureServer('nuxt4-vue')
    try {
        const page = await fetch(server.url)
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('Files composables')
        const files = await fetch(`${server.url}/api/files`)
        expect(files.status).toBe(200)
        expect(await files.text()).toBe('fs')
    } finally {
        await server.close()
    }
})
