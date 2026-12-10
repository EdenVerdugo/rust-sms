<script lang="ts">
// Cambios sin aplicar por resultado: cambiar de pestaña o de result set vuelve a crear la grilla, y no deben perderse.
export const editStore = new WeakMap<object, { pending: Map<string, unknown>; removed: Set<number>; done: Map<string, unknown>; gone: Set<number>; editing: boolean; added: unknown[][]; inserted: unknown[][] }>()
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import type { DataSet, Value } from './api'
import { arrayRows } from './rowstore'
import { getCatalog } from './catalog'
import { display, suggestKind, type ColumnFormat } from './colformat'
import ColumnFormatDialog from './ColumnFormat.vue'
import { extractTableName, parseExecCall, parseTableRef, toCSharp, toDelete, toEndpoint, toInsert, toTypeScript, toUpdate, toZod, type Data } from './codegen'
import ContextMenu from './ContextMenu.vue'
import EditReview from './EditReview.vue'
import { loadKeys, pickKeys, saveKeys, type KeyKind } from './gridkeys'
import KeyPicker from './KeyPicker.vue'
import { buildScript, isEditableType, parseInput, sameValue, type Col as ECol } from './gridedit'
import { headBytes, isHex, numericStats, sniff } from './binary'
import { exportSet, saveBinary } from './export'
import type { MenuItem } from './menu'
import { detectKind, isImageUrl, prettyJson, prettyXml } from './pretty'
import ValueViewer from './ValueViewer.vue'

// sql = consulta que produjo el resultado (de ahí sale la tabla de origen); db = base activa de la pestaña
// sort = orden activo (solo para pintar el indicador); lockedNote = por qué no se edita cuando `rs` es una vista ordenada o filtrada (ver GridHost)
const props = defineProps<{ rs: DataSet; sql?: string; db?: string; server?: string; apply?: (script: string) => Promise<void>; sort?: { c: number; desc: boolean } | null; lockedNote?: string }>()
const emit = defineEmits<{ open: [title: string, text: string, language: string]; notify: [message: string]; sort: [c: number] }>()

const RH = 24, W = 160, RN = 48 // alto de fila fijo (permite virtualizar), ancho por defecto, ancho del número de fila
const top = ref(0), h = ref(400)
const box = ref<HTMLElement>()
const ws = ref<number[]>([]) // ancho por columna
const formats = ref<Record<number, ColumnFormat>>({}) // formato opcional por columna
const fmtDlg = ref<number | null>(null)
const viewer = ref<{ title: string; value: string; kind: 'text' | 'json' | 'xml' | 'binary' | 'image-url' } | null>(null)

const nR = computed(() => props.rs.n)
const nC = computed(() => props.rs.columns.length)

// Selección = lista de rectángulos (inclusivos). Fila = rectángulo de todas las columnas; columna = de todas las filas.
// Clic reemplaza; Ctrl+clic añade; Shift+clic extiende desde el ancla; arrastrar dibuja el rectángulo.
// ponytail: sin autoscroll al arrastrar fuera de la vista ni quitar una celda ya seleccionada con Ctrl.
interface Range { r0: number; r1: number; c0: number; c1: number }
type Mode = 'cell' | 'row' | 'col'
const ranges = ref<Range[]>([])
let anchor = { r: 0, c: 0 }
let gesture: { mode: Mode; base: Range[] } | null = null

// anchos y formatos son de las columnas: una vista ordenada o filtrada del mismo resultado (mismo arreglo de columnas) los conserva
watch(() => props.rs.columns, cols => { ws.value = cols.map(() => W); formats.value = {} }, { immediate: true })
watch(() => props.rs, () => { ranges.value = []; gesture = null; if (box.value) box.value.scrollTop = 0 })

const first = computed(() => Math.floor(top.value / RH))
const from = computed(() => Math.max(0, first.value - 8)) // filas extra arriba y abajo: el scroll rápido no deja huecos
const slice = computed(() => (props.rs.n, props.rs.rows.slice(from.value, first.value + Math.ceil(h.value / RH) + 8))) // lee n: rows no es reactivo
const width = computed(() => RN + ws.value.reduce((a, b) => a + b, 0) + 'px')

const show = (v: Value, c: number) => display(v, formats.value[c])

const inSel = (r: number, c: number) => ranges.value.some(g => r >= g.r0 && r <= g.r1 && c >= g.c0 && c <= g.c1)
const rowOn = (r: number) => ranges.value.some(g => g.c0 === 0 && g.c1 === nC.value - 1 && r >= g.r0 && r <= g.r1)
const colOn = (c: number) => ranges.value.some(g => g.r0 === 0 && g.r1 === nR.value - 1 && c >= g.c0 && c <= g.c1)
const allOn = computed(() => nR.value > 0 && ranges.value.some(g => g.r0 === 0 && g.r1 === nR.value - 1 && g.c0 === 0 && g.c1 === nC.value - 1))

function rect(mode: Mode, r: number, c: number): Range {
  const [r0, r1] = [Math.min(anchor.r, r), Math.max(anchor.r, r)]
  const [c0, c1] = [Math.min(anchor.c, c), Math.max(anchor.c, c)]
  if (mode === 'row') return { r0, r1, c0: 0, c1: nC.value - 1 }
  if (mode === 'col') return { r0: 0, r1: nR.value - 1, c0, c1 }
  return { r0, r1, c0, c1 }
}

function down(mode: Mode, r: number, c: number, e: MouseEvent) {
  if (e.button !== 0) return // el botón derecho lo maneja el menú contextual
  box.value?.focus() // mousedown.prevent evita el foco nativo, y sin foco no llegan las teclas (Ctrl+C)
  const add = e.ctrlKey || e.metaKey
  // Shift extiende el último rectángulo desde el ancla; sin Shift el ancla es el punto pulsado
  const base = e.shiftKey ? ranges.value.slice(0, -1) : add ? [...ranges.value] : []
  if (!e.shiftKey) anchor = { r: mode === 'col' ? 0 : r, c: mode === 'row' ? 0 : c }
  gesture = { mode, base }
  ranges.value = [...base, rect(mode, r, c)]
  window.addEventListener('mouseup', up)
}
function over(mode: Mode, r: number, c: number) {
  if (gesture?.mode === mode) ranges.value = [...gesture.base, rect(mode, r, c)]
}
function up() {
  gesture = null
  window.removeEventListener('mouseup', up)
}

function selectAll() {
  box.value?.focus()
  anchor = { r: 0, c: 0 }
  ranges.value = [{ r0: 0, r1: nR.value - 1, c0: 0, c1: nC.value - 1 }]
}

// ---------- selección como datos ----------

