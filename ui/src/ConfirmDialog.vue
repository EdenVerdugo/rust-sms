<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'

export interface Choice { label: string; value: string; primary?: boolean; danger?: boolean }
defineProps<{ title: string; message: string; choices: Choice[] }>()
const emit = defineEmits<{ choose: [value: string] }>()

// Esc equivale a cancelar
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('choose', 'cancel')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('choose', 'cancel')">
    <div class="dialog" role="alertdialog" :aria-label="title">
      <h2>{{ title }}</h2>
      <p>{{ message }}</p>
      <footer>
        <button v-for="c in choices" :key="c.value" :class="[{ primary: c.primary, danger: c.danger }]" @click="emit('choose', c.value)">{{ c.label }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: #0009; }
.dialog { width: min(420px, 92vw); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0 0 8px; font-size: 16px; }
p { margin: 0 0 16px; color: var(--muted); line-height: 1.5; word-break: break-word; }
footer { display: flex; justify-content: flex-end; gap: 8px; }
</style>
