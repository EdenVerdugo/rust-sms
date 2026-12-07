<script setup lang="ts">
// Comparar el resultado de la misma consulta entre dos destinos (servidores/bases): por llave o fila completa, con las diferencias celda a celda.
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { DataSet, Value } from './api'
import { diffRows, type RowDiff, type Source } from './rowdiff'

interface Entry { key: string; label: string; sets: DataSet[] }
const props = defineProps<{ entries: Entry[] }>()
const emit = defineEmits<{ close: [] }>()

const a = ref(props.entries[0]?.key ?? '')
const b = ref(props.entries[1]?.key ?? props.entries[0]?.key ?? '')
const setA = ref(0)
const setB = ref(0)
const keys = ref<string[]>([])
const diff = ref<RowDiff | null>(null)
const filter = ref<'diff' | 'all' | 'changed' | 'onlyA' | 'onlyB'>('diff')
const err = ref('')
const matrix = ref<{ key: string; label: string; d: RowDiff }[]>([])
const busy = ref(false)

const entry = (k: string) => props.entries.find(e => e.key === k)
const dsA = computed(() => entry(a.value)?.sets[setA.value])
const dsB = computed(() => entry(b.value)?.sets[setB.value])
const label = (k: string) => entry(k)?.label ?? k
const src = (d: DataSet): Source => ({ columns: d.columns, length: d.n, get: (r, c) => d.rows.get(r, c) })

const common = computed(() => {
  const B = new Set((dsB.value?.columns ?? []).map(c => c.toLowerCase()))
  return (dsA.value?.columns ?? []).filter(c => B.has(c.toLowerCase()))
})
function resetKeys() { keys.value = common.value.length ? [common.value[0]] : []; diff.value = null; matrix.value = [] }
const toggleKey = (c: string) => { keys.value = keys.value.includes(c) ? keys.value.filter(x => x !== c) : [...keys.value, c]; diff.value = null; matrix.value = [] }

function run() {
  err.value = ''; matrix.value = []
  if (!dsA.value || !dsB.value) { err.value = 'Elige un resultado de cada lado.'; return }
  if (a.value === b.value && setA.value === setB.value) { err.value = 'Elige dos resultados distintos.'; return }
  busy.value = true
  try {
    diff.value = diffRows(src(dsA.value), src(dsB.value), keys.value)
    filter.value = 'diff'
  } catch (e) {
    err.value = String(e)
  } finally {
    busy.value = false
  }
}

// el mismo resultado de A contra cada uno de los demás destinos: de un vistazo cuáles son distintos
function runAll() {
  if (!dsA.value) return
  busy.value = true; err.value = ''
  try {
    matrix.value = props.entries.filter(e => e.key !== a.value && e.sets[0]).map(e => ({ key: e.key, label: e.label, d: diffRows(src(dsA.value!), src(e.sets[0]), keys.value) }))
  } catch (e) {
    err.value = String(e)
  } finally {
    busy.value = false
  }
}
function openPair(k: string) { b.value = k; setB.value = 0; run() }

const nDiff = (d: RowDiff) => d.changed.length + d.onlyA.length + d.onlyB.length
const CAP = 3000
type Cell = { a: Value; b?: Value; diff: boolean }
interface Out { status: 'changed' | 'onlyA' | 'onlyB'; cells: Cell[] }

