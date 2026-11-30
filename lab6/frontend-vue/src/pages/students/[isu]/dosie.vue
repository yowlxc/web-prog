<template>
    <section class="students-page">
        <button @click="navigateTo('/home')">Назад</button>
        <h2>Досье студента</h2>

        <div v-if="errorMessage">
            <ErrorMessage :error-message="errorMessage" />
        </div>
        <p v-else-if="isLoading">Загрузка...</p>

        <div v-else>
            <p><strong>ФИО:</strong> {{ student.fio }}</p>
            <p><strong>Группа:</strong> {{ student.group }}</p>
            <p><strong>ИСУ:</strong> {{ student.isu }}</p>
            <p><strong>Общежитие:</strong> {{ student.dormNumber }}</p>
            <p><strong>Комната:</strong> {{ student.roomNumber }}</p>
            <p><strong>Дата заселения:</strong> {{ student.dateInDorm?.split('-').reverse().join('.') }}</p>
            <p><strong>Иностранец:</strong> {{ student.isForeign ? 'Да' : 'Нет' }}</p>
            <p><strong>Примечания:</strong> {{ student.notes || '' }}</p>
        </div>
    </section>
</template>

<script setup>
import { getStudent } from '@/services/api'

definePageMeta({ alias: '/students/:isu' })

const route = useRoute()

const event = import.meta.server ? useRequestEvent() : null
const serverFetch = import.meta.server ? useRequestFetch() : null
const isu = encodeURIComponent(String(route.params.isu))
const { data: student, pending: isLoading, error } = await useAsyncData('student-' + isu, () => serverFetch
    ? serverFetch('/api/students/' + isu, { headers: { Authorization: 'Bearer ' + event.context.labSession.accessToken } })
    : getStudent(isu))
const errorMessage = computed(() => error.value
    ? (error.value.status === 404 || error.value.statusCode === 404 ? 'Студент не найден.' : 'Не удалось загрузить досье.')
    : '')
</script>

