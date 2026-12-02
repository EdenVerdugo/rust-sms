<script setup lang="ts">
// Barra de menú general de la aplicación (Archivo, Consulta, Ver): reutiliza el menú contextual como desplegable.
import { onMounted, onUnmounted, ref } from 'vue'
import ContextMenu from './ContextMenu.vue'
import type { MenuItem } from './menu'

defineProps<{ menus: { label: string; items: MenuItem[] }[] }>()

const open = ref(-1)
const pos = ref({ x: 0, y: 0 })
function show(i: number, e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  pos.value = { x: r.left, y: r.bottom + 2 }
  open.value = i
}
const click = (i: number, e: MouseEvent) => (open.value === i ? (open.value = -1) : show(i, e))
const hover = (i: number, e: MouseEvent) => { if (open.value >= 0 && open.value !== i) show(i, e) } // con uno abierto, pasar el mouse cambia de menú
const close = () => (open.value = -1)
const esc = (e: KeyboardEvent) => e.key === 'Escape' && close()
onMounted(() => { window.addEventListener('mousedown', close); window.addEventListener('keydown', esc) })
onUnmounted(() => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc) })
</script>

<template>
  <nav class="menubar">
    <button v-for="(m, i) in menus" :key="m.label" :class="['ghost', { on: open === i }]" @mousedown.stop @click="click(i, $event)" @mouseenter="hover(i, $event)">{{ m.label }}</button>
    <ContextMenu v-if="open >= 0" :key="open" :x="pos.x" :y="pos.y" :items="menus[open].items" @close="close" />
  </nav>
</template>

<style scoped>
.menubar { display: flex; gap: 2px; margin-left: 14px; }
.menubar button { padding: 3px 10px; }
.menubar .on { background: var(--hover); }
</style>
