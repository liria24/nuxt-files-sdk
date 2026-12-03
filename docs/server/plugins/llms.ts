import { definePlugin } from 'nitro'
import { useServerHooks } from 'nuxt/server'

import { flattenNavigation } from '#shared/utils/navigation'

import { getDocsContent } from '../utils/content'

export default definePlugin(() => {
    useServerHooks().hook('llms:generate', async (event, options) => {
        const content = await getDocsContent(event)
        const home = await content.get<Record<string, unknown>>('/')
        if (typeof home?.data.description === 'string') options.description = home.data.description

        options.sections.push({
            title: 'Documentation',
            links: [
                ...(home ? [{ title: 'Introduction', href: `${options.domain}/raw/index.md` }] : []),
                ...flattenNavigation(await content.navigation()).map((item) => ({
                    title: item.title,
                    href: `${options.domain}/raw${item.path}.md`,
                })),
            ],
        })
    })
})