/** filas y columnas (índices únicos y ordenados) cubiertas por cualquiera de los rectángulos */
function selRC() {
  const rs = new Set<number>(), cs = new Set<number>()
  for (const g of ranges.value) {
    for (let r = g.r0; r <= g.r1; r++) rs.add(r)
    for (let c = g.c0; c <= g.c1; c++) cs.add(c)
  }
  const by = (a: number, b: number) => a - b
  return { R: [...rs].sort(by), C: [...cs].sort(by) }
}

/** recorte con los valores reales de las filas y columnas seleccionadas */
/** arreglo disperso con solo las filas pedidas (para los generadores que indexan por número de fila) */
const sparse = (R: number[]) => { const o: Value[][] = []; for (const r of R) o[r] = props.rs.rows.row(r); return o }
const cell = (r: number, c: number) => (r >= 0 && r < props.rs.n ? props.rs.rows.get(r, c) : undefined)

function selData(): Data | null {
  const { R, C } = selRC()
  if (!R.length) return null
  return { columns: C.map(c => props.rs.columns[c]), types: C.map(c => props.rs.types[c]), rows: R.map(r => C.map(c => props.rs.rows.get(r, c))) }
}

const allData = (): Data => ({ columns: props.rs.columns, types: props.rs.types, rows: props.rs.rows.slice(0, props.rs.n) })
const tableName = () => parseTableRef(extractTableName(props.sql ?? '') ?? '')?.table ?? 'QueryResult'
const notify = (m: string) => emit('notify', m)

// ---------- portapapeles ----------

async function writeClip(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // respaldo si el WebView niega el portapapeles
    const t = document.createElement('textarea')
    t.value = text
    document.body.appendChild(t)
    t.select()
    document.execCommand('copy')
    t.remove()
    box.value?.focus()
  }
}

// copia la unión de filas × columnas seleccionadas (celdas fuera de la selección quedan vacías); con Shift añade encabezados
function copy(withHead: boolean) {
  if (!ranges.value.length) return
  const { R, C } = selRC()
  const lines = R.map(r => C.map(c => (inSel(r, c) ? show(props.rs.rows.get(r, c), c) : '')).join('\t'))
  if (withHead) lines.unshift(C.map(c => props.rs.columns[c]).join('\t'))
  writeClip(lines.join('\n'))
}

async function copyAs(gen: (d: Data, name: string) => string, what: string) {
  const d = selData()
  if (!d) return
  await writeClip(gen(d, tableName()))
  notify(`${what} copiado`)
}

// ---------- descargar ----------

/** con formatos de columna, lo que se exporta es lo que se ve; sin ellos, las filas tal cual */
function formatted(rows: DataSet['rows'], cols: number[]): DataSet['rows'] {
  if (!cols.some(c => formats.value[c])) return rows
  const f = (v: Value, i: number) => (formats.value[cols[i]] && v !== null ? display(v as never, formats.value[cols[i]]) : v)
  return {
    get length() { return rows.length },
    get: (r, c) => f(rows.get(r, c), c),
    row: r => rows.row(r).map(f),
    slice: (a, b) => rows.slice(a, b).map(r => r.map(f)),
  }
}

async function download(fmt: 'csv' | 'json', scope: 'sel' | 'all') {
  try {
    let set: DataSet
    if (scope === 'all') {
      const cols = props.rs.columns.map((_, i) => i)
      const rows = formatted(props.rs.rows, cols)
      set = { columns: props.rs.columns, types: props.rs.types, rows, n: props.rs.n }
    } else {
      const { C } = selRC()
      const d = selData()
      if (!d) return
      set = { ...d, rows: formatted(arrayRows(d.rows), C), n: d.rows.length }
    }
    const r = await exportSet(set, fmt, scope === 'all' ? 'resultados' : 'seleccion')
    if (r) notify(`Exportadas ${r.rows.toLocaleString()} filas a ${r.path}`)
  } catch (e) {
    notify(`No se pudo exportar: ${e}`)
  }
}

// ---------- convertir a SQL / código ----------

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Lo elegido por el usuario solo vale si todas esas columnas siguen existiendo en la tabla (pudo cambiar su estructura). */
const validKeys = (t: { cols: { name: string }[] }, names: string[]) => (names.every(n => t.cols.some(c => eq(c.name, n))) ? names : [])

/** Tabla de origen y su llave (primaria, la elegida por el usuario o, si no hay, columnas IDENTITY), leída del catálogo. Devuelve un mensaje si algo falta. */
let afterKey: (() => void) | null = null // acción que esperaba la llave: se repite al elegirla
async function tableKeys(retry?: () => void): Promise<{ tableRef: string; keys: string[] } | string> {
  const raw = extractTableName(props.sql ?? '')
  const ref = raw ? parseTableRef(raw) : null
  if (!ref) return 'No se pudo determinar la tabla de origen de la consulta.'
  const db = ref.database ?? props.db
  if (!db) return 'No se conoce la base de datos activa.'
  try {
    const cat = await getCatalog(db, props.server)
    const t = cat.tables.find(x => eq(x.name, ref.table) && eq(x.schema, ref.schema)) ?? cat.tables.find(x => eq(x.name, ref.table))
    if (!t) return `No se encontró ${ref.table} en ${db}.`
    const picked = pickKeys(t.cols.filter(c => c.pk).map(c => c.name), t.cols.filter(c => c.identity).map(c => c.name), validKeys(t, loadKeys(`${db}.${t.schema}.${t.name}`)))
    if (!picked) {
      if (keyTable.value) { afterKey = retry ?? null; keyDlg.value = true } // sin llave: se abre el selector y luego se repite la acción
      return `${t.name} no tiene llave primaria ni columna IDENTITY: elige la llave (🔑 Elegir llave…).`
    }
    const keys = picked.names
    return { tableRef: ref.database ? `[${db}].[${t.schema}].[${t.name}]` : `[${t.schema}].[${t.name}]`, keys }
  } catch (e) {
    return `No se pudo leer el catálogo: ${e}`
  }
}


// ---------- edición de datos ----------
// Se puede editar si el resultado sale de una sola tabla y trae su llave primaria. Los cambios quedan pendientes (marcados) y se
// aplican juntos desde «Revisar y aplicar», en una transacción.

