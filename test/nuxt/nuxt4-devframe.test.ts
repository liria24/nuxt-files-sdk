import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

// Load the native DevTools hook types for the test configuration.
// oxlint-disable-next-line import/no-empty-named-blocks, unicorn/require-module-specifiers
import type {} from '@nuxt/devtools/types'
import type { NuxtHooks } from '@nuxt/schema'
import { $fetch, setup, url, useTestContext } from '@nuxt/test-utils/e2e'
import { createFilesClient } from 'files-sdk/client'
import { afterAll, describe, expect, test, vi } from 'vite-plus/test'

import type { FilesDevtoolsSnapshot } from '../../packages/nuxt-files-sdk/src/devtools/snapshot'
import { cleanFixture, fixtureDirectory, installFixture } from '../utils/fixture'

await cleanFixture('nuxt4')
await installFixture('nuxt4')
const authHome = await mkdtemp(resolve(tmpdir(), 'nuxt-files-auth-'))
vi.stubEnv('XDG_CONFIG_HOME', authHome)
// Exercise native DevTools, which otherwise skips setup under test runners.
vi.stubEnv('VITEST', undefined)
vi.stubEnv('TEST', undefined)
vi.stubEnv('NODE_ENV', 'development')
afterAll(async () => {
    vi.unstubAllEnvs()
    await rm(authHome, { recursive: true, force: true })
})

describe('Nuxt DevFrame development endpoint', async () => {
    let host: Parameters<NuxtHooks['devtools:ready']>[0] | undefined
    await setup({
        runner: 'vitest',
        rootDir: fixtureDirectory('nuxt4'),
        browser: false,
        dev: true,
        server: false,
        build: true,
        nuxtConfig: {
            modules: ['@nuxt/devtools'],
            devtools: { enabled: true },
            hooks: {
                'devtools:ready': (context) => {
                    host = context
                },
            },
        },
    })

    let authorization = ''

    test('[DEV-004] registers the Files tab and serves the shared UI with a real registry snapshot', async () => {
        // Use the prepared Nuxt instance so the same server receives test overrides.
        const context = useTestContext()
        const listener = await context.nuxt!.server!.listen(0, { hostname: '127.0.0.1' })
        context.url = listener.url
        ;(context.teardown ??= []).push(() => listener.close())
        const { dock, devtools } = await vi.waitFor(
            () => {
                const readyHost = host
                const registeredDock = readyHost?.docks.views.get('nuxt-files-sdk')
                if (!readyHost || registeredDock?.type !== 'iframe')
                    throw new Error('The Files iframe is not registered')
                return { dock: registeredDock, devtools: readyHost }
            },
            { timeout: 10_000 },
        )
        expect(dock).toMatchObject({ url: '/__nuxt-files-sdk/', groupId: 'nuxt' })
        const response = await fetch(url(dock.url))
        const html = await response.text()
        expect(response.status, html).toBe(200)
        expect(html).toContain('<title>Files</title>')
        expect(html).toContain('File browser')
        expect(html).toContain('Capabilities')
        expect(html.replace(/\s+/gu, ' ')).toContain('Queue or webhook connections are not verified')
        expect(html).toContain('src="./app.js"')
        const connection = await fetch(url(`${dock.url}__connection.json`))
        expect(connection.status).toBe(200)
        expect(await connection.json()).toMatchObject({ backend: 'websocket' })
        const script = await fetch(url('/__nuxt-files-sdk/app.js'))
        const javascript = await script.text()
        expect(script.status, javascript).toBe(200)
        expect(script.headers.get('content-type')).toContain('javascript')
        expect(javascript).not.toMatch(/from\s*["'](?:devframe|files-sdk)/u)
        for (const headers of [new Headers(), new Headers({ authorization: 'Bearer invalid' })]) {
            expect((await fetch(url('/__nuxt-files-api/snapshot'), { headers })).status).toBe(401)
        }
        const { token } = (await devtools.scope('nuxt-files-sdk').rpc.call('issue-http-token')) as { token: string }
        expect(token).toEqual(expect.any(String))
        authorization = `Bearer ${token}`
        const snapshot = await $fetch<FilesDevtoolsSnapshot>('/__nuxt-files-api/snapshot', {
            headers: { authorization },
        })
        expect(snapshot.storages).toEqual([
            { name: 'archive', adapter: 'fs', plugins: ['versioning'], initialized: false },
            { name: 'blob', adapter: 'fs', plugins: [], initialized: false },
        ])
        expect(snapshot.diagnostics).toEqual([])
        const api = await fetch(url('/api/files'))
        expect(api.status, await api.text()).toBe(200)
        const initialized = await $fetch<FilesDevtoolsSnapshot>('/__nuxt-files-api/snapshot', {
            headers: { authorization },
        })
        expect(initialized.storages).toEqual(
            snapshot.storages.map((storage) => ({
                ...storage,
                initialized: true,
                capabilities: expect.objectContaining({
                    publicUrl: storage.name === 'blob',
                    resumable: true,
                    events: false,
                    signedUrl: { supported: false, contentType: false, disposition: false, expiry: 'none' },
                    signedUpload: { supported: false, contentType: false, maxSize: false },
                }),
            })),
        )
    })

    test('[DEV-005] browses, uploads, downloads, and deletes through the native Files gateway', async () => {
        const endpoint = url('/__nuxt-files-api/files?storage=blob')
        const origin = new URL(endpoint).origin
        const access = await fetch(`${endpoint}&op=devtools`, { headers: { authorization } }).then(
            (response) => response.json() as Promise<{ write: boolean; maxUploadSize: number }>,
        )
        expect(access).toEqual({ write: true, maxUploadSize: 10 * 1024 * 1024 })

        const files = createFilesClient({ endpoint, headers: { authorization, origin } })
        await files.upload('docs/hello.txt', 'hello devtools', { contentType: 'text/plain' })
        expect(await files.exists('docs/hello.txt')).toBe(true)
        expect(await files.head('docs/hello.txt')).toMatchObject({ size: 14, contentType: 'text/plain' })
        expect((await files.head(['docs/hello.txt'])).results).toHaveLength(1)
        const root = await files.list({ delimiter: '/' })
        expect(root.prefixes).toContain('docs/')
        const listed = await files.list({ prefix: 'docs/', delimiter: '/' })
        expect(listed.items).toEqual([
            expect.objectContaining({ key: 'docs/hello.txt', size: 14, contentType: 'text/plain' }),
        ])
        expect(await (await files.download('docs/hello.txt')).text()).toBe('hello devtools')
        await files.delete('docs/hello.txt')
        expect(await files.exists('docs/hello.txt')).toBe(false)
    })
})
