import { diagnostics } from '../diagnostics'

/** Gateway routes need a Nitro server builder; other builders retain only the basic runtime. */
export const requireFilesGateway = (routes: number, nitro: boolean): void => {
    if (routes > 0 && !nitro) throw diagnostics.NUXT_FILES_GATEWAY_UNAVAILABLE()
}
