import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { openStorage, createAudit } from './audit.js'
import { bearer, requireAdmin } from './auth.js'
import { readConfig } from './config.js'
import { receiveEvent } from './events.js'
import { HttpError, readJson, sendJson } from './http.js'
import { createJavaClient } from './javaClient.js'
import { createJobs } from './jobs.js'
import { attachWebSocket } from './websocket.js'


const jobId = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
const importPath = new RegExp('^/api/csv/imports/(' + jobId + ')(/file|/retry)?$')
const exportPath = new RegExp('^/api/csv/exports/(' + jobId + ')/file$')

export function createApp(config, java = createJavaClient(config.javaUrl)) {

    const db = openStorage(config.dataDir)
    const audit = createAudit(db)
    
    const server = createServer({ requestTimeout: 120_000 }, (request, response) => {
        void route(request, response).catch(error => {
            if (response.destroyed) return
            if (response.headersSent) {
                response.destroy()
                return
            }
            if (!error.status) console.error('Ошибка обработки запроса:', error.code || error.name)
            response.removeHeader('Content-Disposition')
            sendJson(response, error.status || 500, { message: error.status ? error.message : 'Внутренняя ошибка сервиса' })
        }).finally(() => {
            if (!request.complete && !request.destroyed) request.resume()
        })
    })

    const ws = attachWebSocket(server, java, config.origins)
    const jobs = createJobs(db, java, ws.job)
    
    server.once('close', () => db.close())

    async function route(request, response) {
        const { pathname, searchParams } = new URL(request.url, 'http://realtime')
        const method = request.method

        if (pathname === '/internal/events' && method === 'POST') {
            await receiveEvent(request, config.internalSecret, audit, ws.student)
            response.writeHead(204).end()
            return
        }
        if (pathname !== '/api/audit' && !pathname.startsWith('/api/csv/')) {
            throw new HttpError(404, 'Запрос не найден')
        }

        const token = bearer(request)
        const { id: owner } = await requireAdmin(java, token)

        if (pathname === '/api/audit' && method === 'GET') {
            const raw = searchParams.get('before')
            const before = raw === null ? undefined : Number(raw)
            if (raw !== null && (!/^\d+$/.test(raw) || !Number.isSafeInteger(before) || before < 1)) {
                throw new HttpError(400, 'Некорректная страница журнала')
            }
            return sendJson(response, 200, audit.page(before))
        }

        if (pathname === '/api/csv/imports' && method === 'POST') {
            const body = await readJson(request)
            if (typeof body?.priority !== 'boolean') throw new HttpError(400, 'Не указан режим импорта')
            return sendJson(
                response, 
                201, 
                await jobs.start(owner, token, body.priority)
            )
        }

        if (pathname === '/api/csv/exports' && method === 'POST') {
            return sendJson(response, 201, jobs.startExport(owner))
        }
        const job = importPath.exec(pathname)
        
        if (job) {
            const [, id, action] = job
            if (method === 'GET' && !action) return sendJson(response, 200, jobs.status(id, owner))
            if (method === 'PUT' && action === '/file') {
                const state = await jobs.upload(id, owner, token, request)
                return sendJson(response, 200, state)
            }
            if (method === 'POST' && action === '/retry') {
                return sendJson(response, 200, await jobs.retry(id, owner, token))
            }
        }
        const exportJob = exportPath.exec(pathname)
        if (exportJob && method === 'GET') return jobs.download(exportJob[1], owner, token, response)
        throw new HttpError(404, 'Запрос не найден')
    }

    return { server, ws }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const config = readConfig()
    const { server, ws } = createApp(config)
    server.listen(config.port, '0.0.0.0')
    function shutdown() {
        ws.terminate()
        server.close()
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
}
