<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

// Elegir qué columnas identifican una fila al editar una tabla sin llave primaria.
const props = defineProps<{ table: string; columns: string[]; selected: string[]; hasSaved: boolean }>()
const emit = defineEmits<{ apply: [names: string[]]; reset: []; close: [] }>()

const picked = ref(new Set(props.selected))
const toggle = (c: string) => { const s = new Set(picked.value); if (!s.delete(c)) s.add(c); picked.value = s }
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dialog" role="dialog" aria-label="Llave para editar">
      <h2>Llave para editar {{ table }}</h2>
      <small>
        {{ table }} no tiene llave primaria. Marca la columna o columnas que identifican una fila: el <code>WHERE</code> de cada UPDATE/DELETE las usará.
        Si dos filas comparten el valor, la sentencia afectaría más de una fila y todo el cambio se revierte solo (cada una debe tocar exactamente una).
        Se recuerda para esta tabla.
      </small>
      <div class="list">
        <label v-for="c in columns" :key="c"><input type="checkbox" :checked="picked.has(c)" @change="toggle(c)" /> {{ c }}</label>
        <div v-if="!columns.length" class="empty">Ninguna columna del resultado sirve como llave.</div>
      </div>
      <footer>
        <button v-if="hasSaved" class="ghost" title="Olvida la elección: se usará la IDENTITY de la tabla, si tiene" @click="emit('reset')">Olvidar elección</button>
        <span class="sp" />
        <button @click="emit('close')">Cancelar</button>
        <button class="primary" :disabled="!picked.size" @click="emit('apply', columns.filter(c => picked.has(c)))">Usar como llave</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; gap: 10px; width: min(480px, 92vw); max-height: 80vh; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0; font-size: 16px; }
small { color: var(--muted); line-height: 1.5; }
.list { display: flex; flex-direction: column; gap: 4px; min-height: 0; overflow: auto; padding: 6px 2px; }
label { display: flex; align-items: center; gap: 8px; }
.empty { color: var(--muted); }
footer { display: flex; align-items: center; gap: 8px; }
.sp { flex: 1; }
</style>
