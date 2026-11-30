<template>
    <section class="csv-controls" aria-label="Обмен данными студентов">
        <form class="csv-form" @submit.prevent="importFile">
            <label>
                CSV-файл
                <input type="file" accept=".csv,text/csv" :disabled="busy || applying" @change="pickFile">
            </label>
            <div class="priority-option">
                <label>
                    <input v-model="priority" type="checkbox" :disabled="busy || resumable"
                           aria-describedby="priority-help">
                    Приоритетная загрузка?
                </label>
                <small id="priority-help">Обновлять существующих студентов по ИСУ</small>
            </div>
            <button type="submit" :disabled="busy || !file || applying">Импорт CSV</button>
            <button v-if="applying && !busy" type="button" @click="resumeImport">Продолжить импорт</button>
            <button v-if="resumable && !busy" type="button" @click="resetJob">Начать новое задание</button>
        </form>
        <div class="csv-actions">
            <button :disabled="exporting" @click="exportFile">Экспорт CSV</button>
            <small>Все студенты</small>
            <NuxtLink to="/audit">Журнал действий</NuxtLink>
        </div>

        <div aria-live="polite">
            <p v-if="stage" role="status">{{ stage }}</p>
            <progress v-if="busy" aria-label="Прогресс импорта" :value="uploadPercent ?? undefined" max="100" />
            <p v-if="job?.result">
                Добавлено: {{ job.result.added }}, обновлено: {{ job.result.updated }}, пропущено: {{ job.result.skipped }}.
            </p>
            <p v-if="job?.result?.conflicts.length">
                Не загружены из-за одновременных изменений. ИСУ: {{ job.result.conflicts.join(', ') }}.
            </p>
        </div>
        <ErrorMessage v-if="error" :error-message="error" />
    </section>
</template>

<script setup>
import { request } from '@/services/api'

const realtime = useNuxtApp().$realtime
const auth = useAuthStore()
const key = 'lab6:import:' + auth.user.id
const file = shallowRef(null)
const priority = ref(false)
const job = ref(null)
const busy = ref(false)
const exporting = ref(false)
const error = ref('')
const uploadPercent = ref(null)
const applying = computed(() => job.value?.status === 'applying')
const resumable = computed(() => ['created', 'uploading', 'checking', 'applying'].includes(job.value?.status))
const statusText = {
    created: 'Задание создано. Выберите CSV-файл.',
    uploading: 'Загрузка файла…',
    checking: 'Проверка данных…',
    applying: 'Импорт студентов…',
    completed: 'Импорт завершён.',
    completed_with_conflicts: 'Импорт завершён с конфликтами.',
    rejected: 'Импорт отклонён.',
    error: 'Ошибка импорта.'
}
const stage = computed(() => statusText[job.value?.status] || (busy.value ? 'Создаётся задание…' : ''))
let unsubscribe
function pickFile(event) {
    file.value = event.target.files?.[0] || null
}

function acceptState(state) {
    if (job.value?.result && state.jobId === job.value.jobId && !state.result) return
    job.value = { ...job.value, ...state }
    if (state.total > 0) uploadPercent.value = Math.min(100, Math.floor(state.bytes * 100 / state.total))
    if (state.status !== 'uploading') uploadPercent.value = null
    if (state.message) error.value = state.message
    if (state.result && (state.result.added || state.result.updated)) realtime.invalidateImport(state.jobId)
    if (state.result || ['rejected', 'error'].includes(state.status)) sessionStorage.removeItem(key)
}

async function restoreJob(id) {
    try {
        const state = await request('/api/csv/imports/' + id)
        if (!job.value || job.value.jobId === id) {
            priority.value = state.priority
            acceptState(state)
        }
    } catch (failure) {
        if (failure.status === 404) sessionStorage.removeItem(key)
        else error.value = failure.message
    }
}

async function importFile() {
    if (busy.value || !file.value) return
    error.value = ''
    if (file.value.size > 10 * 1024 * 1024) {
        error.value = 'Конфликт данных: размер CSV превышает 10 МиБ'
        return
    }
    busy.value = true
    try {
        if (!resumable.value) {
            const state = await request('/api/csv/imports', {
                method: 'POST', body: JSON.stringify({ priority: priority.value })
            })
            job.value = state
            sessionStorage.setItem(key, state.jobId)
        }
        const id = job.value.jobId
        acceptState(await request('/api/csv/imports/' + id + '/file', {
            method: 'PUT', headers: { 'Content-Type': 'text/csv' }, body: file.value
        }))
    } catch (failure) {
        if (job.value?.jobId) await restoreJob(job.value.jobId)
        error.value = failure.message
    } finally {
        busy.value = false
    }
}

async function resumeImport() {
    if (busy.value || !applying.value) return
    busy.value = true
    error.value = ''
    try {
        acceptState(await request('/api/csv/imports/' + job.value.jobId + '/retry', { method: 'POST' }))
    } catch (failure) {
        error.value = failure.message
    } finally {
        busy.value = false
    }
}

function resetJob() {
    sessionStorage.removeItem(key)
    job.value = null
    error.value = ''
}

async function exportFile() {
    if (exporting.value) return
    exporting.value = true
    error.value = ''
    try {
        const { jobId } = await request('/api/csv/exports', { method: 'POST' })
        const blob = await request('/api/csv/exports/' + jobId + '/file', { download: true })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = 'students.csv'
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) {
        error.value = failure.message
    } finally {
        exporting.value = false
    }
}

onMounted(() => {
    const saved = sessionStorage.getItem(key)
    if (saved) void restoreJob(saved)
    unsubscribe = realtime.onJobs(frame => {
        if (frame.type === 'connected' && !busy.value) {
            const pending = sessionStorage.getItem(key)
            if (pending) void restoreJob(pending)
        }
        if (frame.payload?.jobId === job.value?.jobId && frame.payload) acceptState(frame.payload)
    })
})
onUnmounted(() => unsubscribe?.())
</script>

<style scoped>
.csv-controls {
    margin: 0 0 1.25rem;
    padding: 1rem;
    border: 1px solid #c8d3df;
    border-radius: .5rem;
    background: #f4f8fc;
    overflow-wrap: anywhere;
}
.csv-form, .csv-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: .75rem 1rem;
}
.csv-actions { margin-top: .75rem; }
.priority-option small { display: block; }
.csv-controls input[type="file"] { display: block; max-width: 100%; }
.csv-controls input[type="checkbox"] { width: auto; }
</style>
