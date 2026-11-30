import { clearStudentsCache } from '@/services/api'
import { createRealtime } from '@/services/realtime'

export default defineNuxtPlugin(() => {
    const auth = useAuthStore()
    const notice = shallowRef('')
    const studentListeners = new Set()
    const jobListeners = new Set()
    const importJobs = new Set()
    let noticeTimer

    function studentsChanged() {
        clearStudentsCache()
        for (const listener of studentListeners) listener()
    }

    function announce(text) {
        notice.value = text
        clearTimeout(noticeTimer)
        noticeTimer = setTimeout(() => { notice.value = '' }, 4500)
    }

    function invalidateImport(jobId) {
        if (importJobs.has(jobId)) return false
        importJobs.add(jobId)
        if (importJobs.size > 500) importJobs.delete(importJobs.values().next().value)
        studentsChanged()
        return true
    }

    const ws = createRealtime({
        makeSocket: url => new WebSocket(url),
        refresh: () => auth.restoreSession(),
        onConnected: () => {
            studentsChanged()
            for (const listener of jobListeners) listener({ type: 'connected' })
        },
        onFrame(frame) {
            if (frame.type.startsWith('student.')) {
                const { jobId, isu, description } = frame.payload
                if (jobId) {
                    if (invalidateImport(jobId)) announce('Список студентов обновлён после CSV-импорта')
                } else {
                    studentsChanged()
                    announce(description + ' · ИСУ ' + isu)
                }
            } else if (frame.type.startsWith('import.')) {
                for (const listener of jobListeners) listener(frame)
            }
        }
    })

    watch(() => auth.isAdmin ? auth.accessToken : null, token => {
        ws.setToken(token)
        if (!token) {
            notice.value = ''
            importJobs.clear()
        }
    }, { immediate: true })

    return { provide: { realtime: {
        notice,
        invalidateImport,
        onStudents(listener) {
            studentListeners.add(listener)
            return () => studentListeners.delete(listener)
        },
        onJobs(listener) {
            jobListeners.add(listener)
            return () => jobListeners.delete(listener)
        }
    } } }
})
