import { defineStore } from 'pinia'
import { loginUser, logoutUser, refreshToken, clearStudentsCache } from '@/services/api'

export const useAuthStore = defineStore('auth', () => {
    const user = ref(null)
    const accessToken = ref(null)
    const isAuthenticated = computed(() => Boolean(accessToken.value))
    const isAdmin = computed(() => user.value?.role === 'ADMIN')
    let restorePromise = null
    let logoutPending = false

    async function login(email, password) {
        const data = await loginUser(email, password)
        clearStudentsCache()
        accessToken.value = data.accessToken
        user.value = data.user
    }

    async function logout() {
        logoutPending = true
        try {
            await restorePromise
            await logoutUser()
        } finally {
            logoutPending = false
        }
        accessToken.value = null
        user.value = null
        clearStudentsCache()
    }

    function restoreSession() {
        if (logoutPending) return Promise.resolve(false)
        if (!restorePromise) {
            restorePromise = refreshToken().then(data => {
                accessToken.value = data.accessToken
                user.value = data.user
                return true
            }).catch(error => {
                if (error.status === 401) {
                    accessToken.value = null
                    user.value = null
                    clearStudentsCache()
                }
                return false
            }).finally(() => { restorePromise = null })
        }
        return restorePromise
    }

    return { user, accessToken, isAuthenticated, isAdmin, login, logout, restoreSession }
})