interface Plan { keyKind: KeyKind; tableRef: string; keys: ECol[]; keyIdx: number[]; canEdit: boolean[]; canInsert: boolean[]; auto: boolean[]; identity: boolean[]; nullable: boolean[]; label: string }
const plan = ref<Plan | null>(null)
const why = ref('') // por qué es de solo lectura
const keyTable = ref<{ id: string; label: string; all: string[]; picked: string[]; saved: boolean } | null>(null) // tabla sin llave primaria: se puede elegir la llave
const keyDlg = ref(false)
const editing = ref(false)
const pending = ref(new Map<string, Value>()) // "fila:columna" → valor nuevo, sin aplicar
const removed = ref(new Set<number>()) // filas marcadas para eliminar, sin aplicar
const done = ref(new Map<string, Value>()) // ya aplicados: se ven con el valor nuevo y sin marca
const gone = ref(new Set<number>()) // filas ya eliminadas en el servidor
const added = ref<Value[][]>([]) // filas nuevas sin aplicar: undefined = «por defecto» (el servidor pone su valor o IDENTITY)
const inserted = ref<Value[][]>([]) // filas nuevas ya aplicadas (se ven hasta volver a ejecutar la consulta)
const editor = ref<{ r: number; c: number; text: string } | null>(null)
const editorInput = ref<HTMLInputElement[] | HTMLInputElement>()
const review = ref<{ script: string; updates: number; deletes: number; inserts: number; error: string; busy: boolean } | null>(null)

const ck = (r: number, c: number) => `${r}:${c}`
const changes = computed(() => pending.value.size + removed.value.size + added.value.length)
const val = (r: number, c: number, v: Value): Value => (pending.value.has(ck(r, c)) ? pending.value.get(ck(r, c))! : done.value.has(ck(r, c)) ? done.value.get(ck(r, c))! : v)
const rowGone = (r: number) => removed.value.has(r) || gone.value.has(r)

function resetEdits() {
  editor.value = null; review.value = null
  const s = editStore.get(toRaw(props.rs)) // si esta grilla ya tenía cambios (se volvió a mostrar), se recuperan
  editing.value = s?.editing ?? false
  pending.value = (s?.pending as Map<string, Value>) ?? new Map()
  removed.value = s?.removed ?? new Set()
  done.value = (s?.done as Map<string, Value>) ?? new Map()
  gone.value = s?.gone ?? new Set()
  added.value = (s?.added as Value[][]) ?? []
  inserted.value = (s?.inserted as Value[][]) ?? []
}
watch([pending, removed, done, gone, editing, added, inserted], () => editStore.set(toRaw(props.rs), { pending: pending.value, removed: removed.value, done: done.value, gone: gone.value, editing: editing.value, added: added.value, inserted: inserted.value }), { deep: true })

