import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { parseCsv } from '../src/csv.js'

const base = process.env.LAB6_URL || 'http://127.0.0.1:' + (process.env.WEB_PORT || 18106)
const email = process.env.ADMIN_EMAIL
const password = process.env.ADMIN_PASSWORD
assert.ok(email && password, 'Запустите отдельный тестовый Compose с ADMIN_EMAIL и ADMIN_PASSWORD')

async function http(path, { method = 'GET', token, data, cookie, status = 200 } = {}) {
    const headers = {}
    if (token) headers.Authorization = 'Bearer ' + token
    if (cookie) headers.Cookie = cookie
    if (data) headers['Content-Type'] = 'application/json'
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data),
        redirect: 'manual', signal: AbortSignal.timeout(30_000) })
    assert.equal(response.status, status, method + ' ' + path)
    return response
}

const anonymous = await http('/home', { status: 302 })
assert.equal(anonymous.headers.get('location'), '/login')
const tag = randomUUID().slice(0, 7)
const credentials = { email: tag + '@example.test', password: 'Test-' + randomUUID() }
await http('/api/users', { method: 'POST', data: { ...credentials, name: 'User' + tag.replace(/\d/g, digit => 'ghijklmnop'[Number(digit)]) }, status: 201 })

const userLogin = await http('/api/auth/email', { method: 'POST', data: credentials })
const userCookie = userLogin.headers.get('set-cookie').split(';')[0]
const user = (await userLogin.json()).accessToken
await http('/no-such-lab6-page', { cookie: userCookie, status: 404 })
assert.equal((await http('/audit', { cookie: userCookie, status: 302 })).headers.get('location'), '/home')
for (const path of ['/api/csv/imports', '/api/csv/exports']) {
    await http(path, { token: user, method: 'POST', data: { priority: true }, status: 403 })
}
await http('/api/audit', { token: user, status: 403 })
await http('/internal/admin/identity', { token: user, status: 404 })
await http('/internal/events', { token: user, method: 'POST', status: 404 })

const adminLogin = await http('/api/auth/email', { method: 'POST', data: { email, password } })
const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0]
const admin = (await adminLogin.json()).accessToken
const initial = { isu: 900001, fio: 'Лабораторный Студент', group: 'P1234', dormNumber: 1,
    roomNumber: 101, dateInDorm: '2024-09-01', isForeign: false, notes: 'Первая строка' }
await http('/api/students', { method: 'POST', token: user, data: initial, status: 403 })
await http('/api/students', { method: 'POST', token: admin, data: initial, status: 201 })
await http('/api/students/' + initial.isu, { method: 'PATCH', token: admin, data: { roomNumber: 204 } })
const persisted = await (await http('/api/students/' + initial.isu, { token: user })).json()
assert.equal(persisted.roomNumber, 204)
assert.equal(persisted.notes, initial.notes)
for (const url of ['/home', '/students/900001', '/students/900001/dosie']) {
    const response = await http(url, { cookie: adminCookie })
    assert.match(response.headers.get('cache-control'), /no-store/)
    const html = await response.text()
    assert.ok(html.includes(initial.fio), url + ' должен содержать студента в серверном HTML')
    assert.ok(!html.includes(admin), 'Access token попал в SSR payload')
}

