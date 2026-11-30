export default defineNuxtRouteMiddleware(async to => {
    const publicPage = ['/login', '/register'].includes(to.path)
    let authenticated: boolean

    if (import.meta.server) {
        const event = useRequestEvent()!
        useResponseHeader('Cache-Control').value = 'private, no-store'
        const headers = useRequestHeaders(['cookie'])
        if (headers.cookie) {
            event.context.labSession = await useRequestFetch()('/api/auth/session', {
                headers, retry: 0
            }).catch(error => {
                if (error.statusCode === 401) return null
                throw createError({ statusCode: 503, statusMessage: 'Сервис авторизации недоступен' })
            })
        }
        authenticated = Boolean(event.context.labSession)
    } else {
        const auth = useAuthStore()
        authenticated = auth.isAuthenticated || await auth.restoreSession()
    }

    if (to.path === '/') return navigateTo(authenticated ? '/home' : '/login', { replace: true })
    if (!authenticated && !publicPage) return navigateTo('/login', { replace: true })
    if (authenticated && publicPage) return navigateTo('/home', { replace: true })
})
