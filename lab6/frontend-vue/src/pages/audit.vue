<template>
    <section class="students-page">
        <NuxtLink to="/home" class="button-link">К списку студентов</NuxtLink>
        <h2>Журнал действий</h2>
        <div v-if="!loading && error">
            <ErrorMessage :error-message="error" />
            <button @click="load(index)">Повторить</button>
        </div>
        <p v-else-if="!loading && !items.length">Действий пока нет.</p>
        <div
            v-else
            class="table-wrapper"
            :aria-label="loading ? 'Загрузка журнала' : undefined"
            :aria-busy="loading"
        >
            <table>
                <thead>
                    <tr>
                        <th>Дата и время</th>
                        <th>Администратор</th>
                        <th>Действие</th>
                        <th>ИСУ</th>
                        <th>Описание</th>
                    </tr>
                </thead>
                <tbody v-if="loading">
                    <tr v-for="row in 8" :key="row" aria-hidden="true">
                        <td v-for="column in 5" :key="column">
                            <span class="skeleton-cell"></span>
                        </td>
                    </tr>
                </tbody>
                <tbody v-else>
                    <tr v-for="event in items" :key="event.eventId">
                        <td>{{ formatTime(event.occurredAt) }}</td>
                        <td>{{ event.adminName || event.adminId }}</td>
                        <td>{{ actions[event.type] }}</td>
                        <td>{{ event.isu }}</td>
                        <td>{{ event.description }} · {{ event.source === 'csv' ? 'CSV' : 'Вручную' }}</td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div class="pagination">
            <button :disabled="loading || index === 0" @click="load(index - 1)">Назад</button>
            <span>Страница {{ index + 1 }}</span>
            <button :disabled="loading || !next" @click="load(index + 1)">Далее</button>
            <button :disabled="loading" @click="load(0)">Обновить</button>
        </div>
    </section>
</template>

<script setup>
import { request } from '@/services/api'

definePageMeta({ middleware: 'admin' })
const items = shallowRef([])
const loading = ref(true)
const error = ref('')
const index = ref(0)
const next = ref(null)
const cursors = [null]
const actions = { 'student.created': 'Создание', 'student.updated': 'Изменение', 'student.deleted': 'Удаление' }
const formatTime = time => new Date(time).toLocaleString('ru-RU')

async function load(page) {
    loading.value = true
    error.value = ''
    try {
        const query = cursors[page] === null ? '' : '?before=' + cursors[page]
        const data = await request('/api/audit' + query)
        items.value = data.items
        index.value = page
        cursors[page + 1] = data.next
        next.value = data.next
    } catch (failure) {
        error.value = failure.message
    } finally {
        loading.value = false
    }
}

onMounted(() => load(0))
</script>
