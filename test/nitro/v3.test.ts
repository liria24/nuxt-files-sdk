import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

import { expectLeanOutput } from '../utils/assertions'
import { fixtureDirectory, outputPaths, readOutput } from '../utils/fixture'
import { nitroSuite } from './suite'

nitroSuite('nitro-v3', 'nitro/types', { adapter: 'fs', namedAdapter: 'fs', versions: 0 })

test('custom adapter and plugin resolver bundle only their imported dependencies', async () => {
    const directory = fixtureDirectory('nitro-v3')
    const plugin = await readFile(resolve(directory, 'node_modules/.nitro/nuxt-files-sdk/plugin.mjs'), 'utf8')
    expect(plugin).toContain('from "#files-sdk/fs"')
    expect(plugin).not.toContain('from "#files-sdk/memory"')
    const output = resolve(directory, '.output/server')
    expectLeanOutput(await readOutput(output), await outputPaths(output))
})