const READ_ONLY_SQL = /\b(join|union|except|intersect|distinct|group\s+by|pivot|unpivot|apply|into|over\s*\()/i

async function analyze() {
  plan.value = null; why.value = ''; keyTable.value = null
  if (!props.apply) { why.value = props.lockedNote ?? ''; return }
  const sql = (props.sql ?? '').replace(/--.*$/gm, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''")
  if (!/^\s*select\b/i.test(sql) || /;\s*\S/.test(sql)) { why.value = 'Solo se editan consultas SELECT de una sola tabla.'; return }
  if (READ_ONLY_SQL.test(sql)) { why.value = 'La consulta combina tablas o agrupa: solo se editan resultados de una sola tabla.'; return }
  const raw = extractTableName(props.sql ?? '')
  const ref = raw ? parseTableRef(raw) : null
  const db = ref?.database ?? props.db
  if (!ref || !db) { why.value = 'No se pudo determinar la tabla de origen.'; return }
  try {
    const cat = await getCatalog(db, props.server)
    const t = cat.tables.find(x => x.kind === 'Table' && eq(x.name, ref.table) && eq(x.schema, ref.schema)) ?? cat.tables.find(x => x.kind === 'Table' && eq(x.name, ref.table))
    if (!t) { why.value = `${ref.table} no es una tabla (las vistas no se editan).`; return }
    const id = `${db}.${t.schema}.${t.name}`
    const hasPk = t.cols.some(c => c.pk)
    const saved = hasPk ? [] : validKeys(t, loadKeys(id))
    if (!hasPk) { // sin llave primaria: se puede elegir con qué columnas identificar la fila
      const all = props.rs.columns.filter((n, i) => isEditableType(props.rs.types[i]) && t.cols.some(c => eq(c.name, n)))
      keyTable.value = { id, label: `${t.schema}.${t.name}`, all, picked: [], saved: saved.length > 0 }
    }
    const picked = pickKeys(t.cols.filter(c => c.pk).map(c => c.name), t.cols.filter(c => c.identity).map(c => c.name), saved)
    if (!picked) { why.value = `${t.name} no tiene llave primaria ni columna IDENTITY: no se sabe qué fila cambiar. Elige qué columnas la identifican.`; return }
    const pk = picked.names
    if (keyTable.value) keyTable.value.picked = pk
    const keyIdx = pk.map(n => props.rs.columns.findIndex(c => eq(c, n)))
    if (keyIdx.includes(-1)) { why.value = `El resultado debe incluir la llave (${pk.join(', ')}).`; return }
    const canEdit = props.rs.columns.map((name, i) => {
      const col = t.cols.find(c => eq(c.name, name))
      return !!col && !pk.some(k => eq(k, name)) && !col.identity && !col.computed && isEditableType(props.rs.types[i]) && !/^(timestamp|rowversion)$/i.test(col.type)
    })
    if (!canEdit.some(Boolean)) { why.value = 'Ninguna columna del resultado se puede editar.'; return }
    plan.value = {
      keyKind: picked.kind,
      tableRef: `[${db}].[${t.schema}].[${t.name}]`,
      keys: keyIdx.map(i => ({ name: props.rs.columns[i], type: props.rs.types[i] })),
      keyIdx,
      canEdit,
      // una fila nueva puede llevar también la llave, incluso IDENTITY (con IDENTITY_INSERT); sin valor lo pone el servidor
      canInsert: props.rs.columns.map((name, i) => { const col = t.cols.find(c => eq(c.name, name)); return !!col && !col.computed && isEditableType(props.rs.types[i]) && !/^(timestamp|rowversion)$/i.test(col.type) }),
      identity: props.rs.columns.map(name => !!t.cols.find(c => eq(c.name, name))?.identity),
      auto: props.rs.columns.map(name => { const c = t.cols.find(c => eq(c.name, name)); return !!c?.identity || !!c?.computed }),
      nullable: props.rs.columns.map(name => t.cols.find(c => eq(c.name, name))?.nullable ?? true),
      label: `${t.schema}.${t.name}`,
    }
  } catch (e) {
    why.value = `No se pudo leer el catálogo: ${e}`
  }
}
watch(() => props.rs, () => { resetEdits(); void analyze() }, { immediate: true })

function applyKeys(names: string[]) {
  if (!keyTable.value) return
  saveKeys(keyTable.value.id, names)
  keyDlg.value = false
  void analyze()
  const next = afterKey; afterKey = null
  if (names.length) next?.()
}

function selectCell(r: number, c: number) {
  anchor = { r, c }
  ranges.value = [{ r0: r, r1: r, c0: c, c1: c }]
  const b = box.value
  if (b) { // que la celda quede a la vista
    const y = r * RH
    if (y < b.scrollTop) b.scrollTop = y
    else if (y + RH * 2 > b.scrollTop + b.clientHeight) b.scrollTop = y + RH * 2 - b.clientHeight
  }
}

function startEdit(r: number, c: number, initial?: string) {
  const p = plan.value
  if (!editing.value || !p || !p.canEdit[c] || rowGone(r) || r >= props.rs.n) return
  const v = val(r, c, props.rs.rows.get(r, c))
  editor.value = { r, c, text: initial ?? (v === null ? '' : String(v)) }
  selectCell(r, c)
  void nextTick(() => {
    const el = Array.isArray(editorInput.value) ? editorInput.value[0] : editorInput.value
    el?.focus()
    if (initial === undefined) el?.select()
  })
}

function startNew(k: number, c: number, initial?: string) {
  const p = plan.value
  if (!editing.value || !p || !p.canInsert[c]) return
  const v = added.value[k][c]
  editor.value = { r: -1 - k, c, text: initial ?? (v === undefined || v === null ? '' : String(v)) }
  void nextTick(() => {
    const el = Array.isArray(editorInput.value) ? editorInput.value[0] : editorInput.value
    el?.focus()
    if (initial === undefined) el?.select()
  })
}
function setNew(k: number, c: number, value: Value | undefined) {
  const next = added.value.map(r => r.slice())
  next[k][c] = value as Value
  added.value = next
}
function addRow() {
  const p = plan.value
  if (!p) return
  added.value = [...added.value, Array.from({ length: nC.value }, () => undefined as unknown as Value)]
  const k = added.value.length - 1
  void nextTick(() => {
    if (box.value) box.value.scrollTop = box.value.scrollHeight
    const c = p.canInsert.findIndex(Boolean)
    if (c >= 0) startNew(k, c)
  })
}
const removeNew = (k: number) => { added.value = added.value.filter((_, i) => i !== k); editor.value = null }

function setCell(r: number, c: number, value: Value) {
  const orig = props.rs.rows.get(r, c)
  const next = new Map(pending.value)
  if (sameValue(orig, value) && !done.value.has(ck(r, c))) next.delete(ck(r, c))
  else if (sameValue(val(r, c, orig), value)) return
  else next.set(ck(r, c), value)
  pending.value = next
}

/** Confirma lo escrito: dr/dc mueven la selección (Enter baja, Tab avanza). Devuelve false si el valor no es válido. */
function commit(dr = 0, dc = 0): boolean {
  const e = editor.value, p = plan.value
  if (!e || !p) return true
  const parsed = parseInput(e.text, props.rs.types[e.c])
  if (!parsed.ok) { notify(`${props.rs.columns[e.c]}: ${parsed.error}`); return false }
  if (parsed.value === null && !p.nullable[e.c]) { notify(`${props.rs.columns[e.c]} no admite NULL.`); return false }
  editor.value = null
  if (e.r < 0) { // fila nueva: Tab pasa a la siguiente columna editable de la misma fila
    const k = -1 - e.r
    setNew(k, e.c, parsed.value)
    if (dc) { let c = e.c + dc; while (c >= 0 && c < nC.value && !p.canInsert[c]) c += dc; if (c >= 0 && c < nC.value) { skipBlur = true; startNew(k, c); setTimeout(() => (skipBlur = false), 60) } }
    else box.value?.focus()
    return true
  }
  setCell(e.r, e.c, parsed.value)
  if (dr || dc) selectCell(Math.min(props.rs.n - 1, Math.max(0, e.r + dr)), Math.min(nC.value - 1, Math.max(0, e.c + dc)))
  box.value?.focus()
  return true
}
function cancelEdit() { editor.value = null; box.value?.focus() }
let skipBlur = false // al pasar de una celda a la siguiente, el input anterior se desmonta y dispara un blur que no debe confirmar la celda nueva
function onBlur() { if (!skipBlur && editor.value && !commit()) cancelEdit() } // al salir con el mouse: se confirma, o se descarta si no es válido

function setNull(r: number, c: number) {
  if (!plan.value?.canEdit[c] || !plan.value.nullable[c]) return notify('Esta columna no admite NULL.')
  setCell(r, c, null)
}
function undoCell(r: number, c: number) { const n = new Map(pending.value); n.delete(ck(r, c)); pending.value = n }
function markRemoved(R: number[], on: boolean) {
  const n = new Set(removed.value)
  for (const r of R) { if (on && !gone.value.has(r)) n.add(r); else n.delete(r) }
  removed.value = n
}
function discard() { pending.value = new Map(); removed.value = new Set(); added.value = []; editor.value = null }

function openReview() {
  const p = plan.value
  if (!p) return
  const rows = new Map<number, { col: ECol; value: Value; c: number }[]>()
  for (const [k, v] of pending.value) {
    const [r, c] = k.split(':').map(Number)
    if (removed.value.has(r)) continue // una fila que se elimina no necesita su UPDATE
    if (!rows.has(r)) rows.set(r, [])
    rows.get(r)!.push({ col: { name: props.rs.columns[c], type: props.rs.types[c] }, value: v, c })
  }
  const keyOf = (r: number) => p.keyIdx.map(i => props.rs.rows.get(r, i))
  const updates = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([r, sets]) => ({ key: keyOf(r), set: sets.sort((a, b) => a.c - b.c).map(s => ({ col: s.col, value: s.value })) }))
  const deletes = [...removed.value].sort((a, b) => a - b).map(keyOf)
  const inserts = added.value.map(row => ({ cols: row.map((v, c) => ({ col: { name: props.rs.columns[c], type: props.rs.types[c], identity: p.identity[c] }, value: v, c })).filter(x => x.value !== undefined).map(x => ({ col: x.col, value: x.value })) }))
  review.value = { script: buildScript(p.tableRef, p.keys, updates, deletes, inserts), updates: updates.length, deletes: deletes.length, inserts: inserts.length, error: '', busy: false }
}

async function applyReview() {
  const rv = review.value
  if (!rv || !props.apply) return
  rv.busy = true; rv.error = ''
  try {
    await props.apply(rv.script)
  } catch (e) {
    rv.busy = false
    rv.error = String(e)
    return
  } finally {
    // si el script falla a medias (o hace RETURN) IDENTITY_INSERT queda encendido en la sesión: se apaga siempre
    if (plan.value && /IDENTITY_INSERT/.test(rv.script)) await props.apply(`SET IDENTITY_INSERT ${plan.value.tableRef} OFF`).catch(() => { /* ya estaba apagado */ })
  }
  // lo aplicado pasa a verse como dato normal; las filas eliminadas quedan tachadas hasta volver a ejecutar la consulta
  const d = new Map(done.value)
  for (const [k, v] of pending.value) { const r = Number(k.split(':')[0]); if (!removed.value.has(r)) d.set(k, v) }
  done.value = d
  gone.value = new Set([...gone.value, ...removed.value])
  inserted.value = [...inserted.value, ...added.value]
  const u = rv.updates, x = rv.deletes, n = rv.inserts
  pending.value = new Map(); removed.value = new Set(); added.value = []; review.value = null
  const parts = [n ? `${n} ${n === 1 ? 'fila nueva' : 'filas nuevas'}` : '', u ? `${u} ${u === 1 ? 'fila actualizada' : 'filas actualizadas'}` : '', x ? `${x} ${x === 1 ? 'eliminada' : 'eliminadas'}` : ''].filter(Boolean)
  notify(`Cambios aplicados: ${parts.join(', ')}.`)
}

function ctxNew(e: MouseEvent, k: number, c: number) {
  box.value?.focus()
  menu.value = { x: e.clientX, y: e.clientY, row: -1 - k, col: c, mode: 'cell' }
}
// ordenar o filtrar recalcula la vista: no se mezcla con una edición en curso ni con lo ya aplicado (sus marcas son por posición de fila)
const busy = computed(() => editing.value || changes.value > 0 || done.value.size > 0 || gone.value.size > 0 || inserted.value.length > 0)
function onSort(c: number) {
  if (busy.value) return notify('Termina la edición (y vuelve a ejecutar si ya aplicaste cambios) para ordenar o filtrar.')
  emit('sort', c)
}
const ph = (c: number) => (plan.value?.auto[c] ? '(automático)' : '(por defecto)')

function toggleEdit() { editing.value = !editing.value; editor.value = null; box.value?.focus() }

function toInsertSql(scope: 'sel' | 'all') {
  const d = scope === 'all' ? allData() : selData()
  if (!d) return
  const table = extractTableName(props.sql ?? '') ?? '[NombreTabla]'
  emit('open', scope === 'all' ? 'INSERT — resultados' : 'INSERT — selección', toInsert(d, table), 'sql')
}

async function toUpdateSql() {
  const { R, C } = selRC()
  if (R.length !== 1) return
  const tk = await tableKeys(toUpdateSql)
  if (typeof tk === 'string') return notify(tk)
  const sql = toUpdate(props.rs.columns, props.rs.types, props.rs.rows.row(R[0]), C, tk.tableRef, tk.keys)
  if (!sql) return notify(`Faltan columnas: el resultado debe incluir la llave (${tk.keys.join(', ')}) y alguna columna más seleccionada.`)
  emit('open', 'UPDATE — selección', sql, 'sql')
}

async function toDeleteSql() {
  const { R } = selRC()
  if (!R.length) return
  const tk = await tableKeys(toDeleteSql)
  if (typeof tk === 'string') return notify(tk)
  const sql = toDelete(props.rs.columns, props.rs.types, sparse(R), R, tk.tableRef, tk.keys)
  if (!sql) return notify(`El resultado no incluye las columnas de la llave (${tk.keys.join(', ')}).`)
  emit('open', 'DELETE — selección', sql, 'sql')
}

async function toEndpointCode() {
  if (!props.rs.n) return notify('No hay filas para inferir el modelo: ejecuta la consulta primero.')
  let routine
  const exec = parseExecCall(props.sql ?? '')
  if (exec) {
    if (!props.db) return notify('No se conoce la base de datos activa.')
    try {
      const cat = await getCatalog(props.db, props.server)
      routine = cat.routines.find(r => r.kind === 'Procedure' && eq(r.name, exec.name) && (!exec.schema || eq(r.schema, exec.schema)))
    } catch { /* sin catálogo: se genera sin parámetros */ }
    if (!routine) return notify(`No se encontró el procedimiento ${exec.name} en esta base.`)
  }
  const r = toEndpoint(allData(), props.sql ?? '', routine)
  emit('open', r.title, r.code, 'csharp')
}

// ---------- ver el valor de una celda ----------

/** el valor binario "0x…" de la celda, si la columna es binaria y trae contenido */
function binaryOf(r: number, c: number): string | null {
  const v = cell(r, c)
  return props.rs.types[c] === 'binary' && isHex(v) ? v : null
}

function openViewer(r: number, c: number) {
  const v = cell(r, c)
  if (v === null || v === undefined) return
  const title = `${props.rs.columns[c]} (fila ${r + 1})`
  const text = String(v)
  const bin = binaryOf(r, c)
  if (bin) { viewer.value = { title, value: bin, kind: 'binary' }; return }
  const kind = detectKind(text)
  if (kind === 'url' && isImageUrl(text.trim())) viewer.value = { title, value: text.trim(), kind: 'image-url' }
  else viewer.value = { title, value: text, kind: kind === 'json' || kind === 'xml' ? kind : 'text' }
}

// doble clic: abre el visor si hay algo que ver (binario, JSON, XML, imagen por URL o un texto que no cabe en la celda)
function onDbl(r: number, c: number) {
  if (editing.value && plan.value?.canEdit[c] && !rowGone(r)) return startEdit(r, c)
  const v = cell(r, c)
  if (v === null || v === undefined) return
  const text = String(v)
  if (binaryOf(r, c) || text.length > 60 || detectKind(text) !== null) openViewer(r, c)
}

async function saveCell(hex: string, ext: string) {
  try {
    const p = await saveBinary(hex, 'archivo', ext)
    if (p) notify(`Guardado en ${p}`)
  } catch (e) {
    notify(`No se pudo guardar: ${e}`)
  }
}

// ---------- estadísticas de la selección ----------

// recorrer más celdas que esto en cada cambio de selección se nota: pasado el tope solo se cuenta
const STATS_MAX_CELLS = 200_000

const stats = computed(() => {
  if (!ranges.value.length) return null
  const area = ranges.value.reduce((a, g) => a + (g.r1 - g.r0 + 1) * (g.c1 - g.c0 + 1), 0)
  if (area > STATS_MAX_CELLS) return { count: area, numeric: 0, sum: 0, approx: true }
  const { R, C } = selRC()
  const cells: [unknown, string][] = []
  for (const r of R) for (const c of C) if (inSel(r, c)) cells.push([props.rs.rows.get(r, c), props.rs.types[c]])
  const n = numericStats(cells)
  return { count: cells.length, numeric: n.count, sum: n.sum, approx: false }
})
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 })

