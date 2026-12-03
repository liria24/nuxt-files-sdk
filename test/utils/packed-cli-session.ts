import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, resolve } from 'node:path'

import { closeOwnedProcess, runCommand } from './fixture'

interface SessionOptions {
    consumer: string
    install: (directory: string, options?: { timeout?: number; frozen?: boolean }) => Promise<string>
    runScript: (directory: string, script: string, options?: { timeout?: number }) => Promise<string>
}

const exists = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    )

/** Exercise the real CLI without Vitest's test-mode fork/watcher overrides. */
const nuxtCliEnvironment = (overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
    const env = { ...process.env }
    for (const name of Object.keys(env)) if (/^(?:VITEST|VITE_NODE|NUXT_TEST)/u.test(name)) delete env[name]
    for (const name of ['NODE_OPTIONS', 'FILES_API_SECRET', 'NUXT_IGNORE_LOCK', 'NUXT_LOCK']) delete env[name]
    return {
        ...env,
        NODE_ENV: 'development',
        NUXT_DEV_FORK_POOL_SIZE: '0',
        NITRO_NO_UNIX_SOCKET: '1',
        NUXT_TELEMETRY_DISABLED: '1',
        FORCE_COLOR: '0',
        ...overrides,
    }
}

const withEnvironment = async <T>(env: NodeJS.ProcessEnv, action: () => Promise<T>): Promise<T> => {
    const previous = { ...process.env }
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
    Object.assign(process.env, env)
    try {
        return await action()
    } finally {
        for (const name of Object.keys(process.env)) if (!(name in previous)) delete process.env[name]
        Object.assign(process.env, previous)
    }
}

const eventually = async <T>(name: string, action: () => Promise<T | undefined>, budget = 90_000): Promise<T> => {
    const deadline = Date.now() + budget
    while (Date.now() < deadline) {
        const value = await action()
        if (value !== undefined) return value
        await new Promise((done) => setTimeout(done, 100))
    }
    throw new Error(`Timed out: ${name}`)
}

const allocatePort = async (): Promise<number> => {
    const socket = createServer()
    await new Promise<void>((done, fail) => {
        socket.once('error', fail)
        socket.listen(0, '127.0.0.1', done)
    })
    const address = socket.address()
    assert(address && typeof address !== 'string')
    await new Promise<void>((done) => socket.close(() => done()))
    return address.port
}

/** Windows has no catchable SIGTERM: an IPC message lets the native CLI run its own shutdown. */
const nuxtCliBootstrap = `import { pathToFileURL } from 'node:url'
const [bin, ...args] = process.argv.slice(2)
process.argv = [process.execPath, bin, ...args]
process.on('message', message => {
  if (message !== 'files-cli-stop') return
  process.emit('SIGTERM')
  process.channel?.unref()
})
await import(pathToFileURL(bin).href)
`

const scanSecrets = async (directory: string, secrets: string[], skip?: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name)
        if (path === skip || entry.name === '.git') continue
        if (entry.isDirectory()) await scanSecrets(path, secrets, skip)
        else if (entry.isFile()) {
            const contents = await readFile(path)
            assert(
                secrets.every((secret) => !contents.includes(Buffer.from(secret))),
                `Canary leaked in ${entry.name}`,
            )
        }
    }
}

const scanConsumer = async (directory: string, secrets: string[]) => {
    await scanSecrets(directory, secrets, resolve(directory, 'node_modules'))
    for (const root of [
        resolve(directory, 'node_modules/.cache/nuxt/.nuxt'),
        resolve(directory, 'node_modules/.nitro'),
    ])
        if (await exists(root)) await scanSecrets(root, secrets)
}

const nuxtConfiguration = `export default defineNuxtConfig({
  compatibilityDate: '2026-09-04',
  modules: ['nuxt-files-sdk'],
  devtools: { enabled: false },
  extends: ['./layer'],
  runtimeConfig: { appSecret: '' },
})\n`

