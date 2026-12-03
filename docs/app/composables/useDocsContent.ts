import { createContentClient } from 'comark-content/client'

export function useDocsContent() {
    const requestFetch = import.meta.server ? useRequestFetch() : $fetch
    return createContentClient({
        basePath: '/api/content',
        fetch: (url, options) => requestFetch(url, { ...options, body: options?.body }),
        plugins: [searchSectionsClient()],
    })
}