// ---------- menú contextual ----------

const menu = ref<{ x: number; y: number; row: number; col: number; mode: Mode } | null>(null)

// si el elemento pulsado no está seleccionado, pasa a ser la selección
function ctx(e: MouseEvent, mode: Mode, r: number, c: number) {
  const on = mode === 'row' ? rowOn(r) : mode === 'col' ? colOn(c) : inSel(r, c)
  if (!on) {
    anchor = { r: mode === 'col' ? 0 : r, c: mode === 'row' ? 0 : c }
    ranges.value = [rect(mode, r, c)]
  }
  box.value?.focus()
  menu.value = { x: e.clientX, y: e.clientY, row: r, col: c, mode }
}
const closeMenu = () => (menu.value = null)
onMounted(() => window.addEventListener('mousedown', closeMenu))
onUnmounted(() => window.removeEventListener('mousedown', closeMenu))

const items = computed<MenuItem[]>(() => {
  const m = menu.value
  if (!m) return []
  if (m.row < 0) { // celda de una fila nueva
    const k = -1 - m.row
    return [
      { label: 'Editar celda', disabled: !plan.value?.canInsert[m.col], action: () => startNew(k, m.col) },
      { label: 'Usar el valor por defecto', disabled: !plan.value?.canInsert[m.col], action: () => setNew(k, m.col, undefined) },
      { label: 'Poner NULL', disabled: !plan.value?.canInsert[m.col] || !plan.value.nullable[m.col], action: () => setNew(k, m.col, null) },
      { sep: true },
      { label: 'Quitar la fila nueva', action: () => removeNew(k) },
    ]
  }
  const has = ranges.value.length > 0
  const oneRow = selRC().R.length === 1
  const out: MenuItem[] = []

  if (m.mode === 'col') {
    out.push({ label: 'Dar formato a la columna…', action: () => (fmtDlg.value = m.col) })
    if (formats.value[m.col]) out.push({ label: 'Quitar formato', action: () => { const f = { ...formats.value }; delete f[m.col]; formats.value = f } })
    out.push({ sep: true })
  }

  if (editing.value && plan.value && m.mode !== 'col') {
    const { R } = selRC()
    const one = m.mode === 'cell' && R.length === 1 && selRC().C.length === 1
    const ok = one && plan.value.canEdit[m.col] && !rowGone(m.row)
    out.push(
      { label: 'Editar celda', hint: 'F2', disabled: !ok, action: () => startEdit(m.row, m.col) },
      { label: 'Poner NULL', hint: 'Ctrl+0', disabled: !ok || !plan.value.nullable[m.col], action: () => setNull(m.row, m.col) },
      { label: 'Deshacer el cambio de la celda', disabled: !one || !pending.value.has(ck(m.row, m.col)), action: () => undoCell(m.row, m.col) },
      { sep: true },
      { label: R.length > 1 ? `Eliminar ${R.length} filas` : 'Eliminar fila', hint: 'Supr', disabled: !R.length || R.every(rowGone), action: () => markRemoved(R, true) },
      { label: 'Quitar la marca de eliminación', disabled: !R.some(r => removed.value.has(r)), action: () => markRemoved(R, false) },
      { sep: true },
    )
  }
  out.push(
    { label: 'Copiar', hint: 'Ctrl+C', disabled: !has, action: () => copy(false) },
    { label: 'Copiar con encabezados', hint: 'Ctrl+Shift+C', disabled: !has, action: () => copy(true) },
    {
      label: 'Copiar como', disabled: !has,
      children: [
        { label: 'TypeScript', action: () => copyAs(toTypeScript, 'Interfaz TypeScript') },
        { label: 'C#', action: () => copyAs(toCSharp, 'Clase C#') },
        { label: 'Zod', action: () => copyAs(toZod, 'Schema Zod') },
      ],
    },
    { label: 'Convertir a endpoint (.NET)', action: toEndpointCode },
    { label: 'Seleccionar todo', hint: 'Ctrl+A', action: selectAll },
  )

  // según el contenido de la celda: vista previa, valor completo, enlace, JSON o XML
  const value = m.mode === 'cell' ? cell(m.row, m.col) : null
  const kind = detectKind(value)
  if (value !== null && value !== undefined) {
    const bin = binaryOf(m.row, m.col)
    const sn = bin ? sniff(headBytes(bin)) : null
    if (bin && sn) {
      out.push(
        { sep: true },
        { label: sn.kind === 'image' || sn.kind === 'tiff' ? 'Vista previa de imagen…' : sn.kind === 'pdf' ? 'Vista previa del PDF…' : 'Ver como hexadecimal…', action: () => openViewer(m.row, m.col) },
        { label: `Guardar como archivo (.${sn.ext})…`, action: () => saveCell(bin, sn.ext) },
      )
    } else {
      const img = kind === 'url' && isImageUrl(String(value).trim())
      out.push({ sep: true }, { label: img ? 'Vista previa de imagen…' : 'Ver valor completo…', action: () => openViewer(m.row, m.col) })
    }
  }
  if (kind === 'url') out.push({ label: 'Abrir enlace en el navegador', action: () => openUrl(String(props.rs.rows.get(m.row, m.col)).trim()).catch(e => notify(`No se pudo abrir el enlace: ${e}`)) })
  if (kind === 'json' || kind === 'xml') {
    out.push({
      label: `Abrir ${kind.toUpperCase()} formateado en pestaña nueva`,
      action: () => {
        const raw = String(props.rs.rows.get(m.row, m.col))
        emit('open', `${props.rs.columns[m.col]} (fila ${m.row + 1})`, kind === 'json' ? prettyJson(raw) : prettyXml(raw), kind)
      },
    })
  }

  out.push(
    { sep: true },
    {
      label: 'Descargar',
      children: [
        { label: 'Selección (.csv)', disabled: !has, action: () => download('csv', 'sel') },
        { label: 'Todo (.csv)', action: () => download('csv', 'all') },
        { label: 'Selección (.json)', disabled: !has, action: () => download('json', 'sel') },
        { label: 'Todo (.json)', action: () => download('json', 'all') },
      ],
    },
    {
      label: 'Convertir a',
      children: [
        { label: 'INSERT (selección)', disabled: !has, action: () => toInsertSql('sel') },
        { label: 'UPDATE (selección, una fila)', disabled: !oneRow, action: toUpdateSql },
        { label: 'DELETE (selección)', disabled: !has, action: toDeleteSql },
        { label: 'INSERT (todo)', action: () => toInsertSql('all') },
      ],
    },
  )
  return out
})