const authorization = (
    user: string,
    dependency = false,
) => `${dependency ? "import isNumber from 'files-cli-late-number'\n" : ''}
import { FilesError } from '#files-sdk'
export const authorize = async ({ req, event, operation }) => {
  const state = globalThis[Symbol.for('files-cli-state')]
  const user = req.headers.get('x-files-user')
  if (req !== event.req || req.signal !== event.req.signal || req.signal !== event.context.cliSignal) throw new Error('Native Request/signal identity failed')
  if (!(req.signal instanceof AbortSignal) || !(event.url instanceof URL) || event.url.href !== req.url) throw new Error('Native URL or signal type failed')
  if (event.context.cliUser !== user) throw new Error('Request context isolation failed')
  const body = req.method === 'POST' ? await req.clone().json() : undefined
  if (body && typeof body.op !== 'string') throw new Error('Native request body was lost')
  state.observations.push({ operation, bodyOp: body?.op, path: event.url.pathname })
  state.normalSignals.push(req.signal)
  event.res.headers.set('x-files-policy', 'portable-' + user)
  ${dependency ? "if (!isNumber(7)) throw new Error('Installed dependency was not reloaded')" : ''}
  if (user !== ${JSON.stringify(user)}) throw new FilesError('Unauthorized', 'Denied by session policy')
}
`

const filesConfiguration = `import { authorize } from './policy'
export default defineFilesConfig({
  storage: {
    archive: { adapter: 'memory', hooks: { onAction: () => globalThis[Symbol.for('files-cli-state')].order.push('user') } },
    blob: { adapter: 'memory' },
  },
  routes: [
    { path: '/api/route-a', storage: 'archive', secret: process.env.FILES_ROUTE_SECRET!, authorize },
    { path: '/api/route-b', storage: 'blob', secret: process.env.FILES_ROUTE_SECRET!, authorize },
    { path: '/api/route-c', storage: 'archive', authorize },
  ],
})\n`

const plugin = `import { Files } from '#files-sdk'
import { useServerFiles } from 'nuxt-files-sdk/runtime'
export default defineNitroPlugin(nitroApp => {
  const state = globalThis[Symbol.for('files-cli-state')] = { observations: [], order: [], actions: 0, normalSignals: [] }
  state.early = useServerFiles('archive')
  state.earlyOwned = state.early instanceof Files
  nitroApp.hooks.hook('files:action', () => { state.actions++; state.order.push('bridge') })
})\n`

const metadataHandler = `import { Files } from '#files-sdk'
import { useServerFiles } from 'nuxt-files-sdk/runtime'
import { defineEventHandler, useRuntimeConfig } from 'nuxt/server'
export default defineEventHandler(() => {
  const state = globalThis[Symbol.for('files-cli-state')]
  const { early, normalSignals, ...metadata } = state
  const client = useServerFiles('archive')
  return { ...metadata,
    normalRequestsAborted: normalSignals.some(signal => signal.aborted),
    appSecretMatchesRuntime: useRuntimeConfig().appSecret === process.env.NUXT_APP_SECRET,
    owned: client instanceof Files, reused: client === useServerFiles('archive'), earlyReused: client === early }
})\n`

const gateway = async (url: string, body: object, user = 'alice') => {
    const response = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-files-user': user },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
    })
    const text = await response.text()
    let payload: Record<string, any>
    try {
        payload = JSON.parse(text) as Record<string, any>
    } catch {
        payload = { message: text }
    }
    return { status: response.status, headers: response.headers, body: payload }
}

