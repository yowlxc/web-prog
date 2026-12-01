import { useAuthStore } from '@/stores/auth'

export async function request(url, options = {}) {
    const method = options.method || 'GET'
    const authStore = import.meta.client ? useAuthStore() : null
    const headers = new Headers(options.headers)
    const authenticated = !url.startsWith('/api/auth/') && url !== '/api/users'

    if (authStore?.accessToken && authenticated) headers.set('Authorization', 'Bearer ' + authStore.accessToken)
    if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')

    async function send() {
        try {
            return await fetch(url, { method, headers, body: options.body, signal: options.signal, credentials: 'same-origin' })
        } catch (error) {
            if (error.name === 'AbortError') throw error
            throw new Error('Не удалось связаться с сервером.')
        }
    }

    let response = await send()
    if (response.status === 401 && authenticated && authStore) {
        const requestToken = headers.get('Authorization')
        if ((authStore.accessToken && requestToken !== 'Bearer ' + authStore.accessToken) || await authStore.restoreSession()) {
            headers.set('Authorization', 'Bearer ' + authStore.accessToken)
            response = await send()
        }
    }

    if (!response.ok) {
        const detail = await response.json().catch(() => ({}))
        const message = detail.message || Object.values(detail).join(', ')
            || (response.status === 413 ? 'Конфликт данных: размер CSV превышает 10 МиБ' : 'Ошибка ' + response.status)
        throw Object.assign(new Error(message), { status: response.status })
    }
    if (response.status === 204) return null
    return options.download ? response.blob() : response.json()
}

export const loginUser = (email, password) =>
    request('/api/auth/email', { method: 'POST', body: JSON.stringify({ email, password }) })
export const registerUser = (name, email, password) =>
    request('/api/users', { method: 'POST', body: JSON.stringify({ name, email, password }) })
export const logoutUser = () => request('/api/auth/logout', { method: 'POST' })
export const refreshToken = () => request('/api/auth/refresh', { method: 'POST' })

const filterKeys = ['fio', 'group', 'isu', 'dormNumber', 'isForeign', 'roomMin', 'roomMax', 'dateFrom', 'dateTo', 'notes']

export function fetchStudents(params = {}, signal) {
    const filters = Object.fromEntries(filterKeys
        .filter(key => params[key] !== undefined && params[key] !== null && params[key] !== '')
        .map(key => [key, params[key]]))
    const paging = { page: params.page ?? 0, size: params.size ?? 1000, sortBy: params.sortBy ?? 'isu', sortDir: params.sortDir ?? 'asc' }
    if (Object.keys(filters).length > 2) {
        return request('/api/students/query?' + new URLSearchParams(paging), {
            method: 'POST', body: JSON.stringify(filters), signal
        })
    }
    return request('/api/students?' + new URLSearchParams({ ...filters, ...paging }), { signal })
}

const studentsCache = new Map()
let cacheVersion = 0

export function clearStudentsCache() {
    studentsCache.clear()
    cacheVersion++
}

export async function getStudents(params, signal) {
    const key = JSON.stringify(params)
    const cached = studentsCache.get(key)
    if (cached && Date.now() - cached.time < 60_000) return cached.data

    const version = cacheVersion
    const data = await fetchStudents(params, signal)
    if (!Array.isArray(data)) throw new Error('Сервер вернул некорректный список студентов.')
    if (version === cacheVersion && !signal?.aborted) studentsCache.set(key, { data, time: Date.now() })
    return data
}

export const getStudent = isu => request('/api/students/' + isu)

export async function createStudent(student) {
    const result = await request('/api/students', { method: 'POST', body: JSON.stringify(student) })
    clearStudentsCache()
    return result
}

export async function updateStudent(isu, student) {
    const result = await request('/api/students/' + isu, { method: 'PATCH', body: JSON.stringify(student) })
    clearStudentsCache()
    return result
}

export async function deleteStudent(isu) {
    await request('/api/students/' + isu, { method: 'DELETE' })
    clearStudentsCache()
}
