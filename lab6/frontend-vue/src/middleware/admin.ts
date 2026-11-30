export default defineNuxtRouteMiddleware(() => {
    const canManage = import.meta.server
        ? useRequestEvent()?.context.labSession?.user.role === 'ADMIN'
        : useAuthStore().isAdmin
    if (!canManage) {
        useState('adminError', () => '').value = 'Доступ запрещён! Вы не администратор.'
        return navigateTo('/home', { replace: true })
    }
})