/** A presigned upload round-trips through the runtime-resolved route secret. */
const nativeUpload = async (base: string, path: string) => {
    const endpoint = `${base}${path}`
    const presign = await gateway(endpoint, {
        op: 'presign',
        files: [{ name: 'round-trip.txt', size: 5, type: 'text/plain' }],
    })
    assert.equal(presign.status, 200)
    const upload = presign.body.uploads[0] as {
        id: string
        key: string
        target: { method: string; url: string; headers: Record<string, string> }
    }
    const response = await fetch(upload.target.url, {
        method: upload.target.method,
        headers: { ...upload.target.headers, 'x-files-user': 'alice' },
        body: 'hello',
        signal: AbortSignal.timeout(15_000),
    })
    assert.equal(response.status, 200)
    const complete = await gateway(endpoint, { op: 'complete', completions: [{ id: upload.id, key: upload.key }] })
    assert.equal(complete.status, 200)
    assert.equal(complete.body.files[0].key, upload.key)
}

/**
 * Run the real Nuxt CLI against the exact packed archive and check integration-owned behavior:
 * RequestEvent forwarding, hook order, runtime secrets, configuration graph reloads and clean shutdown.
 */
export const runPackedNuxtCliSession = async ({ consumer, install, runScript }: SessionOptions): Promise<void> => {
    const directory = resolve(dirname(consumer), `nuxt-cli-${randomUUID()}`)
    const manifest = JSON.parse(await readFile(resolve(consumer, 'package.json'), 'utf8'))
    const dependency = manifest.dependencies['nuxt-files-sdk'] as string
    assert(dependency.startsWith('file:'), 'CLI verification requires the already packed archive')
    const archive = resolve(consumer, dependency.slice(5))
    const canaries = Array.from({ length: 4 }, () => `files-cli-${randomUUID()}-${randomUUID()}`)
    const redact = (text: string) => canaries.reduce((value, secret) => value.replaceAll(secret, '[redacted]'), text)
    const preparedEnv = nuxtCliEnvironment({ FILES_ROUTE_SECRET: canaries[0], NUXT_APP_SECRET: canaries[1] })
    const runtimeEnv = nuxtCliEnvironment({ FILES_ROUTE_SECRET: canaries[2], NUXT_APP_SECRET: canaries[3] })
    let child: ChildProcess | undefined
    let closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined
    let port: number | undefined
    let log = ''
    const failures: string[] = []
    try {
        await mkdir(directory, { recursive: true })
        manifest.type = 'module'
        manifest.dependencies['nuxt-files-sdk'] = `file:${archive.replaceAll('\\', '/')}`
        manifest.scripts = { prepare: 'nuxt prepare', build: 'nuxt build' }
        await writeFile(resolve(directory, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
        const npmrc = resolve(consumer, '.npmrc')
        if (await exists(npmrc)) await writeFile(resolve(directory, '.npmrc'), await readFile(npmrc))
        for (const path of ['server/api', 'server/plugins', 'server/middleware', 'layer'])
            await mkdir(resolve(directory, path), { recursive: true })
        const write = (path: string, contents: string) => writeFile(resolve(directory, path), contents)
        await write('nuxt.config.ts', nuxtConfiguration)
        await write(
            'layer/nuxt.config.ts',
            `import { fileURLToPath } from 'node:url'\nexport default defineNuxtConfig({ alias: { '@files-cli-layer': fileURLToPath(new URL('.', import.meta.url)) } })\n`,
        )
        await write('layer/index.ts', "export { authorize } from './permission'\n")
        await write('layer/permission.ts', authorization('carol'))
        await write('files.config.ts', filesConfiguration)
        await write('policy.ts', authorization('alice'))
        await write('server/plugins/00-files.ts', plugin)
        await write('server/api/session.get.ts', metadataHandler)
        await write(
            'server/middleware/context.ts',
            `import { defineEventHandler } from 'nuxt/server'\nexport default defineEventHandler(event => { event.context.cliUser = event.req.headers.get('x-files-user'); event.context.cliSignal = event.req.signal })\n`,
        )
        const installed = await withEnvironment(preparedEnv, () => install(directory))
        assert(!canaries.some((secret) => installed.includes(secret)), 'Installation log contains no secret')
        for (const script of ['prepare', 'build']) {
            const output = await withEnvironment(preparedEnv, () => runScript(directory, script))
            assert(!canaries.some((secret) => output.includes(secret)), `${script} log contains no secret`)
        }
        await scanConsumer(directory, canaries)

        port = await allocatePort()
        const base = `http://127.0.0.1:${port}`
        const bin = (
            await runCommand(
                process.execPath,
                [
                    '--input-type=module',
                    '-e',
                    "import { createRequire } from 'node:module'; import { fileURLToPath, pathToFileURL } from 'node:url'; const manifest = createRequire(import.meta.url).resolve('nuxt/package.json'); console.log(fileURLToPath(new URL('./bin/nuxt.mjs', pathToFileURL(manifest))))",
                ],
                { cwd: directory },
            )
        ).trim()
        const bootstrap = resolve(directory, '.files-cli-bootstrap.mjs')
        await writeFile(bootstrap, nuxtCliBootstrap)
        const started = spawn(
            process.execPath,
            [
                bootstrap,
                bin,
                'dev',
                '--fork',
                '--no-tui',
                '--port',
                String(port),
                '--strictPort',
                '--host',
                '127.0.0.1',
            ],
            {
                cwd: directory,
                env: runtimeEnv,
                detached: process.platform !== 'win32',
                stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
            },
        )
        child = started
        started.stdout!.on('data', (chunk) => (log += chunk))
        started.stderr!.on('data', (chunk) => (log += chunk))
        closed = new Promise((done) => started.once('close', (code, signal) => done({ code, signal })))
        const status = async (): Promise<Record<string, any> | undefined> => {
            if (started.exitCode !== null) throw new Error('Real Nuxt CLI exited before completion')
            const response = await fetch(`${base}/api/session`, { signal: AbortSignal.timeout(1500) }).catch(
                () => undefined,
            )
            return response?.ok ? response.json() : undefined
        }
        let current = await eventually('real forked CLI readiness', status, 120_000)
        for (const name of ['earlyOwned', 'owned', 'reused', 'earlyReused', 'appSecretMatchesRuntime'])
            assert.equal(current[name], true, name)

        const endpoint = `${base}/api/route-a`
        const first = await gateway(endpoint, { op: 'list' })
        assert.equal(first.status, 200, JSON.stringify(first.body))
        assert.deepEqual(first.body, { items: [] })
        assert.equal(first.headers.get('x-files-policy'), 'portable-alice', 'Response headers survive')
        const parallel = await Promise.all(
            Array.from({ length: 4 }, (_, index) => gateway(endpoint, { op: 'list' }, index % 2 ? 'mallory' : 'alice')),
        )
        assert.deepEqual(
            parallel.map((value) => value.status),
            [200, 401, 200, 401],
        )
        // An explicit route secret and the derived appSecret both resolve at runtime.
        await nativeUpload(base, '/api/route-a')
        await nativeUpload(base, '/api/route-c')
        current = await eventually('native request metadata', status)
        assert.deepEqual(current.order.slice(0, 2), ['user', 'bridge'], 'User hook precedes the Nitro bridge')
        assert(current.actions > 0)
        assert(
            current.observations.some(
                (value: any) => value.operation === 'list' && value.bodyOp === 'list' && value.path === '/api/route-a',
            ),
        )
        assert.equal(current.normalRequestsAborted, false, 'Completed requests never abort their signals')

        const awaitGateway = (label: string, user: string, healthy: boolean) =>
            eventually(label, async () => {
                const result = await gateway(endpoint, { op: 'list' }, user).catch(() => undefined)
                return result && (healthy ? result.status === 200 : result.status >= 500) ? true : undefined
            })
        // A directly referenced policy refreshes without saving files.config.ts.
        await write('policy.ts', authorization('bob'))
        await awaitGateway('local policy refresh', 'bob', true)
        assert.equal((await gateway(endpoint, { op: 'list' }, 'alice')).status, 401)
        await write('policy.ts', 'export const authorize = false\n')
        assert.equal(
            (await gateway(endpoint, { op: 'list' }, 'bob')).status,
            503,
            'An invalid edit immediately rejects the old worker authorization',
        )
        await write('policy.ts', authorization('bob'))
        await awaitGateway('invalid authorization repair', 'bob', true)
        await write('policy.ts', 'export const authorize = (\n')
        await awaitGateway('syntax error fails closed', 'bob', false)
        await write('policy.ts', authorization('alice'))
        await awaitGateway('syntax correction resumes requests', 'alice', true)
        const invalidOffset = log.length
        await write('files.config.ts', filesConfiguration.replace("storage: 'blob'", "storage: 'missing'"))
        await awaitGateway('invalid route storage fails closed', 'alice', false)
        await eventually('invalid storage reached configuration validation', async () =>
            /NUXT_FILES_ROUTE_STORAGE|Invalid storage for route/u.test(log.slice(invalidOffset)) ? true : undefined,
        )
        await write('files.config.ts', filesConfiguration)
        await awaitGateway('configuration correction resumes requests', 'alice', true)
        // A Layer alias and its relative imports join the watched configuration graph.
        await write('policy.ts', "export { authorize } from '@files-cli-layer/index'\n")
        await awaitGateway('layer alias graph is active', 'carol', true)
        await write('layer/next-permission.ts', authorization('dana'))
        await write('layer/index.ts', "export { authorize } from './next-permission'\n")
        await awaitGateway('new referenced graph edge', 'dana', true)
        await write('layer/next-permission.ts', authorization('alice'))
        await awaitGateway('new relative source is watched', 'alice', true)
        // A missing dependency stays broken until installation alone makes it available.
        await write('layer/next-permission.ts', authorization('alice', true))
        await awaitGateway('missing dependency fails closed', 'alice', false)
        const late = resolve(directory, '.late-dependency')
        await mkdir(late, { recursive: true })
        await writeFile(
            resolve(late, 'package.json'),
            JSON.stringify({ name: 'files-cli-late-number', version: '1.0.0', type: 'module', exports: './index.js' }),
        )
        await writeFile(resolve(late, 'index.js'), "export default value => typeof value === 'number'\n")
        manifest.dependencies['files-cli-late-number'] = 'file:.late-dependency'
        await write('package.json', `${JSON.stringify(manifest, null, 2)}\n`)
        const installation = await withEnvironment(runtimeEnv, () => install(directory, { frozen: false }))
        assert(!canaries.some((secret) => installation.includes(secret)), 'Install log contains no secret')
        await awaitGateway('dependency addition without another edit', 'alice', true)

        await scanConsumer(directory, canaries)
        assert(!canaries.some((secret) => log.includes(secret)), 'CLI logs contain no secret')
    } catch (error) {
        failures.push(String(error))
    } finally {
        if (child) {
            try {
                await closeOwnedProcess(child, { ipcMessage: 'files-cli-stop' })
                assert.deepEqual(await closed, { code: 0, signal: null }, 'The native CLI exits cleanly')
                assert.doesNotMatch(log, /did not shut down|Exiting anyway|Could not shut|terminating it/u)
            } catch (error) {
                failures.push(`CLI shutdown: ${String(error)}`)
            }
        }
        if (port !== undefined) {
            const socket = createServer()
            try {
                await new Promise<void>((done, fail) => {
                    socket.once('error', fail)
                    socket.listen(port, '127.0.0.1', done)
                })
                await new Promise<void>((done) => socket.close(() => done()))
            } catch (error) {
                failures.push(`Listener cleanup: ${String(error)}`)
            }
        }
        await rm(directory, { recursive: true, force: true }).catch((error: unknown) =>
            failures.push(`Consumer directory cleanup: ${String(error)}`),
        )
    }
    if (failures.length) throw new Error(redact(`${failures.join('\n')}\nCLI output:\n${log}`))
}
