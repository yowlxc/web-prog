import { timingSafeEqual } from 'node:crypto'
import { HttpError, readJson } from './http.js'

export async function receiveEvent(request, secret, audit, broadcast) {
    const input = request.headers['x-internal-secret']
    const supplied = Buffer.from(typeof input === 'string' ? input : '')
    const expected = Buffer.from(secret)
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new HttpError(403, 'Доступ запрещён')
    }

    const event = await readJson(request)
    if (!event || !['student.created', 'student.updated', 'student.deleted'].includes(event.type)
        || typeof event.eventId !== 'string' || !event.eventId
        || !Number.isSafeInteger(event.sequence) || event.sequence < 1
        || !Number.isInteger(event.isu) || !Number.isSafeInteger(event.adminId)
        || typeof event.adminName !== 'string' || typeof event.description !== 'string'
        || !Number.isFinite(Date.parse(event.occurredAt))
        || !['manual', 'csv'].includes(event.source)
        || (event.source === 'csv' && typeof event.jobId !== 'string')) {
        throw new HttpError(400, 'Некорректное событие')
    }
    // Acknowledge only after SQLite commits. Keep only the public event fields.
    const { eventId, sequence, type, isu, occurredAt, adminId, adminName, source, jobId, description } = event
    const saved = { eventId, sequence, type, isu, occurredAt, adminId, adminName, source, jobId, description }
    if (audit.append(saved)) broadcast(saved)
}
