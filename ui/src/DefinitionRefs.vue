<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { execute } from './api'
import { depsSql, parseDeps, type Related } from './deps'

// «Dónde se usa» (Shift+F12): objetos que usan al objeto (sys.sql_expression_dependencies y, aparte, módulos que mencionan su nombre)
// y objetos que él usa. Un clic abre la definición del objeto elegido.
const props = defineProps<{ db: string; schema: string; name: string; profile?: string }>()
const emit = defineEmits<{ close: []; open: [item: { db: string; schema: string; name: string; type: string }] }>()

type Row = Related
const usedBy = ref<Row[]>([])
const uses = ref<Row[]>([])
const tab = ref<'by' | 'uses'>('by')
const busy = ref(true)
const err = ref('')

onMounted(async () => {
  window.addEventListener('keydown', esc, true) // captura: ver DefinitionPeek.vue
  try {
    const [a, b] = await execute(props.profile ? `_script::${props.profile}` : '_script', depsSql(props.db, props.schema, props.name), undefined, undefined, props.profile)
    const r = parseDeps(props.db, a, b)
    usedBy.value = r.usedBy
    uses.value = r.uses
  } catch (e) { err.value = String(e) } finally { busy.value = false }
})
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onUnmounted(() => window.removeEventListener('keydown', esc, true))

const rows = computed(() => (tab.value === 'by' ? usedBy.value : uses.value))
const label = (t: string) => t.replace(/^SQL_/, '').replace(/_/g, ' ').toLowerCase()
// solo se abren los de una base conocida y tipo con definición (tabla, vista, procedimiento, función o trigger)
const openable = (r: Row) => !!r.type && /USER_TABLE|VIEW|PROCEDURE|FUNCTION|TRIGGER/.test(r.type)
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Dónde se usa">
      <header>
        <h2>Dónde se usa · {{ schema }}.{{ name }} <small>{{ db }}</small></h2>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div class="tabs">
        <button :class="['ghost', { on: tab === 'by' }]" @click="tab = 'by'">Lo usan ({{ usedBy.length }})</button>
        <button :class="['ghost', { on: tab === 'uses' }]" @click="tab = 'uses'">Usa ({{ uses.length }})</button>
      </div>
      <div class="body">
        <div v-if="busy" class="note">Buscando…</div>
        <div v-else-if="err" class="note bad">{{ err }}</div>
        <div v-else-if="!rows.length" class="note">{{ tab === 'by' ? 'Ningún objeto de esta base lo usa (según las dependencias de SQL Server).' : 'No usa otros objetos.' }}</div>
        <table v-else>
          <thead><tr><th>Tipo</th><th>Objeto</th><th v-if="tab === 'by'">Origen</th></tr></thead>
          <tbody>
            <tr v-for="(r, i) in rows" :key="i" :class="{ link: openable(r) }" :title="openable(r) ? 'Clic para abrir su definición' : ''" @click="openable(r) && emit('open', r)">
              <td>{{ label(r.type) || '—' }}</td>
              <td><span v-if="r.db !== db" class="dbn">{{ r.db }}.</span>{{ r.schema ? r.schema + '.' : '' }}{{ r.name }}</td>
              <td v-if="tab === 'by'" :class="{ weak: r.how !== 'dependencia' }">{{ r.how }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <footer><small>«dependencia» sale del catálogo de SQL Server. «menciona el nombre» es una búsqueda de texto en las definiciones (incluye SQL dinámico y coincidencias casuales).</small></footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(720px, 94vw); height: min(560px, 88vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 15px; }
h2 small { margin-left: 8px; color: var(--muted); font-weight: 400; }
.tabs { display: flex; gap: 4px; padding: 6px 12px 0; border-bottom: 1px solid var(--border); }
.tabs button { border-radius: 5px 5px 0 0; }
.tabs button.on { background: var(--accent-bg); }
.body { flex: 1; min-height: 0; overflow: auto; }
.note { padding: 24px; color: var(--muted); text-align: center; }
.note.bad { color: var(--bad-fg); white-space: pre-wrap; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 5px 14px; text-align: left; border-bottom: 1px solid var(--border); }
th { position: sticky; top: 0; background: var(--panel2); color: var(--muted); font-weight: 600; font-size: 12px; }
tr.link { cursor: pointer; }
tr.link:hover td { background: var(--hover); }
.weak { color: var(--muted); }
.dbn { color: var(--muted); }
footer { padding: 8px 16px; border-top: 1px solid var(--border); }
small { color: var(--muted); line-height: 1.5; }
</style>
