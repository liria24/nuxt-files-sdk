import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'
import { parse } from 'yaml'

import { repositoryRoot } from '../utils/fixture'

type Workflow = {
    jobs: Record<string, { needs?: string[] | string; 'continue-on-error'?: boolean; steps?: { run?: string }[] }>
}

test('ci-ok awaits every blocking job and accepts only success', async () => {
    const ci = parse(await readFile(resolve(repositoryRoot, '.github/workflows/ci.yml'), 'utf8')) as Workflow
    const { 'ci-ok': gate, ...jobs } = ci.jobs
    const blocking = Object.entries(jobs)
        .filter(([, job]) => !job['continue-on-error'])
        .map(([name]) => name)
    expect(Array.isArray(gate?.needs) && gate.needs.toSorted()).toEqual(blocking.toSorted())
    expect(gate?.steps?.map(({ run }) => run).join('\n')).toContain('all(.[]; .result == "success")')
})

test('package, workspace and fixture lockfiles agree', async () => {
    const manifest = JSON.parse(
        await readFile(resolve(repositoryRoot, 'packages/nuxt-files-sdk/package.json'), 'utf8'),
    ) as { version: string; dependencies: Record<string, string>; peerDependencies: Record<string, string> }
    const lock = await readFile(resolve(repositoryRoot, 'bun.lock'), 'utf8')
    const lockedVersion = lock.match(
        /"packages\/nuxt-files-sdk": \{\s*"name": "nuxt-files-sdk",\s*"version": "([^"]+)"/u,
    )?.[1]
    expect(lockedVersion).toBe(manifest.version)
    for (const fixture of ['nuxt4', 'nuxt4-vue', 'nuxt5-nightly', 'nuxt-vite-server', 'nitro-v2', 'nitro-v3']) {
        const fixtureLock = await readFile(resolve(repositoryRoot, 'test/fixtures', fixture, 'bun.lock'), 'utf8')
        const [, dependency] = JSON.parse(fixtureLock.match(/"nuxt-files-sdk": (\[.*\]),/u)?.[1] ?? '[]')
        expect(dependency?.dependencies, fixture).toEqual(manifest.dependencies)
        expect(dependency?.peerDependencies, fixture).toEqual(manifest.peerDependencies)
    }
})
