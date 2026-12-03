import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { expect, test, vi } from 'vite-plus/test'

import type { DependencyRequirement } from '../../packages/nuxt-files-sdk/src/integration/dependencies'
import { dependencyIssues, diagnoseDependencies } from '../../packages/nuxt-files-sdk/src/integration/diagnostics'
import type { PackageInfo } from '../../packages/nuxt-files-sdk/src/integration/resolve'

test('diagnoses from the SDK importer silently and only reports changed, confirmed failures', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'files-diagnostics-'))
    const manifestPath = resolve(root, 'package.json')
    const sdk: PackageInfo = {
        root,
        manifestPath,
        manifest: {
            name: 'files-sdk',
            version: '2.6.2',
            exports: { './adapter': './adapter.js' },
            peerDependencies: { 'test-peer': '^2.0.0' },
        },
    }
    const required: DependencyRequirement = {
        subpath: 'files-sdk/adapter',
        dependency: 'test-peer/client',
        necessity: 'required',
        reason: 'Static import',
    }
    const peer = resolve(root, 'node_modules/test-peer')
    const install = async (version: string, exports: Record<string, string>) => {
        await mkdir(peer, { recursive: true })
        await writeFile(resolve(peer, 'package.json'), JSON.stringify({ name: 'test-peer', version, exports }))
        await writeFile(resolve(peer, 'client.js'), '')
    }
    try {
        await writeFile(manifestPath, JSON.stringify(sdk.manifest))
        await writeFile(resolve(root, 'adapter.js'), '')
        const stdout = vi.spyOn(process.stdout, 'write')
        const stderr = vi.spyOn(process.stderr, 'write')
        let missing
        try {
            missing = diagnoseDependencies(sdk, [required])
            expect(missing[0]?.status).toBe('missing')
            expect(diagnoseDependencies(sdk, [{ ...required, necessity: 'unknown' }])[0]?.status).toBe('unknown')
            expect(diagnoseDependencies(sdk, [{ ...required, necessity: 'conditional' }])[0]?.status).toBe('unknown')
            expect(diagnoseDependencies(sdk, [required], { 'test-peer': '/user-alias.js' })[0]?.status).toBe('unknown')
            expect(diagnoseDependencies(sdk, [required], { 'test-peer': '/shim.js' }, ['test-peer'])[0]?.status).toBe(
                'missing',
            )
            expect(stdout).not.toHaveBeenCalled()
            expect(stderr).not.toHaveBeenCalled()
        } finally {
            stdout.mockRestore()
            stderr.mockRestore()
        }
        const state = new Set<string>()
        expect(dependencyIssues(missing, state)).toMatchObject({
            message: expect.stringContaining('test-peer/client missing'),
            packages: ['test-peer@^2.0.0'],
        })
        expect(dependencyIssues(missing, state)).toBeUndefined()
        await install('2.0.0', { './other': './client.js' })
        const unresolved = diagnoseDependencies(sdk, [required])
        expect(unresolved[0]?.status).toBe('unresolved')
        expect(dependencyIssues(unresolved, state)?.packages).toEqual([])
        await install('1.0.0', { './client': './client.js' })
        const incompatible = diagnoseDependencies(sdk, [required])
        expect(incompatible[0]?.status).toBe('incompatible')
        expect(dependencyIssues(incompatible, state)).toBeDefined()
        await install('2.1.0', { './client': './client.js' })
        const satisfied = diagnoseDependencies(sdk, [required])
        expect(satisfied[0]?.status).toBe('satisfied')
        expect(dependencyIssues(satisfied, state)).toBeUndefined()
        expect(state.size).toBe(0)
        expect(dependencyIssues(missing, state)).toBeDefined()
    } finally {
        await rm(root, { recursive: true, force: true })
    }
})
