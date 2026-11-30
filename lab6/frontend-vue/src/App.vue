<template>
    <NuxtPage />
    <ClientOnly>
        <div class="realtime-notice" role="status" aria-live="polite">
            <span v-if="notice">{{ notice }}</span>
        </div>
    </ClientOnly>
</template>

<script setup>
const notice = useNuxtApp().$realtime?.notice
</script>

<style scoped>
.realtime-notice {
    position: fixed;
    right: 1rem;
    bottom: 1rem;
    max-width: min(28rem, calc(100vw - 2rem));
    z-index: 20;
}
.realtime-notice span {
    display: block;
    padding: .8rem 1rem;
    border-radius: .5rem;
    background: #192b3a;
    color: #fff;
}
</style>
