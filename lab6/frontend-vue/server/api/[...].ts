export default defineEventHandler(event => {
    const url = getRequestURL(event)
    if (!/^\/api\/(auth|users|students)(?:\/|$)/.test(url.pathname)) {
        throw createError({ statusCode: 404 })
    }
    const base = useRuntimeConfig(event).javaBase
    return proxyRequest(event, base + url.pathname + url.search)
})
