import { expect } from 'vite-plus/test'

export const postGateway = (url: string, body: object, user?: string, signal?: AbortSignal) =>
    fetch(url, {
        method: 'POST',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', ...(user && { 'x-files-user': user }) },
        body: JSON.stringify(body),
    })

/** Check the storage selected by a generated route, independently of its framework launcher. */
export const assertGatewayListing = async (
    url: string,
    keys: string[],
    user?: string,
    signal?: AbortSignal,
): Promise<void> => {
    const response = await postGateway(url, { op: 'list' }, user, signal)
    expect(response.status).toBe(200)
    const result = (await response.json()) as { items: { key: string }[] }
    expect(result.items.map((item) => item.key)).toEqual(keys)
}

/** Built-in Files SDK plugins that no fixture imports. */
const unusedPlugins = ['audit', 'cache', 'compression', 'encryption', 'failover', 'tiering', 'tracing', 'usage', 'zip']

/** A deployment output contains only the selected providers, plugins and runtime graph. */
export const expectLeanOutput = (runtime: string, paths: string[], forbidden: string[] = []): void => {
    expect(paths.filter((path) => /node_modules\/(?:@aws-sdk|@azure|@google-cloud)\//u.test(path))).toEqual([])
    for (const plugin of unusedPlugins) {
        expect(runtime, plugin).not.toMatch(new RegExp(`name:\\s*["'\`]${plugin}["'\`]`, 'u'))
        expect(paths.filter((path) => path.includes(`files-sdk/dist/${plugin}/`))).toEqual([])
    }
    for (const value of forbidden) expect(runtime.includes(value), value).toBe(false)
}
