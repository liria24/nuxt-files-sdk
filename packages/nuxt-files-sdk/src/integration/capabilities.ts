/** Gateway routes need a Nitro server builder; other builders retain only the basic runtime. */
export const requireFilesGateway = (routes: number, nitro: boolean): void => {
    if (routes > 0 && !nitro) {
        throw new Error(
            '[nuxt-files-sdk:gateway-unavailable] The selected server builder cannot mount Files Gateway routes.',
        )
    }
}
