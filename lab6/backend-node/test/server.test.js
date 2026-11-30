import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { createApp } from '../src/server.js'
import { HttpError } from '../src/http.js'

const origin = 'http://localhost:8081'
const header = 'isu,fio,group,dormNumber,roomNumber,dateInDorm,isForeign,notes'
const csv = header + '\n100001,Иванов Иван,P1234,1,101,2024-09-01,false,'
const secret = randomUUID()
const expiresAt = new Date(Date.now() + 60_000).toISOString()
const jobPaths = ['/api/csv/imports', '/api/csv/exports']

function deferred() {
    let resolve
    const promise = new Promise(done => { resolve = done })
    return { promise, resolve }
}

async function start(t, implementation = {}) {
    const config = { dataDir: await mkdtemp(join(tmpdir(), 'lab6-')),
        origins: new Set([origin]), internalSecret: secret }
    const java = {
        identify: async token => {
            if (token === 'user') return { id: 2, role: 'USER', expiresAt }
            if (token === 'admin' || token === 'other') return { id: token === 'admin' ? 1 : 3, role: 'ADMIN', expiresAt }
            throw new HttpError(401, 'Сессия истекла')
        },
        beginImport: async () => {},
        applyImport: async () => ({ added: 1, updated: 0, skipped: 0, conflicts: [] }),
        ...implementation
    }

    let app
    let base
    async function listen() {
        app = createApp(config, java)
        app.server.listen(0, '127.0.0.1')
        await once(app.server, 'listening')
        base = 'http://127.0.0.1:' + app.server.address().port
    }
    async function close() {
        app.ws.terminate()
        await new Promise(resolve => app.server.close(resolve))
    }
    await listen()
    t.after(async () => {
        await close()
        await rm(config.dataDir, { recursive: true, force: true })
    })

    return {
        java,
        request: (path, method, token, body, extraHeaders) => fetch(base + path, {
            method, body, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extraHeaders },
            signal: AbortSignal.timeout(10_000)
        }),
        connect: (socketOrigin = origin) => new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: socketOrigin }),
        restart: async () => { await close(); await listen() }
    }
}

async function authorize(socket, token) {
    await once(socket, 'open')
    const reply = once(socket, 'message')
    socket.send(JSON.stringify({ type: 'auth', requestId: 'test', payload: { accessToken: token } }))
    return JSON.parse((await reply)[0])
}

function event(sequence, type = 'student.created') {
    return { sequence, eventId: randomUUID(), type, isu: 100001, occurredAt: new Date().toISOString(),
        adminId: 1, adminName: 'Admin', source: 'manual', jobId: null, description: 'Проверка аудита' }
}

test('USER is denied by HTTP and WebSocket, and Origin is checked', { timeout: 15_000 }, async t => {
    const app = await start(t)
    for (const path of jobPaths) {
        assert.equal((await app.request(path, 'POST', 'user', '{"priority":false}')).status, 403)
    }
    assert.equal((await app.request('/api/audit', 'GET', 'user')).status, 403)
    assert.equal((await app.request('/api/audit', 'GET')).status, 401)

    const wrongOrigin = app.connect('https://different.example')
    const [error] = await once(wrongOrigin, 'error')
    assert.match(error.message, /403/)

    const user = app.connect()
    const closed = once(user, 'close')
    assert.equal((await authorize(user, 'user')).error.code, 'FORBIDDEN')
    assert.equal((await closed)[0], 4403)
})

test('job begins before upload, forbids other owners and never applies twice after restart', { timeout: 15_000 }, async t => {
    const boundary = deferred()
    const release = deferred()
    let applied = 0
    const app = await start(t, {
        beginImport: async () => { boundary.resolve(); await release.promise },
        applyImport: async (_, __, rows) => {
            applied++
            assert.equal(rows.length, 1)
            return { added: 1, updated: 0, skipped: 0, conflicts: [] }
        }
    })
    const pending = app.request(jobPaths[0], 'POST', 'admin', '{"priority":false}')
    let started = false
    pending.then(() => { started = true })
    await boundary.promise
    assert.equal(started, false)
    release.resolve()
    const { jobId } = await (await pending).json()
    const path = jobPaths[0] + '/' + jobId
    assert.equal((await app.request(path, 'GET', 'other')).status, 404)
    assert.equal((await app.request(path + '/file', 'PUT', 'other', csv)).status, 404)
    assert.equal((await app.request(path + '/retry', 'POST', 'other')).status, 404)

    const success = await (await app.request(path + '/file', 'PUT', 'admin', csv)).json()
    assert.equal(success.status, 'completed')
    await app.restart()
    assert.deepEqual(await (await app.request(path + '/retry', 'POST', 'admin')).json(), success)
    assert.equal(applied, 1)
})

