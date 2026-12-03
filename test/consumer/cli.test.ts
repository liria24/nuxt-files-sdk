import { rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { installConsumer, packageManager, runConsumerScript } from '../utils/consumer-install'
import { copyPackedConsumer, packPackage } from '../utils/fixture'
import { runPackedNuxtCliSession } from '../utils/packed-cli-session'

let packed: Awaited<ReturnType<typeof packPackage>>
describe('Packed CLI lifecycle', () => {
    beforeAll(async () => {
        packed = await packPackage()
    })
    afterAll(async () => {
        if (packed) await rm(packed.directory, { recursive: true, force: true })
    })
    test('exact archive runs the real CLI lifecycle and portable gateway boundaries', async () => {
        const consumer = await copyPackedConsumer('nuxt4', resolve(packed.directory, 'cli-input'), packed.tarball)
        if (packageManager === 'pnpm') {
            await writeFile(resolve(consumer, '.npmrc'), 'hoist=false\nshamefully-hoist=false\n')
        }
        await expect(
            runPackedNuxtCliSession({ consumer, install: installConsumer, runScript: runConsumerScript }),
        ).resolves.toBeUndefined()
    }, 600_000)
})