const rows = computed<{ list: Out[]; total: number }>(() => {
  const d = diff.value, A = dsA.value, B = dsB.value
  if (!d || !A || !B) return { list: [], total: 0 }
  const out: Out[] = []
  const f = filter.value
  const want = (s: string) => f === 'diff' || f === 'all' || f === s
  if (want('changed')) for (const c of d.changed) out.push({ status: 'changed', cells: d.cols.map((col, i) => ({ a: A.rows.get(c.a, col.a), b: B.rows.get(c.b, col.b), diff: c.cols.includes(i) })) })
  if (want('onlyA')) for (const r of d.onlyA) out.push({ status: 'onlyA', cells: d.cols.map(col => ({ a: A.rows.get(r, col.a), diff: false })) })
  if (want('onlyB')) for (const r of d.onlyB) out.push({ status: 'onlyB', cells: d.cols.map(col => ({ a: B.rows.get(r, col.b), diff: false })) })
  return { list: out.slice(0, CAP), total: out.length }
})
const STATUS = { changed: 'Distinta', onlyA: 'Solo en A', onlyB: 'Solo en B' }
const show = (v: Value | undefined) => (v === null || v === undefined ? 'NULL' : String(v))

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => { window.addEventListener('keydown', esc); resetKeys() })
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="cr" role="dialog" aria-label="Comparar resultados">
      <header>
        <h2>Comparar resultados entre destinos</h2>
        <span class="sp" />
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>

      <div class="sel">
        <div class="side">
          <label>A</label>
          <select v-model="a" @change="resetKeys"><option v-for="e in entries" :key="e.key" :value="e.key">{{ e.label }}</option></select>
          <select v-if="(entry(a)?.sets.length ?? 0) > 1" v-model.number="setA" @change="resetKeys"><option v-for="(_, i) in entry(a)!.sets" :key="i" :value="i">Resultado {{ i + 1 }}</option></select>
        </div>
        <div class="side">
          <label>B</label>
          <select v-model="b" @change="resetKeys"><option v-for="e in entries" :key="e.key" :value="e.key">{{ e.label }}</option></select>
          <select v-if="(entry(b)?.sets.length ?? 0) > 1" v-model.number="setB" @change="resetKeys"><option v-for="(_, i) in entry(b)!.sets" :key="i" :value="i">Resultado {{ i + 1 }}</option></select>
        </div>
      </div>

      <div class="keys">
        <span class="muted">Llave (identifica la misma fila en los dos lados; sin llave se comparan filas completas):</span>
        <label v-for="c in common" :key="c" class="k"><input type="checkbox" :checked="keys.includes(c)" @change="toggleKey(c)" /> {{ c }}</label>
        <span v-if="!common.length" class="bad">Los dos resultados no comparten ninguna columna.</span>
      </div>
      <div class="acts">
        <button class="primary" :disabled="busy || !common.length" @click="run">Comparar A con B</button>
        <button v-if="entries.length > 2" :disabled="busy || !common.length" title="Compara A con cada uno de los demás destinos" @click="runAll">Comparar A con todos</button>
      </div>
      <div v-if="err" class="err">{{ err }}</div>

      <div v-if="matrix.length" class="matrix">
        <table>
          <thead><tr><th>Destino</th><th class="r">Iguales</th><th class="r">Distintas</th><th class="r">Solo en A</th><th class="r">Solo en B</th><th /></tr></thead>
          <tbody>
            <tr v-for="m in matrix" :key="m.key">
              <td>{{ m.label }}</td><td class="r">{{ m.d.same }}</td><td :class="['r', { bad: m.d.changed.length }]">{{ m.d.changed.length }}</td>
              <td :class="['r', { bad: m.d.onlyA.length }]">{{ m.d.onlyA.length }}</td><td :class="['r', { bad: m.d.onlyB.length }]">{{ m.d.onlyB.length }}</td>
              <td><span v-if="!nDiff(m.d)" class="ok">✓ igual</span><button v-else class="ghost" @click="openPair(m.key)">Ver diferencias</button></td>
            </tr>
          </tbody>
        </table>
      </div>

      <template v-if="diff">
        <div class="sum">
          <b>{{ label(a) }}</b> ({{ dsA?.n }} filas) frente a <b>{{ label(b) }}</b> ({{ dsB?.n }} filas):
          <span class="ok">{{ diff.same }} iguales</span> ·
          <span :class="{ bad: diff.changed.length }">{{ diff.changed.length }} distintas</span> ·
          <span :class="{ bad: diff.onlyA.length }">{{ diff.onlyA.length }} solo en A</span> ·
          <span :class="{ bad: diff.onlyB.length }">{{ diff.onlyB.length }} solo en B</span>
          <template v-if="!nDiff(diff)"> — <b class="ok">son idénticos</b></template>
        </div>
        <div v-if="diff.onlyColsA.length || diff.onlyColsB.length || diff.duplicateKeysA || diff.duplicateKeysB" class="warn">
          <span v-if="diff.onlyColsA.length">Solo en A: columnas {{ diff.onlyColsA.join(', ') }}. </span>
          <span v-if="diff.onlyColsB.length">Solo en B: columnas {{ diff.onlyColsB.join(', ') }}. </span>
          <span v-if="diff.duplicateKeysA || diff.duplicateKeysB">Hay llaves repetidas ({{ diff.duplicateKeysA }} en A, {{ diff.duplicateKeysB }} en B): solo se compara la primera de cada una. Prueba con más columnas de llave.</span>
        </div>
        <div v-if="nDiff(diff)" class="tabs">
          <button :class="['ghost', { on: filter === 'diff' }]" @click="filter = 'diff'">Todas las diferencias</button>
          <button :class="['ghost', { on: filter === 'changed' }]" @click="filter = 'changed'">Distintas ({{ diff.changed.length }})</button>
          <button :class="['ghost', { on: filter === 'onlyA' }]" @click="filter = 'onlyA'">Solo en A ({{ diff.onlyA.length }})</button>
          <button :class="['ghost', { on: filter === 'onlyB' }]" @click="filter = 'onlyB'">Solo en B ({{ diff.onlyB.length }})</button>
        </div>
        <div v-if="nDiff(diff)" class="tbl">
          <table>
            <thead><tr><th>Estado</th><th v-for="c in diff.cols" :key="c.name" :class="{ key: keys.includes(c.name) }">{{ c.name }}</th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in rows.list" :key="i" :class="r.status">
                <td class="st">{{ STATUS[r.status] }}</td>
                <td v-for="(c, j) in r.cells" :key="j" :class="{ df: c.diff, nul: c.a === null }">
                  <template v-if="r.status === 'changed' && c.diff"><span class="va">{{ show(c.a) }}</span> → <span class="vb">{{ show(c.b) }}</span></template>
                  <template v-else>{{ show(c.a) }}</template>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="rows.total > CAP" class="muted cap">Se muestran las primeras {{ CAP.toLocaleString() }} de {{ rows.total.toLocaleString() }} diferencias.</div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.cr { display: flex; flex-direction: column; width: min(1300px, 97vw); height: min(820px, 94vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
.sp { flex: 1; }
.muted { color: var(--muted); }
.sel { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 12px 16px 6px; }
.side { display: flex; align-items: center; gap: 8px; }
.side label { width: 18px; font-weight: 700; color: var(--accent); }
.side select { flex: 1; min-width: 0; }
.keys { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 6px 16px; }
.k { display: inline-flex; align-items: center; gap: 5px; font-family: Consolas, monospace; cursor: pointer; }
.acts { display: flex; gap: 8px; padding: 6px 16px 10px; }
.err { margin: 0 16px 8px; padding: 8px 10px; border-radius: 5px; background: var(--err-bg); color: var(--danger); }
.matrix { max-height: 200px; overflow: auto; margin: 0 16px 8px; border: 1px solid var(--border); border-radius: 6px; }
.sum { padding: 8px 16px; border-top: 1px solid var(--border); }
.sum span { margin: 0 2px; }
.ok { color: var(--ok-fg); } .bad { color: var(--danger); font-weight: 600; }
.warn { margin: 0 16px 6px; padding: 6px 10px; border-radius: 5px; background: var(--warn-bg); color: var(--warn-fg); }
.tabs { display: flex; gap: 4px; padding: 4px 16px; }
.tabs .on { background: var(--accent-bg); }
.tbl { flex: 1; min-height: 0; overflow: auto; margin: 0 16px 12px; border: 1px solid var(--border); border-radius: 6px; }
.cap { padding: 6px 10px; }
table { width: 100%; border-collapse: collapse; font: 12px/1.6 Consolas, monospace; }
th { position: sticky; top: 0; padding: 3px 10px; text-align: left; background: var(--panel2); color: var(--muted); white-space: nowrap; }
th.key { color: var(--accent); }
td { padding: 2px 10px; white-space: nowrap; border-top: 1px solid var(--border); }
.r { text-align: right; }
.st { font-family: 'Segoe UI', sans-serif; font-size: 11px; }
tr.onlyA td { background: color-mix(in srgb, var(--del-fg) 16%, transparent); } tr.onlyB td { background: color-mix(in srgb, var(--ok-fg) 16%, transparent); }
tr.changed .st { color: var(--warn-fg); } tr.onlyA .st { color: var(--del-fg); } tr.onlyB .st { color: var(--ok-fg); }
td.df { background: color-mix(in srgb, var(--warn-fg) 30%, transparent); }
.va { color: var(--del-fg); } .vb { color: var(--ok-fg); }
.nul { color: var(--muted); font-style: italic; }
</style>
