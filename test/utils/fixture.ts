import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { cp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createTest } from '@nuxt/test-utils/e2e'

export const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url))
export const fixtureDirectory = (name: string) => resolve(repositoryRoot, 'test/fixtures', name)

export const runCommand = (
    command: string,
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal } = {},
): Promise<string> =>
    new Promise((resolveOutput, reject) => {
        options.signal?.throwIfAborted()
        const child = spawn(command, args, {
            cwd: options.cwd ?? repositoryRoot,
            env: { ...process.env, ...options.env },
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        let output = ''
        let failure: string | undefined
        const cancel = (reason: string) => {
            failure ??= reason
            void closeOwnedProcess(child, { timeout: 5000 }).catch(() => {})
        }
        const limit = options.timeout ?? 290_000
        const timer = setTimeout(() => cancel(`exceeded ${limit}ms`), limit)
        const abort = () => cancel('cancelled')
        options.signal?.addEventListener('abort', abort, { once: true })
        const settle = () => {
            clearTimeout(timer)
            options.signal?.removeEventListener('abort', abort)
        }
        child.stdout.on('data', (chunk) => (output += chunk))
        child.stderr.on('data', (chunk) => (output += chunk))
        child.once('error', (error) => {
            settle()
            reject(error)
        })
        child.once('close', (code) => {
            settle()
            if (failure || code !== 0)
                reject(new Error(`${command} ${args.join(' ')} failed (${failure ?? code})\n${output}`))
            else resolveOutput(output)
        })
    })
let packageBuild: Promise<string> | undefined

export const buildPackage = async (): Promise<string> => {
    if (process.env.VITEST && (await import('vite-plus/test')).inject('filesPackageBuilt')) return ''
    return (packageBuild ??= runCommand('bun', ['run', 'build']))
}

export const installFixture = async (name: string): Promise<string> => {
    await buildPackage()
    return runCommand(
        'bun',
        ['install', '--ignore-scripts', ...(name === 'nuxt5-nightly' ? [] : ['--frozen-lockfile'])],
        { cwd: fixtureDirectory(name) },
    )
}

export const cleanFixture = async (name: string): Promise<void> => {
    const directory = fixtureDirectory(name)
    await Promise.all(
        ['.nuxt', '.nitro', 'node_modules/.nitro', 'node_modules/.cache/nuxt/.nuxt', '.output', '.data'].map((entry) =>
            rm(resolve(directory, entry), { recursive: true, force: true }),
        ),
    )
}

export const runFixture = async (
    name: string,
    scripts: string[] = ['prepare', 'typecheck', 'build'],
): Promise<void> => {
    const directory = fixtureDirectory(name)
    await cleanFixture(name)
    await installFixture(name)
    for (const script of scripts) {
        await runCommand('bun', ['run', script], { cwd: directory })
    }
}

const visitOutput = async (
    directory: string,
    visitEntry: (path: string, isDirectory: boolean) => void | Promise<void>,
): Promise<void> => {
    const visited = new Set<string>()
    const visit = async (path: string): Promise<void> => {
        const canonical = await realpath(path)
        if (visited.has(canonical)) return
        visited.add(canonical)
        for (const entry of await readdir(path, { withFileTypes: true })) {
            const child = resolve(path, entry.name)
            // Windows package managers emit directory junctions in deployment outputs.
            const metadata = entry.isSymbolicLink() ? await stat(child) : entry
            if (metadata.isDirectory() || metadata.isFile()) await visitEntry(child, metadata.isDirectory())
            if (metadata.isDirectory()) await visit(child)
        }
    }
    await visit(directory)
}

export const readOutput = async (directory: string, runtimeOnly = false): Promise<string> => {
    const contents: string[] = []
    await visitOutput(directory, async (path, isDirectory) => {
        if (!isDirectory && (!runtimeOnly || /\.(?:js|mjs|cjs|html|css)$/u.test(path)))
            contents.push(await readFile(path, 'utf8'))
    })
    return contents.join('\n')
}

export const directorySize = async (directory: string): Promise<number> => {
    let bytes = 0
    await visitOutput(directory, async (path, isDirectory) => {
        if (!isDirectory) bytes += (await stat(path)).size
    })
    return bytes
}

export const outputPaths = async (directory: string): Promise<string[]> => {
    const paths: string[] = []
    await visitOutput(directory, (path) => {
        paths.push(relative(directory, path).replaceAll('\\', '/'))
    })
    return paths
}

/** Nuxt 4.6 may put generated framework files in its native node_modules cache. */
export const nuxtBuildDirectory = async (directory: string): Promise<string> => {
    for (const child of ['.nuxt', 'node_modules/.cache/nuxt/.nuxt']) {
        const candidate = resolve(directory, child)
        try {
            if ((await stat(resolve(candidate, 'nuxt-files-sdk'))).isDirectory()) return candidate
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
    }
    throw new Error('No generated Nuxt Files SDK directory exists')
}

export const startFixtureServer = async (
    name: string,
    options: {
        development?: boolean
        readyPath?: string
        signal?: AbortSignal
        directory?: string
        developmentCommand?: string[]
    } = {},
): Promise<{ url: string; close: () => Promise<void>; output: () => string }> => {
    options.signal?.throwIfAborted()
    const directory = options.directory ?? fixtureDirectory(name)
    const manifest = await readFile(resolve(directory, 'package.json'), 'utf8').then(JSON.parse, () => ({}))
    if (manifest.dependencies?.nuxt && !options.development && !options.readyPath) {
        const hooks = createTest({
            rootDir: directory,
            browser: false,
            dev: false,
            build: false,
            env: { NITRO_NO_UNIX_SOCKET: '1' },
            nuxtConfig: { nitro: { output: { dir: resolve(directory, '.output') } } },
        })
        let closing: Promise<void> | undefined
        const close = () => {
            options.signal?.removeEventListener('abort', abort)
            return (closing ??= hooks.afterAll())
        }
        const abort = () => {
            void close().catch(() => {})
        }
        try {
            await hooks.beforeAll()
            options.signal?.throwIfAborted()
            options.signal?.addEventListener('abort', abort, { once: true })
            const url = hooks.ctx.url!.replace(/\/$/u, '')
            return { url, close, output: () => hooks.ctx.serverLogs.join('\n') }
        } catch (error) {
            await close()
            throw error
        }
    }
    const reservation = createServer()
    await new Promise<void>((ready, reject) => {
        reservation.once('error', reject)
        reservation.listen(0, '127.0.0.1', ready)
    })
    const address = reservation.address()
    if (!address || typeof address === 'string') throw new Error('No fixture port allocated')
    const port = address.port
    await new Promise<void>((closed) => reservation.close(() => closed()))
    const child = spawn(
        'node',
        options.development
            ? [
                  ...(options.developmentCommand ?? ['node_modules/nuxt/bin/nuxt.mjs', 'dev', '--no-fork']),
                  '--port',
                  String(port),
                  '--host',
                  '127.0.0.1',
              ]
            : ['.output/server/index.mjs'],
        {
            cwd: directory,
            env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', NITRO_NO_UNIX_SOCKET: '1' },
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    )
    let output = ''
    let spawnError: Error | undefined
    child.on('error', (error) => (spawnError = error))
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const url = `http://127.0.0.1:${port}`
    let closing: Promise<void> | undefined
    const close = () => {
        options.signal?.removeEventListener('abort', abort)
        return (closing ??= closeOwnedProcess(child))
    }
    const abort = () => {
        void close().catch(() => {})
    }
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort()
    try {
        for (let attempt = 0; attempt < (options.development ? 300 : 100); attempt += 1) {
            options.signal?.throwIfAborted()
            if (spawnError) throw spawnError
            if (child.exitCode !== null || child.signalCode !== null)
                throw new Error(`Fixture server exited early.\n${output}`)
            if (
                await fetch(`${url}${options.readyPath ?? ''}`, {
                    signal: options.signal
                        ? AbortSignal.any([options.signal, AbortSignal.timeout(500)])
                        : AbortSignal.timeout(500),
                })
                    .then((response) => (options.readyPath ? response.ok : true))
                    .catch(() => false)
            ) {
                return { url, close, output: () => output }
            }
            await new Promise((resolveWait) => setTimeout(resolveWait, 100))
        }
        throw new Error(`Fixture server did not start.\n${output}`)
    } catch (error) {
        await close()
        throw error
    }
}

const exited = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null

const waitForExit = (child: ChildProcess, timeout: number): Promise<boolean> =>
    exited(child)
        ? Promise.resolve(true)
        : new Promise((done) => {
              const onExit = () => {
                  clearTimeout(timer)
                  done(true)
              }
              const timer = setTimeout(() => {
                  child.off('exit', onExit)
                  done(false)
              }, timeout)
              child.once('exit', onExit)
          })

/** Signal a spawned process tree: its process group on POSIX, `taskkill /T` on Windows. */
const signalTree = async (child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): Promise<void> => {
    if (!child.pid) return
    if (process.platform === 'win32') {
        if (!exited(child))
            await new Promise<void>((done) =>
                execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => done()),
            )
        return
    }
    try {
        process.kill(-child.pid, signal)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
}

/** Stop a spawned process (through an IPC message when given), then force-kill whatever remains. */
export const closeOwnedProcess = async (
    child: ChildProcess,
    options: { ipcMessage?: string; timeout?: number } = {},
): Promise<void> => {
    if (!exited(child)) {
        if (options.ipcMessage && child.connected) child.send(options.ipcMessage)
        else await signalTree(child, 'SIGTERM')
        if (!(await waitForExit(child, options.timeout ?? 20_000))) {
            await signalTree(child, 'SIGKILL')
            if (!(await waitForExit(child, 10_000))) throw new Error(`Process ${child.pid} survived forced cleanup`)
        }
    }
    // Reap descendants that outlived a graceful root exit.
    if (process.platform !== 'win32') await signalTree(child, 'SIGKILL')
}
export const packPackage = async (): Promise<{ directory: string; tarball: string }> => {
    const directory = join(tmpdir(), `nuxt-files-sdk-${crypto.randomUUID()}`)
    await mkdir(directory, { recursive: true })
    if (process.env.NUXT_FILES_TARBALL) {
        return { directory, tarball: resolve(process.env.NUXT_FILES_TARBALL) }
    }
    await runCommand('bun', ['pm', 'pack', '--destination', directory], {
        cwd: resolve(repositoryRoot, 'packages/nuxt-files-sdk'),
    })
    const tarball = (await readdir(directory)).find((entry) => entry.endsWith('.tgz'))
    if (!tarball) throw new Error('bun pm pack did not create a tarball')
    return { directory, tarball: resolve(directory, tarball) }
}

export const copyPackedConsumer = async (fixture: string, directory: string, tarball: string): Promise<string> => {
    const destination = resolve(directory, fixture)
    const ignored = new Set([
        'node_modules',
        '.nuxt',
        '.nitro',
        '.output',
        '.data',
        '.contract-invalid',
        '.contract-examples',
        '.contract-docs',
        'bun.lock',
    ])
    await cp(fixtureDirectory(fixture), destination, {
        recursive: true,
        filter: (source) => !ignored.has(basename(source)),
    })
    const packagePath = resolve(destination, 'package.json')
    const packageJson = JSON.parse(await readFile(packagePath, 'utf8')) as {
        dependencies: Record<string, string>
    }
    packageJson.dependencies['nuxt-files-sdk'] = `file:${tarball.replaceAll('\\', '/')}`
    delete packageJson.dependencies['files-sdk']
    if (fixture === 'nuxt4' && process.env.NUXT_FILES_NUXT_VERSION) {
        packageJson.dependencies.nuxt = process.env.NUXT_FILES_NUXT_VERSION
    }
    if (fixture === 'nitro-v2' && process.env.NUXT_FILES_NITRO2_VERSION) {
        packageJson.dependencies.nitropack = process.env.NUXT_FILES_NITRO2_VERSION
    }
    await writeFile(packagePath, `${JSON.stringify(packageJson, null, 4)}\n`)
    return destination
}
