<script setup lang="ts">
// Buscar en los objetos de una base: nombre, columna o texto dentro de vistas, procedimientos y funciones,
// con vista previa de la definición (Monaco de solo lectura) y las coincidencias resaltadas.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { execute } from './api'
import { loadDefinition, loadTableDdl } from './ddl'
import { monaco } from './monaco'
import { monacoTheme } from './themes'
import { KINDS, LIMIT, searchSql, toHit, type Hit, type Kind } from './objsearch'
import { scriptCreateTable } from './scriptgen'

const props = defineProps<{ dbs: string[]; db: string; profile?: string }>()
const emit = defineEmits<{ close: []; open: [sql: string, db: string] }>()

const TAB = '_explorer' + (props.profile ? '::' + props.profile : '') // la conexión se identifica por la clave: una por servidor
const KIND_LABEL: Record<Kind, string> = { Table: 'Tabla', View: 'Vista', Procedure: 'Procedimiento', Function: 'Función' }
const MATCH_LABEL = { Name: 'Nombre', Column: 'Columna', Body: 'Cuerpo' }

const sdb = ref(props.db || props.dbs[0] || '')
const text = ref('')
const kinds = ref<Kind[]>([])
const hits = ref<Hit[]>([])
const searched = ref('') // lo que se buscó (el resaltado usa esto, no lo que se está escribiendo)
const busy = ref(false)
const err = ref('')
const sel = ref<Hit | null>(null)
const input = ref<HTMLInputElement>()
const box = ref<HTMLElement>()

// cambiar los tipos o la base vuelve a buscar sola si ya hay texto
const toggle = (k: Kind) => { kinds.value = kinds.value.includes(k) ? kinds.value.filter(x => x !== k) : [...kinds.value, k]; if (text.value.trim()) void search() }
const truncated = computed(() => hits.value.length >= LIMIT)

let searchSeq = 0 // si se cambia un filtro mientras busca, solo vale la última búsqueda
async function search() {
  const my = ++searchSeq
  const sql = searchSql(sdb.value, text.value, kinds.value)
  if (!sql) return
  busy.value = true; err.value = ''; sel.value = null
  try {
    const [rs] = await execute(TAB, sql, undefined, undefined, props.profile || undefined)
    if (my !== searchSeq) return
    hits.value = (rs?.rows ?? []).map(toHit)
    searched.value = text.value.trim()
    sel.value = hits.value[0] ?? null
  } catch (e) { if (my === searchSeq) { err.value = String(e); hits.value = [] } } finally { if (my === searchSeq) busy.value = false }
}

watch(sdb, () => { if (text.value.trim()) void search() })

const shownName = (h: Hit) => (h.match === 'Column' ? h.detail ?? h.name : h.name)
const owner = (h: Hit) => (h.match === 'Column' ? `${h.schema}.${h.name}` : h.schema)

// ---------- vista previa ----------
let ed: monaco.editor.IStandaloneCodeEditor | undefined
let decorations: monaco.editor.IEditorDecorationsCollection | undefined
const preview = ref('')
const perr = ref('')
let seq = 0

async function definitionOf(h: Hit) {
  return h.kind === 'Table' ? scriptCreateTable(await loadTableDdl(sdb.value, h.schema, h.name, props.profile || undefined)) : loadDefinition(sdb.value, h.schema, h.name, TAB, props.profile || undefined)
}

watch(sel, async h => {
  const my = ++seq
  perr.value = ''
  if (!h) { preview.value = ''; return }
  try {
    const def = await definitionOf(h)
    if (my !== seq) return
    preview.value = def
    ed?.setValue(def)
    const m = ed?.getModel()
    if (m && searched.value) {
      const found = m.findMatches(searched.value, false, false, false, null, false)
      decorations?.clear()
      decorations = ed!.createDecorationsCollection(found.map(f => ({ range: f.range, options: { inlineClassName: 'search-hit' } })))
      if (found.length) ed!.revealRangeInCenter(found[0].range)
    }
  } catch (e) { if (my === seq) { perr.value = String(e); preview.value = ''; ed?.setValue('') } }
})

