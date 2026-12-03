import { runtimeDiagnostics } from './diagnostics'

/** Resolve on the server only. Never serialize the resolved value during generation. */
export const resolveGatewaySecret = async (
    routeSecret: string | undefined,
    environmentSecret: string | undefined,
    derive?: () => Promise<string>,
): Promise<string> => {
    if (routeSecret) return routeSecret
    if (environmentSecret) return environmentSecret
    if (derive) return derive()
    throw runtimeDiagnostics.NUXT_FILES_GATEWAY_SECRET()
}
