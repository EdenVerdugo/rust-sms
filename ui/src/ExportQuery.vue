<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { save } from '@tauri-apps/plugin-dialog'
import { cancelExport, exportToFile } from './api'

// Exportar una consulta a un archivo: la consulta se vuelve a ejecutar en una conexión propia y se escribe en streaming,
// sin el tope de filas de Opciones y sin cargar el resultado en memoria.
const props = defineProps<{ sql: string; db: string; name: string; profile?: string }>()
const emit = defineEmits<{ close: []; done: [message: string] }>()

const format = ref<'csv' | 'json'>('csv')
const phase = ref<'choose' | 'running' | 'done' | 'error' | 'cancelled'>('choose')
const rows = ref(0)
const message = ref('')
const path = ref('')
const secs = ref(0)
let timer: ReturnType<typeof setInterval> | undefined

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

async function start() {
  const p = await save({
    defaultPath: `${props.name.replace(/[\\/:*?"<>|]/g, '_') || 'consulta'}.${format.value}`,
    filters: [{ name: format.value.toUpperCase(), extensions: [format.value] }],
  })
  if (!p) return // canceló el diálogo de guardado: se queda en la elección
  path.value = p
  rows.value = 0
  secs.value = 0
  phase.value = 'running'
  timer = setInterval(() => secs.value++, 1000)
  const r = await exportToFile(props.sql, p, format.value, props.db, e => { if (e.kind === 'progress') rows.value = e.rows }, props.profile)
  clearInterval(timer)
  if (r.kind === 'done') {
    rows.value = r.rows
    phase.value = 'done'
    emit('done', `Exportadas ${r.rows.toLocaleString()} filas a ${p}`)
  } else if (r.kind === 'error') {
    message.value = r.message
    phase.value = 'error'
  } else phase.value = 'cancelled'
}

const esc = (e: KeyboardEvent) => e.key === 'Escape' && phase.value !== 'running' && emit('close')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => { window.removeEventListener('keydown', esc); clearInterval(timer) })
</script>

<template>
  <div class="overlay" @mousedown.self="phase !== 'running' && emit('close')">
    <div class="dialog" role="dialog" aria-label="Exportar consulta">
      <h2>Exportar consulta a archivo</h2>

      <template v-if="phase === 'choose'">
        <pre class="sql">{{ sql.length > 400 ? sql.slice(0, 400) + '…' : sql }}</pre>
        <div class="fmt">
          <label><input v-model="format" type="radio" value="csv" /> CSV <small>(UTF-8 con BOM, abre bien en Excel)</small></label>
          <label><input v-model="format" type="radio" value="json" /> JSON <small>(arreglo de objetos)</small></label>
        </div>
        <small>
          Se ejecuta de nuevo en una conexión aparte y se escribe directo al archivo: sin el tope de filas de Opciones y sin llenar la memoria.
          Solo se exporta el primer result set. Úsalo con consultas que solo leen.
        </small>
        <footer>
          <button @click="emit('close')">Cancelar</button>
          <button class="primary" @click="start">Exportar…</button>
        </footer>
      </template>

      <template v-else-if="phase === 'running'">
        <p class="big">{{ rows.toLocaleString() }} <small>filas · {{ clock(secs) }}</small></p>
        <small class="path">{{ path }}</small>
        <footer><button class="danger" @click="cancelExport()">Cancelar</button></footer>
      </template>

      <template v-else>
        <p v-if="phase === 'done'" class="ok">Listo: {{ rows.toLocaleString() }} filas en {{ clock(secs) }}</p>
        <p v-else-if="phase === 'cancelled'">Exportación cancelada; el archivo incompleto se borró.</p>
        <p v-else class="bad">{{ message }}</p>
        <small v-if="phase === 'done'" class="path">{{ path }}</small>
        <footer><button class="primary" @click="emit('close')">Cerrar</button></footer>
      </template>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; gap: 12px; width: min(520px, 92vw); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0; font-size: 16px; }
.sql { margin: 0; max-height: 120px; overflow: auto; padding: 8px 10px; border-radius: 5px; background: var(--bg); font: 12px/1.5 Consolas, monospace; white-space: pre-wrap; word-break: break-word; user-select: text; }
.fmt { display: flex; flex-direction: column; gap: 6px; }
.fmt label { display: flex; align-items: center; gap: 8px; }
small { color: var(--muted); line-height: 1.5; }
.path { word-break: break-all; }
.big { margin: 4px 0; font-size: 26px; font-weight: 600; }
.big small { font-size: 13px; font-weight: 400; }
.ok { margin: 0; color: var(--ok); font-weight: 600; }
.bad { margin: 0; color: var(--danger); white-space: pre-wrap; word-break: break-word; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
</style>