const openSel = () => { if (sel.value) definitionOf(sel.value).then(sql => emit('open', sql, sdb.value)).catch(e => (perr.value = String(e))) }

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => {
  window.addEventListener('keydown', esc)
  input.value?.focus()
  ed = monaco.editor.create(box.value!, {
    value: '', language: 'sql', theme: monacoTheme(), readOnly: true, automaticLayout: true, minimap: { enabled: false },
    fontSize: 13, fontFamily: "'Cascadia Code', Consolas, monospace", scrollBeyondLastLine: false, domReadOnly: true,
  })
})
onUnmounted(() => { window.removeEventListener('keydown', esc); ed?.dispose() })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="srch" role="dialog" aria-label="Buscar en objetos">
      <header>
        <h2>Buscar en objetos</h2>
        <select v-model="sdb" title="Base de datos"><option v-for="d in dbs" :key="d" :value="d">{{ d }}</option></select>
        <input ref="input" v-model="text" placeholder="Nombre, columna o texto dentro de una definición…" @keydown.enter="search" />
        <button class="primary" :disabled="busy || !text.trim()" @click="search">{{ busy ? 'Buscando…' : 'Buscar' }}</button>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div class="chips">
        <button v-for="k in KINDS" :key="k" :class="['chip', { on: kinds.includes(k) }]" :aria-pressed="kinds.includes(k)" @click="toggle(k)">{{ KIND_LABEL[k] }}</button>
        <small>{{ kinds.length ? '' : 'Sin selección: busca en todos los tipos' }}</small>
      </div>
      <div v-if="err" class="err">{{ err }}</div>
      <div class="body">
        <div class="results">
          <div v-if="!hits.length" class="empty">{{ searched ? `Nada coincide con «${searched}» en ${sdb}` : 'Escribe y pulsa Enter' }}</div>
          <table v-else>
            <thead><tr><th>Nombre</th><th>Propietario</th><th>Tipo</th><th>Coincide en</th></tr></thead>
            <tbody>
              <tr v-for="(h, i) in hits" :key="i" :class="{ on: h === sel }" @click="sel = h" @dblclick="openSel">
                <td>{{ shownName(h) }}</td><td class="m">{{ owner(h) }}</td><td class="m">{{ KIND_LABEL[h.kind] }}</td><td><span class="badge">{{ MATCH_LABEL[h.match] }}</span></td>
              </tr>
            </tbody>
          </table>
          <small v-if="truncated" class="warn">Se muestran las primeras {{ LIMIT }} coincidencias; afina la búsqueda.</small>
        </div>
        <div class="prev">
          <div v-show="sel" ref="box" class="monaco" />
          <div v-if="!sel" class="empty">Elige un resultado para ver su definición</div>
          <div v-if="perr" class="err">{{ perr }}</div>
        </div>
      </div>
      <footer>
        <small>{{ hits.length ? hits.length + ' resultados · doble clic abre la definición en una pestaña' : '' }}</small>
        <span class="sp" />
        <button class="primary" :disabled="!sel" @click="openSel">Abrir en pestaña nueva</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.srch { display: flex; flex-direction: column; width: min(1000px, 95vw); height: min(680px, 90vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 8px; padding: 12px 16px; }
h2 { margin: 0 8px 0 0; font-size: 16px; white-space: nowrap; }
header input { flex: 1; min-width: 0; }
.chips { display: flex; align-items: center; gap: 6px; padding: 0 16px 10px; border-bottom: 1px solid var(--border); }
.chip { padding: 2px 10px; border-radius: 12px; color: var(--muted); }
.chip.on { border-color: var(--accent); background: var(--accent-bg); color: var(--accent); }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.results { flex: 1 1 42%; min-height: 0; overflow: auto; }
.prev { flex: 1 1 58%; min-height: 0; position: relative; display: flex; flex-direction: column; border-top: 1px solid var(--border); }
.monaco { flex: 1; min-height: 0; }
table { width: 100%; border-collapse: collapse; }
th { position: sticky; top: 0; padding: 4px 16px; text-align: left; font-weight: 600; color: var(--muted); background: var(--panel2); }
td { padding: 3px 16px; white-space: nowrap; }
tbody tr { cursor: pointer; }
tbody tr:hover { background: var(--hover); }
tbody tr.on { background: var(--accent-bg); }
.m { color: var(--muted); }
.badge { padding: 1px 8px; border-radius: 10px; background: var(--accent-bg); color: var(--accent); font-size: 11px; }
.empty { display: grid; place-items: center; height: 100%; min-height: 60px; color: var(--muted); }
.err { padding: 6px 16px; color: var(--danger); }
.warn { display: block; padding: 6px 16px; color: var(--warn-fg); }
small { color: var(--muted); }
footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
.sp { flex: 1; }
</style>