function applyFormat(fmt: ColumnFormat | null) {
  const c = fmtDlg.value
  if (c !== null) {
    const f = { ...formats.value }
    if (fmt) f[c] = fmt
    else delete f[c]
    formats.value = f
  }
  fmtDlg.value = null
}

function key(e: KeyboardEvent) {
  if (e.key === 'Escape') closeMenu()
  if (editing.value && !editor.value) {
    const one = ranges.value.length === 1 && ranges.value[0].r0 === ranges.value[0].r1 && ranges.value[0].c0 === ranges.value[0].c1
    const g = ranges.value[ranges.value.length - 1]
    if (one && (e.key === 'F2' || e.key === 'Enter')) { startEdit(g.r0, g.c0); e.preventDefault(); return }
    if (one && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { startEdit(g.r0, g.c0, e.key); e.preventDefault(); return }
    if (e.key === 'Delete' && ranges.value.length && ranges.value.every(x => x.c0 === 0 && x.c1 === nC.value - 1)) { markRemoved(selRC().R, true); e.preventDefault(); return }
    if ((e.ctrlKey || e.metaKey) && e.key === '0' && one) { setNull(g.r0, g.c0); e.preventDefault(); return }
  }
  if (!(e.ctrlKey || e.metaKey)) return
  const k = e.key.toLowerCase()
  if (k === 'c') { copy(e.shiftKey); e.preventDefault() }
  else if (k === 'a') { selectAll(); e.preventDefault() }
}

function sync() {
  if (!box.value) return
  top.value = box.value.scrollTop
  h.value = box.value.clientHeight
}
onMounted(sync)

// redimensionar arrastrando el borde del encabezado; doble clic = ajustar al contenido
let drag: { i: number; x: number; w: number } | null = null
function move(e: MouseEvent) {
  if (drag) ws.value[drag.i] = Math.max(40, drag.w + e.clientX - drag.x)
}
function stop() {
  drag = null
  window.removeEventListener('mousemove', move)
  window.removeEventListener('mouseup', stop)
}
function start(i: number, e: MouseEvent) {
  drag = { i, x: e.clientX, w: ws.value[i] }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', stop)
}
function fit(i: number) {
  const len = Math.max(props.rs.columns[i].length, ...props.rs.rows.slice(0, 200).map(r => show(r[i], i).length))
  ws.value[i] = Math.min(600, Math.max(40, len * 7.5 + 20))
}
</script>

<template>
  <div class="gwrap">
  <div ref="box" class="grid" tabindex="0" @scroll="sync(); closeMenu()" @keydown="key" @contextmenu.prevent>
    <ContextMenu v-if="menu" :x="menu.x" :y="menu.y" :items="items" @close="closeMenu" />
    <ColumnFormatDialog
      v-if="fmtDlg !== null"
      :column="rs.columns[fmtDlg]"
      :suggested="suggestKind(rs.types[fmtDlg])"
      :current="formats[fmtDlg]"
      @apply="applyFormat"
      @close="fmtDlg = null"
    />
    <div class="head" :style="{ width }">
      <div class="rn" :class="{ on: allOn }" :style="{ width: RN + 'px' }" title="Seleccionar todo (Ctrl+A)" @mousedown.prevent="selectAll" @contextmenu.prevent="ctx($event, 'cell', 0, 0)" />
      <div
        v-for="(c, i) in rs.columns"
        :key="i"
        :class="{ on: colOn(i), fmt: formats[i] }"
        :style="{ width: ws[i] + 'px' }"
        :title="formats[i] ? 'Columna con formato' : undefined"
        @mousedown.prevent="down('col', 0, i, $event)"
        @mouseenter="over('col', 0, i)"
        @contextmenu.prevent="ctx($event, 'col', 0, i)"
      >
        {{ c }}<span :class="['srt', { act: sort?.c === i }]" :title="sort?.c === i ? (sort.desc ? 'Descendente: clic para quitar el orden' : 'Ascendente: clic para descendente') : 'Ordenar por esta columna'" @mousedown.prevent.stop @click.stop="onSort(i)">{{ sort?.c === i ? (sort.desc ? '▼' : '▲') : '⇅' }}</span><span class="rz" @mousedown.prevent.stop="start(i, $event)" @dblclick.stop="fit(i)" />
      </div>
    </div>
    <div class="body" :style="{ height: rs.n * RH + 'px', width }">
      <div v-for="(r, i) in slice" :key="from + i" :class="['row', { alt: (from + i) % 2, del: rowGone(from + i) }]" :style="{ top: (from + i) * RH + 'px' }">
        <div
          class="rn"
          :class="{ on: rowOn(from + i) }"
          :style="{ width: RN + 'px' }"
          @mousedown.prevent="down('row', from + i, 0, $event)"
          @mouseenter="over('row', from + i, 0)"
          @contextmenu.prevent="ctx($event, 'row', from + i, 0)"
        >{{ from + i + 1 }}</div>
        <div
          v-for="(v, j) in r"
          :key="j"
          :class="{ null: val(from + i, j, v) === null, sel: inSel(from + i, j), chg: pending.has(ck(from + i, j)), ed: editing && plan?.canEdit[j] }"
          :style="{ width: ws[j] + 'px' }"
          @mousedown.prevent="down('cell', from + i, j, $event)"
          @mouseenter="over('cell', from + i, j)"
          @contextmenu.prevent="ctx($event, 'cell', from + i, j)"
          @dblclick="onDbl(from + i, j)"
        >
          <input
            v-if="editor && editor.r === from + i && editor.c === j"
            ref="editorInput"
            v-model="editor.text"
            class="cellinput"
            @mousedown.stop
            @keydown.enter.prevent.stop="commit(1, 0)"
            @keydown.tab.prevent.stop="commit(0, $event.shiftKey ? -1 : 1)"
            @keydown.esc.prevent.stop="cancelEdit"
            @keydown.stop
            @blur="onBlur"
          />
          <template v-else>{{ show(val(from + i, j, v), j) }}</template>
        </div>
      </div>
    </div>
    <div v-if="added.length || inserted.length" class="newrows" :style="{ width }">
      <div v-for="(row, i) in inserted" :key="'i' + i" class="nr done">
        <div class="rn" :style="{ width: RN + 'px' }" title="Fila insertada">✓</div>
        <div v-for="(v, j) in row" :key="j" :style="{ width: ws[j] + 'px' }" :class="{ null: v === null || v === undefined }">{{ v === undefined ? ph(j) : show(v, j) }}</div>
      </div>
      <div v-for="(row, k) in added" :key="'n' + k" class="nr">
        <div class="rn" :style="{ width: RN + 'px' }" title="Fila nueva sin aplicar">＋</div>
        <div
          v-for="(v, j) in row"
          :key="j"
          :class="{ ph: v === undefined, chg: v !== undefined, ed: plan?.canInsert[j], ro: !plan?.canInsert[j], null: v === null }"
          :style="{ width: ws[j] + 'px' }"
          @mousedown.prevent
          @click="startNew(k, j)"
          @contextmenu.prevent="ctxNew($event, k, j)"
        >
          <input
            v-if="editor && editor.r === -1 - k && editor.c === j"
            ref="editorInput"
            v-model="editor.text"
            class="cellinput"
            @mousedown.stop
            @keydown.enter.prevent.stop="commit(0, 0)"
            @keydown.tab.prevent.stop="commit(0, $event.shiftKey ? -1 : 1)"
            @keydown.esc.prevent.stop="cancelEdit"
            @keydown.stop
            @blur="onBlur"
          />
          <template v-else>{{ v === undefined ? ph(j) : show(v, j) }}</template>
        </div>
      </div>
    </div>
  </div>
  <div class="stats">
    <slot :busy="busy" />
    <span v-if="stats" class="st">
      <b>{{ stats.count.toLocaleString() }}</b> {{ stats.count === 1 ? 'celda seleccionada' : 'celdas seleccionadas' }}
      <template v-if="stats.numeric > 1"> · suma <b>{{ fmt(stats.sum) }}</b> · promedio <b>{{ fmt(stats.sum / stats.numeric) }}</b></template>
      <template v-else-if="stats.approx"> · selección grande: sin suma</template>
    </span>
    <span class="sp" />
    <template v-if="plan">
      <template v-if="editing && changes">
        <b>{{ changes }}</b> {{ changes === 1 ? 'cambio pendiente' : 'cambios pendientes' }}
        <button class="sm primary" @click="openReview">Revisar y aplicar…</button>
        <button class="sm" @click="discard">Descartar</button>
      </template>
      <button v-if="editing && plan.canInsert.some(Boolean)" class="sm" title="Agrega una fila nueva al final: las columnas que dejes sin llenar usan su valor por defecto o IDENTITY; una columna IDENTITY con valor se inserta con IDENTITY_INSERT" @click="addRow">＋ Nueva fila</button>
      <button :class="['sm', { on: editing }]" :disabled="editing && changes > 0" :title="editing ? (changes ? 'Aplica o descarta los cambios pendientes primero' : 'Volver a solo lectura') : `Editar celdas de ${plan.label}: doble clic o F2; los cambios se aplican juntos al final`" @click="toggleEdit">✎ {{ editing ? 'Terminar edición' : 'Editar datos' }}</button>
    </template>
    <span v-else-if="why" class="ro" :title="why">🔒 Solo lectura</span>
    <button v-if="keyTable && !changes" class="sm" :title="plan ? 'Cambiar las columnas que identifican una fila al editar' : why" @click="keyDlg = true">🔑 {{ plan ? `Llave: ${keyTable.picked.join(', ')}${plan.keyKind === 'identity' ? ' (IDENTITY)' : ''}` : 'Elegir llave…' }}</button>
  </div>
  <KeyPicker v-if="keyDlg && keyTable" :table="keyTable.label" :columns="keyTable.all" :selected="keyTable.picked" :has-saved="keyTable.saved" @apply="applyKeys" @reset="applyKeys([])" @close="keyDlg = false; afterKey = null" />
  <EditReview v-if="review" :script="review.script" :updates="review.updates" :deletes="review.deletes" :inserts="review.inserts" :error="review.error" :busy="review.busy" :where="plan?.label ?? ''" @apply="applyReview" @cancel="review = null" />
  <ValueViewer v-if="viewer" :title="viewer.title" :value="viewer.value" :kind="viewer.kind" @close="viewer = null" @notify="notify" />
  </div>
</template>

<style scoped>
.gwrap { display: flex; flex-direction: column; height: 100%; }
.grid { flex: 1; min-height: 0; overflow: auto; font: 12px/24px Consolas, monospace; outline: none; user-select: none; }
.stats { flex: none; display: flex; align-items: center; gap: 8px; padding: 2px 10px; border-top: 1px solid var(--border); background: var(--panel); color: var(--muted); font: 12px/20px "Segoe UI", sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stats b { color: var(--text); font-weight: 600; }
.stats .st { overflow: hidden; text-overflow: ellipsis; }
.stats .sp { flex: 1; }
.stats .sm { padding: 0 10px; line-height: 18px; font-size: 12px; }
.stats .sm.on { border-color: var(--accent); background: var(--accent-bg); }
.ro { cursor: help; }
.ed { cursor: cell; }
.chg { background: var(--chg-bg) !important; color: var(--text); }
.newrows { position: relative; }
.nr { display: flex; height: 24px; }
.nr > div { padding: 0 8px; box-sizing: border-box; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.nr > .rn { color: var(--ok-fg); text-align: center; }
.nr.done > div:not(.rn) { color: var(--muted); }
.nr .ph { color: var(--muted); font-style: italic; }
.nr .ro { background: var(--stripe); cursor: not-allowed; }
.nr .chg { font-style: normal; }
.del > div:not(.rn) { text-decoration: line-through; opacity: 0.45; }
.cellinput { width: 100%; height: 22px; margin: 0; padding: 0 4px; box-sizing: border-box; font: inherit; border: 1px solid var(--accent); border-radius: 3px; background: var(--bg); color: var(--text); user-select: text; }
.head { display: flex; position: sticky; top: 0; z-index: 3; background: var(--panel2); font-weight: 600; }
.body { position: relative; }
.row { display: flex; position: absolute; height: 24px; }
.head > div, .row > div { padding: 0 8px; box-sizing: border-box; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.head > div { position: relative; cursor: pointer; }
.head > div.fmt { text-decoration: underline dotted; text-underline-offset: 3px; }
.rn { position: sticky; left: 0; z-index: 2; background: var(--panel2); color: var(--muted); text-align: right; cursor: pointer; }
.head > .rn { z-index: 4; }
.rn.on, .head > div.on { background: var(--accent-bg); color: var(--text); }
.sel { background: var(--accent-bg); }
.srt { position: absolute; right: 8px; top: 0; bottom: 0; padding: 0 2px; background: var(--panel2); color: var(--muted); font-size: 10px; cursor: pointer; opacity: 0; }
.head > div:hover .srt, .srt.act { opacity: 1; }
.srt.act { color: var(--accent); }
.rz { position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
.rz:hover { background: var(--accent); }
.alt > div:not(.rn):not(.sel) { background: var(--stripe); }
.null { color: var(--muted); font-style: italic; }
</style>
