<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { filterEntries, preview, when, type Entry } from './history'

const props = defineProps<{ entries: Entry[] }>()
const emit = defineEmits<{ close: []; open: [e: Entry]; insert: [e: Entry]; remove: [e: Entry]; clear: [] }>()

const q = ref('')
const shown = computed(() => filterEntries(props.entries, q.value).slice(0, 300)) // la lista es corta a propósito: filtrar es lo normal
const sel = ref<Entry | null>(null)
const cur = computed(() => (sel.value && shown.value.includes(sel.value) ? sel.value : shown.value[0] ?? null))
const input = ref<HTMLInputElement>()

const key = (e: KeyboardEvent) => {
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const i = cur.value ? shown.value.indexOf(cur.value) : -1
    sel.value = shown.value[Math.min(shown.value.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))] ?? null
    e.preventDefault()
    void nextTick(() => document.querySelector('.hist .row.on')?.scrollIntoView({ block: 'nearest' }))
  } else if (e.key === 'Enter' && cur.value) emit('open', cur.value)
}
onMounted(() => { window.addEventListener('keydown', key); input.value?.focus() })
onUnmounted(() => window.removeEventListener('keydown', key))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="hist" role="dialog" aria-label="Historial de consultas">
      <header>
        <h2>Historial de consultas</h2>
        <input ref="input" v-model="q" placeholder="Buscar en consulta, base o servidor…" />
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div v-if="!shown.length" class="empty">{{ entries.length ? 'Sin coincidencias' : 'Aún no has ejecutado consultas' }}</div>
      <div v-else class="body">
        <div class="list">
          <div v-for="(e, i) in shown" :key="e.at + ':' + i" :class="['row', { on: e === cur }]" @click="sel = e" @dblclick="emit('open', e)">
            <div class="sql">{{ preview(e.sql) }}</div>
            <small>
              {{ when(e.at) }} · {{ e.server }}{{ e.db ? ' · ' + e.db : '' }} ·
              <span :class="{ bad: e.rows === null }">{{ e.rows === null ? 'error' : e.rows.toLocaleString() + ' filas' }}</span> · {{ e.ms }} ms
            </small>
          </div>
        </div>
        <div v-if="cur" class="detail">
          <pre>{{ cur.sql }}</pre>
          <small v-if="cur.error" class="bad">{{ cur.error }}</small>
        </div>
      </div>
      <footer>
        <button class="ghost" :disabled="!entries.length" @click="emit('clear')">Borrar historial</button>
        <span class="sp" />
        <button :disabled="!cur" @click="cur && emit('remove', cur)">Eliminar</button>
        <button :disabled="!cur" title="Inserta la consulta en el editor, donde está el cursor" @click="cur && emit('insert', cur)">Insertar en el editor</button>
        <button class="primary" :disabled="!cur" title="Enter" @click="cur && emit('open', cur)">Abrir en pestaña nueva</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.hist { display: flex; flex-direction: column; width: min(900px, 94vw); height: min(600px, 88vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; white-space: nowrap; }
header input { flex: 1; min-width: 0; }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.list { flex: 1 1 55%; min-height: 0; overflow: auto; }
.row { padding: 6px 16px; cursor: pointer; border-bottom: 1px solid var(--border); }
.row.on { background: var(--accent-bg); }
.sql { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: 13px Consolas, monospace; }
small { color: var(--muted); }
.bad { color: var(--bad-fg); }
.detail { flex: 1 1 45%; min-height: 0; overflow: auto; padding: 8px 16px; border-top: 1px solid var(--border); background: var(--bg); }
pre { margin: 0 0 6px; font: 13px Consolas, monospace; white-space: pre-wrap; word-break: break-word; user-select: text; }
.empty { flex: 1; display: grid; place-items: center; color: var(--muted); }
footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
.sp { flex: 1; }
</style>
