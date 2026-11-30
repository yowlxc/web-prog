export default defineNuxtConfig({
    srcDir: 'src/',
    modules: ['@pinia/nuxt'],
    css: ['~/assets/style.css'],
    runtimeConfig: { javaBase: 'http://localhost:8080' },
    app: {
        head: {
            title: 'Студенческое общежитие',
            link: [{ rel: 'icon', href: '/favicon/cat.png' }]
        }
    }
})
