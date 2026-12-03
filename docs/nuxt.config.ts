import { fileURLToPath } from 'node:url'

const deployedSiteUrl = process.env.NUXT_PUBLIC_SITE_URL
const siteUrl =
    deployedSiteUrl ||
    (process.env.NODE_ENV === 'production' ? 'https://nuxt-files-sdk.liria.me' : 'http://localhost:3000')

export default defineNuxtConfig({
    compatibilityDate: '2026-09-04',

    devtools: { enabled: true },

    modules: [
        '@nuxt/devtools',
        '@nuxtjs/i18n',
        '@nuxt/fonts',
        '@nuxtjs/sitemap',
        '@nuxtjs/robots',
        'nuxt-llms',
        'nuxt-og-image',
        '@nuxt/ui',
        '@comark/vue',
        'nuxt-files-sdk',
    ],

    css: ['~/assets/css/main.css'],

    ignore: ['content/**'],

    vite: {
        optimizeDeps: {
            // Nuxt 4.6's installed-component scan cannot resolve i18n's virtual #components import.
            noDiscovery: true,
            include: ['@comark/vue', '@vueuse/core', 'comark-content/client', 'rangi'],
        },
    },

    runtimeConfig: {
        docs: {
            repository: 'liria24/nuxt-files-sdk',
            branch: 'main',
            contentDir: 'docs/content',
            contentPath: fileURLToPath(new URL('./content', import.meta.url)),
            refreshInterval: 60_000,
        },
        public: { siteUrl },
    },

    nitro: {
        preset: 'cloudflare-module',
        devServer: { runner: 'node-worker' },
        sourcemap: false,
        errorHandler: fileURLToPath(new URL('./server/error.ts', import.meta.url)).replaceAll('\\', '/'),
        cloudflare: {
            deployConfig: true,
            wrangler: {
                name: 'nuxt-files-sdk-docs',
                compatibility_date: '2026-09-04',
                compatibility_flags: ['nodejs_compat'],
                preview_urls: false,
                // oxlint-disable-next-line unicorn/no-useless-spread -- Nitro's Wrangler type omits Workers Previews.
                ...{ previews: {} },
                // oxlint-disable-next-line unicorn/no-useless-spread -- Nitro's Wrangler type omits Workers Cache options.
                ...{ cache: { enabled: true, cross_version_cache: false } },
                routes: [{ pattern: 'nuxt-files-sdk.liria.me', custom_domain: true }],
                kv_namespaces: [
                    {
                        binding: 'DOCS_CACHE',
                        id: 'f3da43e9be0643b2b83bcf193a6d267d',
                    },
                ],
                observability: {
                    enabled: true,
                },
            },
        },
        routeRules: {
            '/_nuxt/**': { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
        },
    },

    app: {
        head: {
            link: [{ rel: 'icon', href: `/favicon.ico`, sizes: '75x75' }],
        },
    },

    site: {
        url: siteUrl,
        name: 'Nuxt Files SDK',
    },

    i18n: {
        baseUrl: siteUrl,
        defaultLocale: 'en',
        locales: [{ code: 'en', language: 'en-US', name: 'English' }],
        strategy: 'no_prefix',
        detectBrowserLanguage: false,
    },

    fonts: {
        provider: 'google',
        throwOnError: true,
        families: [
            { name: 'Geist', global: true, weights: [400, 500, 600, 700] },
            { name: 'Geist Mono', global: true, weights: [400, 500, 600, 700] },
        ],
    },

    sitemap: {
        sources: ['/api/__sitemap__/urls'],
        excludeAppSources: ['nuxt:pages', '@nuxtjs/i18n:pages'],
    },

    llms: {
        domain: siteUrl,
        title: 'Nuxt Files SDK',
        description: 'Files SDK integration for Nuxt with DevTools.',
        sections: [],
        prerender: false,
    },

    ogImage: {
        security: { restrictRuntimeImagesToOrigin: true },
    },

    ui: {
        prose: true,
    },
})
