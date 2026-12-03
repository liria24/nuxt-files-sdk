import type { RequestEvent } from 'nuxt/server'

export function recordDocsTiming(event: Pick<RequestEvent, 'res'>, name: string, started: number) {
    const metric = `${name};dur=${(performance.now() - started).toFixed(1)}`
    event.res.headers.append('server-timing', metric)
}
