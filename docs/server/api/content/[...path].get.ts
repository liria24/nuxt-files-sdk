import { defineHandler, getRouterParam } from 'nuxt/server'

import { getDocsContent } from '../../utils/content'
import { buildSearchSections } from '../../utils/search'
import { recordDocsTiming } from '../../utils/timing'

export default defineHandler(async (event) => {
    const content = await getDocsContent(event)
    if (getRouterParam(event, 'path') === 'search-sections') return buildSearchSections(content)
    const started = performance.now()
    const response = await content.handler(event.req)
    recordDocsTiming(event, 'docs-handler', started)
    return response
})
