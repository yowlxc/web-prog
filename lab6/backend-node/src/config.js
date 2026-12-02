export const maxUploadBytes = 10 * 1024 * 1024
export const maxRows = 10_000

export function readConfig(env = process.env) {
    if (!env.INTERNAL_SECRET || env.INTERNAL_SECRET.length < 32) {
        throw new Error('INTERNAL_SECRET должен быть не короче 32 символов')
    }

    const origins = new Set((env.WS_ORIGINS || 'http://localhost:8081,http://127.0.0.1:8081')
        .split(',').map(origin => origin.trim()).filter(Boolean))
    for (const origin of origins) {
        const url = new URL(origin)
        if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
            throw new Error('WS_ORIGINS должен содержать точные HTTP(S) origins')
        }
    }
    return {
        port: Number(env.PORT || 3001),
        javaUrl: env.JAVA_URL || 'http://java:8080',
        dataDir: env.NODE_DATA_DIR || './data',
        internalSecret: env.INTERNAL_SECRET,
        origins
    }
}
