import { definePlugin } from 'nitro'

import { docsCacheHeaders } from '../utils/cache-policy'

export default definePlugin((nitroApp) => {
    nitroApp.hooks.hook('response', (response, event) => {
        const path = new URL(event.req.url).pathname
        const headers = docsCacheHeaders(path, response.status, response.headers.has('set-cookie'))
        if (!headers) return
        const vary = response.headers.get('vary')
        for (const [name, value] of Object.entries(headers)) response.headers.set(name, value)
        if (path === '/' && headers['cache-control'] !== 'no-store' && vary) {
            response.headers.set('vary', /\bcookie\b/iu.test(vary) ? vary : `${vary}, Cookie`)
        }
    })
})