test('outbox delivery deduplicates, survives restart, and WebSocket reauthenticates after disconnect', { timeout: 15_000 }, async t => {
    const app = await start(t)
    let socket = app.connect()
    assert.equal((await authorize(socket, 'admin')).type, 'auth.ok')

    const first = event(1)
    const headers = { 'X-Internal-Secret': secret }
    assert.equal((await app.request('/internal/events', 'POST', 'admin', JSON.stringify(first))).status, 403)
    const notice = once(socket, 'message')
    assert.equal((await app.request('/internal/events', 'POST', null, JSON.stringify(first), headers)).status, 204)
    assert.equal(JSON.parse((await notice)[0]).eventId, first.eventId)

    assert.equal((await app.request('/internal/events', 'POST', null, JSON.stringify(first), headers)).status, 204)
    const closed = once(socket, 'close')
    await app.restart()
    await closed
    const audit = await (await app.request('/api/audit', 'GET', 'admin')).json()
    assert.deepEqual(audit.items, [first])

    socket = app.connect()
    assert.equal((await authorize(socket, 'admin')).type, 'auth.ok')
    const second = event(2, 'student.updated')
    const next = once(socket, 'message')
    await app.request('/internal/events', 'POST', null, JSON.stringify(second), headers)
    assert.equal(JSON.parse((await next)[0]).eventId, second.eventId)

    const revoked = once(socket, 'close')
    app.java.identify = async () => { throw new HttpError(401, 'Сессия истекла') }
    await app.request('/internal/events', 'POST', null, JSON.stringify(event(3)), headers)
    assert.equal((await revoked)[0], 4401)
})

test('import notifications go only to the owner', { timeout: 15_000 }, async t => {
    const app = await start(t)
    const owner = app.connect()
    assert.equal((await authorize(owner, 'admin')).type, 'auth.ok')
    const other = app.connect()
    assert.equal((await authorize(other, 'other')).type, 'auth.ok')
    const ownerTypes = []
    const otherTypes = []
    for (const [socket, target] of [[owner, ownerTypes], [other, otherTypes]]) {
        socket.on('message', data => target.push(JSON.parse(data).type))
    }
    const { jobId } = await (await app.request(jobPaths[0], 'POST', 'admin', '{"priority":false}')).json()
    await app.request(jobPaths[0] + '/' + jobId + '/file', 'PUT', 'admin', csv)
    const ownerEvent = deferred()
    const otherEvent = deferred()
    owner.on('message', data => { if (JSON.parse(data).type === 'student.created') ownerEvent.resolve() })
    other.on('message', data => { if (JSON.parse(data).type === 'student.created') otherEvent.resolve() })
    await app.request('/internal/events', 'POST', null, JSON.stringify(event(1)), { 'X-Internal-Secret': secret })
    await Promise.all([ownerEvent.promise, otherEvent.promise])
    assert.ok(ownerTypes.includes('import.completed'))
    assert.deepEqual(otherTypes, ['student.created'])
})

test('a lost apply response survives restart and can be retried with the same jobId', { timeout: 15_000 }, async t => {
    const committed = new Map()
    const result = { added: 1, updated: 0, skipped: 0, conflicts: [] }
    const app = await start(t, {
        applyImport: async (id, token, rows) => {
            assert.equal(token, 'admin')
            assert.equal(rows[0].student.isu, 100001)
            if (committed.has(id)) return committed.get(id)
            committed.set(id, result)
            throw new HttpError(503, 'Сбой после фиксации')
        }
    })
    const { jobId } = await (await app.request(jobPaths[0], 'POST', 'admin', '{"priority":false}')).json()
    const path = jobPaths[0] + '/' + jobId
    assert.equal((await app.request(path + '/file', 'PUT', 'admin', csv)).status, 503)
    await app.restart()
    assert.equal((await (await app.request(path, 'GET', 'admin')).json()).status, 'applying')
    const completed = await (await app.request(path + '/retry', 'POST', 'admin')).json()
    assert.deepEqual(completed.result, result)
    assert.equal(committed.size, 1)
})

test('malformed WebSocket JSON is rejected and an authenticated connection expires', { timeout: 15_000 }, async t => {
    let until
    const app = await start(t, {
        identify: async () => ({ id: 1, role: 'ADMIN', expiresAt: until })
    })
    const invalid = app.connect()
    await once(invalid, 'open')
    const badMessage = once(invalid, 'message')
    const badClose = once(invalid, 'close')
    invalid.send('{')
    assert.equal(JSON.parse((await badMessage)[0]).error.code, 'INVALID_JSON')
    assert.equal((await badClose)[0], 1007)

    until = new Date(Date.now() + 1200).toISOString()
    const socket = app.connect()
    const closed = once(socket, 'close')
    assert.equal((await authorize(socket, 'admin')).type, 'auth.ok')
    assert.equal((await closed)[0], 4401)
})
