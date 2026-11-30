import { randomUUID } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { requireAdmin } from './auth.js'

export function attachWebSocket(server, java, origins) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false })
    const clients = new Map()
    let batch = []
    let batchTimer = null
    let flushing = false

    server.on('upgrade', (request, socket, head) => {
        if (request.url !== '/ws' || !origins.has(request.headers.origin)) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
            return
        }
        wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws))
    })

    function send(ws, value) {
        if (ws.readyState !== WebSocket.OPEN) return
        if (ws.bufferedAmount > 512 * 1024) {
            ws.close(1013, 'Slow consumer')
            return
        }
        ws.send(JSON.stringify(value))
    }

    function fail(ws, code, message, requestId) {
        send(ws, { type: 'error', requestId, error: { code, message } })
    }

    async function check(ws, client) {
        if (!client.identity) return false
        if (client.identity.expiry <= Date.now()) {
            ws.close(4401, 'Session expired')
            return false
        }
        try {
            await requireAdmin(java, client.token)
            return ws.readyState === WebSocket.OPEN
        } catch (error) {
            ws.close(error.status === 401 ? 4401 : error.status === 403 ? 4403 : 1013, 'Authorization unavailable')
            return false
        }
    }

    wss.on('connection', ws => {
        const client = { alive: true, authenticating: false, identity: null, token: null, expiryTimer: null }
        const authTimer = setTimeout(() => ws.close(4401, 'Authentication required'), 5000)
        clients.set(ws, client)
        ws.on('error', () => ws.terminate())
        ws.on('pong', () => { client.alive = true })
        ws.on('close', () => {
            clients.delete(ws)
            clearTimeout(authTimer)
            clearTimeout(client.expiryTimer)
        })
        ws.on('message', async (data, binary) => {
            let frame
            try {
                if (binary) throw new Error()
                frame = JSON.parse(data.toString('utf8'))
            } catch {
                fail(ws, 'INVALID_JSON', 'Ожидается текстовое сообщение JSON')
                ws.close(1007, 'Invalid JSON')
                return
            }
            const requestId = frame?.requestId
            if (frame?.type !== 'auth' || typeof requestId !== 'string' || requestId.length > 80
                || client.authenticating || client.identity) {
                fail(ws, 'INVALID_MESSAGE', 'Ожидается сообщение auth с requestId',
                    typeof requestId === 'string' && requestId.length <= 80 ? requestId : undefined)
                ws.close(1008, 'Unsupported message')
                return
            }

            client.authenticating = true
            try {
                const token = frame.payload?.accessToken
                const identity = await requireAdmin(java, token)
                if (ws.readyState !== WebSocket.OPEN) return
                clearTimeout(authTimer)
                client.identity = identity
                client.token = token
                client.expiryTimer = setTimeout(() => ws.close(4401, 'Session expired'), identity.expiry - Date.now())
                send(ws, { type: 'auth.ok', requestId, payload: { expiresAt: identity.expiry } })
            } catch (error) {
                const status = error.status
                const code = status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE'
                fail(ws, code, error.message, requestId)
                ws.close(status === 401 ? 4401 : status === 403 ? 4403 : 1013, code)
            }
        })
    })

    const heartbeat = setInterval(() => {
        for (const [ws, client] of clients) {
            if (ws.readyState !== WebSocket.OPEN) continue
            if (!client.alive) {
                ws.terminate()
                continue
            }
            client.alive = false
            ws.ping()
            if (client.identity) void check(ws, client)
        }
    }, 15_000)
    heartbeat.unref()

    async function flush() {
        batchTimer = null
        flushing = true
        const current = batch
        batch = []
        await Promise.all([...clients.entries()].map(async ([ws, client]) => {
            const relevant = current.filter(item => item.owner === null || item.owner === client.identity?.id)
            if (relevant.length && await check(ws, client)) {
                for (const { message } of relevant) send(ws, message)
            }
        }))
        flushing = false
        if (batch.length) schedule()
    }

    function schedule() {
        if (!batchTimer && !flushing) batchTimer = setTimeout(() => void flush(), 200)
    }

    function enqueue(owner, message) {
        if (![...clients.values()].some(client => client.identity
            && (owner === null || owner === client.identity.id))) return
        if (batch.length >= 4096) {
            for (const ws of clients.keys()) ws.close(1013, 'Resync required')
            batch = []
            return
        }
        batch.push({ owner, message })
        schedule()
    }

    server.on('close', () => {
        clearInterval(heartbeat)
        clearTimeout(batchTimer)
        wss.close()
    })

    return {
        student: event => enqueue(null, { type: event.type, eventId: event.eventId, payload: event }),
        job: (owner, type, payload) => enqueue(owner, { type, eventId: randomUUID(), payload }),
        terminate: () => { for (const ws of clients.keys()) ws.terminate() }
    }
}
