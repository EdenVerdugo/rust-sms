<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import SqlBox from './SqlBox.vue'

// Definición de un objeto en una ventana de solo lectura, sin abrir pestaña (Alt+F12).
const props = defineProps<{ title: string; sql: string }>()
const emit = defineEmits<{ close: []; open: [] }>()

const maxed = ref(false)
const copied = ref(false)
async function copy() {
  try { await navigator.clipboard.writeText(props.sql); copied.value = true; setTimeout(() => (copied.value = false), 1500) } catch { /* sin portapapeles */ }
}
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
// el Esc se escucha en captura: con el foco en un editor Monaco, él se lo queda
onMounted(() => window.addEventListener('keydown', esc, true))
onUnmounted(() => window.removeEventListener('keydown', esc, true))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Definición" :style="maxed ? { width: '98vw', height: '96vh' } : undefined">
      <header>
        <h2>{{ title }}</h2>
        <span class="sp" />
        <button class="ghost" @click="copy">{{ copied ? '✓ Copiado' : 'Copiar' }}</button>
        <button class="ghost" title="Abre la definición en una pestaña nueva" @click="emit('open')">Abrir en pestaña</button>
        <button class="ghost" :title="maxed ? 'Restaurar tamaño' : 'Maximizar'" @click="maxed = !maxed">{{ maxed ? '❐' : '□' }}</button>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <SqlBox :model-value="sql" readonly />
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(1000px, 94vw); height: min(680px, 88vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 15px; }
.sp { flex: 1; }
.dlg :deep(.box) { margin: 10px 14px 14px; }
</style>
