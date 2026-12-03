import { defineHandler } from 'nuxt/server'

import { flattenNavigation } from '#shared/utils/navigation'

import { getDocsContent } from '../../utils/content'

export default defineHandler(async (event) => {
    const content = await getDocsContent(event)
    return ['/', ...flattenNavigation(await content.navigation()).map((item) => item.path)]
})
