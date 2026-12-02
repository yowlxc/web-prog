import { HttpError } from './http.js'

export function bearer(request) {
    const header = request.headers.authorization
    return typeof header === 'string' ? /^Bearer ([^\s]+)$/i.exec(header)?.[1] : undefined
}

export async function requireAdmin(java, token) {
    if (typeof token !== 'string' || !token || token.length > 4096) {
        throw new HttpError(401, 'Требуется авторизация')
    }
    const identity = await java.identify(token)
    
    if (identity.role !== 'ADMIN') throw new HttpError(403, 'Требуется роль ADMIN')
    const expiry = Date.parse(identity.expiresAt)

    if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new HttpError(401, 'Сессия истекла')
    return { id: identity.id, expiry }
}
