export class HttpError extends Error {
    constructor(status, message) {
        super(message)
        this.status = status
    }
}

export function sendJson(response, status, value) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify(value))
}

export async function readJson(request, maxBytes = 8192) {
    let count = 0
    const chunks = []
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        count += chunk.length
        if (count > maxBytes) throw new HttpError(413, 'Превышен размер запроса')
        chunks.push(chunk)
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
        throw new HttpError(400, 'Некорректный JSON')
    }
}
