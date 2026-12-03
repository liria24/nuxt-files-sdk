import { defineErrorHandler } from 'nitro'
import { H3Event } from 'nitro/h3'

export default defineErrorHandler(async (error, event, { defaultHandler }) => {
    const { body, headers, status, statusText } = await defaultHandler(error, event, { json: true })
    const responseHeaders = new Headers(headers)
    if (event instanceof H3Event) {
        const retryAfter = event.res.headers.get('retry-after')
        if (retryAfter) responseHeaders.set('retry-after', retryAfter)
    }
    responseHeaders.set('cache-control', 'no-store')
    responseHeaders.set('cloudflare-cdn-cache-control', 'no-store')
    responseHeaders.set('content-security-policy', "script-src 'none'; frame-ancestors 'none';")
    responseHeaders.set('referrer-policy', 'no-referrer')
    responseHeaders.set('x-content-type-options', 'nosniff')
    responseHeaders.set('x-frame-options', 'DENY')
    return new Response(typeof body === 'string' ? body : (JSON.stringify(body) ?? null), {
        headers: responseHeaders,
        status,
        statusText,
    })
})
