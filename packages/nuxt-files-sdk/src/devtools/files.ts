import type { RequestEvent } from '@nuxt/schema'
import type { Files } from 'files-sdk'
import { createFilesRouter, type FilesOperation } from 'files-sdk/api'

import { useServerFiles } from '../runtime'
import { runtimeDiagnostics } from '../runtime/diagnostics'
import { inspectFiles } from '../runtime/internal'
import { authorizeFilesDevtoolsRequest } from './auth'
import { FILES_DEVTOOLS_MAX_UPLOAD_SIZE } from './paths'

const readOperations = [
    'capabilities',
    'list',
    'head',
    'exists',
    'download',
] as const satisfies readonly FilesOperation[]
const writeOperations = [...readOperations, 'upload', 'delete'] as const satisfies readonly FilesOperation[]
export const filesDevtoolsOperations = (write: boolean): readonly FilesOperation[] =>
    write ? writeOperations : readOperations
const getFiles: (name?: string) => Files = useServerFiles

const resolveFiles = (request: Request): Files => {
    const requested = new URL(request.url).searchParams.get('storage') ?? undefined
    const storages = inspectFiles().storages
    if (storages.length === 1 && storages[0]?.name === undefined) {
        if (requested !== undefined) throw runtimeDiagnostics.NUXT_FILES_UNKNOWN_STORAGE({ name: requested })
        return getFiles()
    }
    if (requested === undefined || !storages.some(({ name }) => name === requested)) {
        throw runtimeDiagnostics.NUXT_FILES_UNKNOWN_STORAGE({ name: requested })
    }
    return getFiles(requested)
}

export const createFilesDevtoolsHandler = (write: boolean) => {
    const router = createFilesRouter({
        files: resolveFiles,
        operations: filesDevtoolsOperations(write),
        maxUploadSize: FILES_DEVTOOLS_MAX_UPLOAD_SIZE,
        secret: crypto.randomUUID(),
    })
    return async (event: RequestEvent, secret: string): Promise<Response> => {
        if (!(await authorizeFilesDevtoolsRequest(event.req, secret))) {
            return new Response(null, { status: 401 })
        }
        const url = event.url
        if (event.req.method === 'GET' && url.searchParams.get('op') === 'devtools') {
            return Response.json({ write, maxUploadSize: FILES_DEVTOOLS_MAX_UPLOAD_SIZE })
        }
        return router.handle(event.req)
    }
}
