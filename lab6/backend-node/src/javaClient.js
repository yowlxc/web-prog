import { HttpError } from './http.js'

export function createJavaClient(baseUrl) {
    async function call(path, token, options = {}) {
        const headers = { Authorization: 'Bearer ' + token }
        if (options.body !== undefined) headers['Content-Type'] = 'application/json'
        let response
        try {
            response = await fetch(baseUrl + '/internal/admin' + path, {
                method: options.method || 'GET',
                headers,
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                signal: AbortSignal.timeout(options.timeout || 15_000)
            })
        } catch {
            throw new HttpError(503, 'Сервис студентов временно недоступен')
        }
        if (response.ok) return response
        const failure = await response.json().catch(() => ({}))
        const fallback = {
            401: 'Сессия истекла',
            403: 'Требуется роль ADMIN',
            404: 'Задание не найдено',
            409: 'Конфликт состояния задания'
        }
        const status = response.status
        throw new HttpError(status >= 500 ? 503 : status, status >= 500
            ? 'Сервис студентов не смог обработать запрос'
            : failure.message || fallback[status] || 'Запрос отклонён')
    }

    return {
        identify: async token => (await call('/identity', token)).json(),
        beginImport: (id, token, priority) => call('/imports/' + id, token, { method: 'POST', body: { priority } }),
        applyImport: async (id, token, rows) => (await call('/imports/' + id + '/apply', token, {
            method: 'POST', body: rows, timeout: 120_000
        })).json(),
        exportSnapshot: token => call('/export', token, { timeout: 300_000 })
    }
}