const rotated = await http('/api/auth/refresh', { method: 'POST', cookie: adminCookie })
const freshCookie = rotated.headers.get('set-cookie').split(';')[0]
const freshAdmin = (await rotated.json()).accessToken
assert.ok(freshCookie !== adminCookie)
await http('/api/auth/refresh', { method: 'POST', cookie: adminCookie, status: 401 })

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true })
try {
    const page = await browser.newPage({ acceptDownloads: true })
    page.setDefaultTimeout(30_000)
    await page.addInitScript(() => {
        const NativeSocket = window.WebSocket
        window.labSockets = []
        window.WebSocket = class extends NativeSocket {
            constructor(...args) {
                super(...args)
                window.labSockets.push({ socket: this, authenticated: false, lastIsu: 0 })
                const entry = window.labSockets.at(-1)
                this.addEventListener('message', ({ data }) => {
                    const frame = JSON.parse(data)
                    if (frame.type === 'auth.ok') entry.authenticated = true
                    if (frame.type === 'student.created') entry.lastIsu = frame.payload.isu
                })
            }
        }
    })
    await page.goto(base + '/login')
    await page.locator('#login-email').fill(email)
    await page.locator('#login-password').fill(password)
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await page.waitForURL('**/home')
    await page.waitForFunction(() => window.labSockets.some(entry => entry.authenticated))
    assert.equal(await page.getByLabel('Приоритетная загрузка?').isChecked(), false)

    const filter = page.waitForResponse(response => response.url().includes('/api/students?')
        && response.url().includes('isu=930001') && response.ok())
    await page.locator('#filter-isu').fill('930001')
    await filter
    const requests = []
    page.on('request', request => {
        const url = new URL(request.url())
        if (url.pathname === '/api/students' || url.pathname.startsWith('/api/csv/')) {
            requests.push({ path: url.pathname, filter: url.searchParams.get('isu') })
        }
    })
    const header = 'isu,fio,group,dormNumber,roomNumber,dateInDorm,isForeign,notes'
    const rows = Array.from({ length: 1011 }, (_, index) =>
        (930001 + index) + ',Импортный Студент,P1234,1,101,2024-09-01,false,"Привет, ""студент""\r\nПримечание"')
    await page.locator('input[type=file]').setInputFiles({
        name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from('\uFEFF' + [header, ...rows].join('\r\n'))
    })
    await page.getByRole('button', { name: 'Импорт CSV', exact: true }).click()
    await page.getByText('Добавлено: 1011, обновлено: 0, пропущено: 0.').waitFor()
    await page.getByRole('cell', { name: 'Импортный Студент' }).waitFor()
    await page.waitForFunction(() => window.labSockets.some(entry => entry.lastIsu === 931011))
    const creation = requests.findIndex(request => request.path === '/api/csv/imports')
    const upload = requests.findIndex(request => request.path.endsWith('/file'))
    assert.ok(creation >= 0 && creation < upload)
    const listRequests = requests.filter(request => request.path === '/api/students')
    assert.ok(listRequests.length >= 1 && listRequests.length <= 3,
        'Таблица выполнила ' + listRequests.length + ' запросов на 1011 событий')
    assert.ok(listRequests.every(request => request.filter === '930001'))

    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Экспорт CSV', exact: true }).click()
    const download = await downloadEvent
    assert.equal(download.suggestedFilename(), 'students.csv')
    const exported = await parseCsv(await download.createReadStream())
    assert.equal(exported.length, 1012)
    assert.equal(exported.find(row => row.student.isu === 931011).student.notes, 'Привет, "студент"\r\nПримечание')

    const count = await page.evaluate(() => window.labSockets.length)
    const refreshedTable = page.waitForResponse(response => response.url().includes('/api/students?')
        && response.url().includes('isu=930001') && response.ok())
    await page.evaluate(() => window.labSockets.at(-1).socket.close(4000))
    await page.waitForFunction(previous => window.labSockets.length > previous
        && window.labSockets.at(-1).authenticated, count)
    await refreshedTable

    await page.getByRole('link', { name: 'Журнал действий' }).click()
    await page.getByRole('heading', { name: 'Журнал действий' }).waitFor()
    await page.getByRole('cell', { name: '931011', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Далее' }).click()
    await page.getByText('Страница 2', { exact: true }).waitFor()

    await page.goto(base + '/profile')
    await page.getByRole('button', { name: 'Выйти из системы' }).click()
    await page.waitForURL('**/login')
} finally {
    await browser.close()
}

const exportJob = await (await http('/api/csv/exports', { method: 'POST', token: freshAdmin, status: 201 })).json()
const csvResponse = await http('/api/csv/exports/' + exportJob.jobId + '/file', { token: freshAdmin })
assert.match(csvResponse.headers.get('content-type'), /text\/csv/)
assert.match(csvResponse.headers.get('content-disposition'), /attachment/)
const bytes = Buffer.from(await csvResponse.arrayBuffer())
assert.equal((await parseCsv(Readable.from([bytes]))).length, 1012)
const importedJob = await (await http('/api/csv/imports', { method: 'POST', token: freshAdmin,
    data: { priority: true }, status: 201 })).json()
const reapplied = await fetch(base + '/api/csv/imports/' + importedJob.jobId + '/file', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + freshAdmin, 'Content-Type': 'text/csv' },
    body: bytes, signal: AbortSignal.timeout(30_000)
})
assert.equal(reapplied.status, 200)
assert.deepEqual((await reapplied.json()).result, { added: 0, updated: 0, skipped: 1012, conflicts: [] })
const project = process.env.LAB6_TEST_PROJECT
function nodeContainer(action) {
    assert.match(project, /^lab6-check-[a-f0-9]{10}$/)
    execFileSync('docker', ['compose', '--env-file', '.env.e2e-' + project, '-p', project, action, 'node'],
        { stdio: 'ignore' })
}

if (project) nodeContainer('stop')
try {
    await http('/api/students/' + initial.isu, { method: 'DELETE', token: freshAdmin, status: 204 })
} finally {
    if (project) nodeContainer('start')
}

if (project) {
    const deadline = Date.now() + 30_000
    let delivered = false
    while (Date.now() < deadline) {
        const response = await fetch(base + '/api/audit', {
            headers: { Authorization: 'Bearer ' + freshAdmin }, signal: AbortSignal.timeout(5_000)
        })
        if (response.ok) {
            const { items } = await response.json()
            delivered = items.some(event => event.isu === initial.isu && event.type === 'student.deleted')
                && items.some(event => event.isu === 931011 && event.type === 'student.created')
            if (delivered) break
        } else {
            assert.ok([502, 503].includes(response.status))
        }
        await wait(250)
    }
    assert.ok(delivered, 'В журнале после запуска сохранились старые и появились отложенные события')
}
await http('/api/students/' + initial.isu, { token: user, status: 404 })
await http('/api/auth/logout', { method: 'POST', cookie: freshCookie, status: 204 })
await http('/api/audit', { token: freshAdmin, status: 401 })
console.log('Сквозная проверка Nginx, SSR, ролей, CRUD, CSV, журнала и WebSocket прошла.')
