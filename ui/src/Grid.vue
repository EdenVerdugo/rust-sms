<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import type { DataSet, Value } from './api'
import { arrayRows } from './rowstore'
import { getCatalog } from './catalog'
import { display, suggestKind, type ColumnFormat } from './colformat'
import ColumnFormatDialog from './ColumnFormat.vue'
import { extractTableName, parseExecCall, parseTableRef, toCSharp, toDelete, toEndpoint, toInsert, toTypeScript, toUpdate, toZod, type Data } from './codegen'
import ContextMenu from './ContextMenu.vue'
import { headBytes, isHex, numericStats, sniff } from './binary'
import { exportSet, saveBinary } from './export'
import type { MenuItem } from './menu'
import { detectKind, isImageUrl, prettyJson, prettyXml } from './pretty'
import ValueViewer from './ValueViewer.vue'

// sql = consulta que produjo el resultado (de ahí sale la tabla de origen); db = base activa de la pestaña
const props = defineProps<{ rs: DataSet; sql?: string; db?: string }>()
const emit = defineEmits<{ open: [title: string, text: string, language: string]; notify: [message: string] }>()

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

watch(() => props.rs, rs => { ws.value = rs.columns.map(() => W); ranges.value = []; formats.value = {}; gesture = null }, { immediate: true })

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

/** Tabla de origen y su llave (primaria o, si no hay, columnas IDENTITY), leída del catálogo. Devuelve un mensaje si algo falta. */
async function tableKeys(): Promise<{ tableRef: string; keys: string[] } | string> {
  const raw = extractTableName(props.sql ?? '')
  const ref = raw ? parseTableRef(raw) : null
  if (!ref) return 'No se pudo determinar la tabla de origen de la consulta.'
  const db = ref.database ?? props.db
  if (!db) return 'No se conoce la base de datos activa.'
  try {
    const cat = await getCatalog(db)
    const t = cat.tables.find(x => eq(x.name, ref.table) && eq(x.schema, ref.schema)) ?? cat.tables.find(x => eq(x.name, ref.table))
    if (!t) return `No se encontró ${ref.table} en ${db}.`
    const pk = t.cols.filter(c => c.pk).map(c => c.name)
    const keys = pk.length ? pk : t.cols.filter(c => c.identity).map(c => c.name)
    if (!keys.length) return `${t.name} no tiene llave primaria ni columna IDENTITY.`
    return { tableRef: ref.database ? `[${db}].[${t.schema}].[${t.name}]` : `[${t.schema}].[${t.name}]`, keys }
  } catch (e) {
    return `No se pudo leer el catálogo: ${e}`
  }
}

function toInsertSql(scope: 'sel' | 'all') {
  const d = scope === 'all' ? allData() : selData()
  if (!d) return
  const table = extractTableName(props.sql ?? '') ?? '[NombreTabla]'
  emit('open', scope === 'all' ? 'INSERT — resultados' : 'INSERT — selección', toInsert(d, table), 'sql')
}

async function toUpdateSql() {
  const { R, C } = selRC()
  if (R.length !== 1) return
  const tk = await tableKeys()
  if (typeof tk === 'string') return notify(tk)
  const sql = toUpdate(props.rs.columns, props.rs.types, props.rs.rows.row(R[0]), C, tk.tableRef, tk.keys)
  if (!sql) return notify(`Faltan columnas: el resultado debe incluir la llave (${tk.keys.join(', ')}) y alguna columna más seleccionada.`)
  emit('open', 'UPDATE — selección', sql, 'sql')
}

async function toDeleteSql() {
  const { R } = selRC()
  if (!R.length) return
  const tk = await tableKeys()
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
      const cat = await getCatalog(props.db)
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
  const has = ranges.value.length > 0
  const oneRow = selRC().R.length === 1
  const out: MenuItem[] = []

  if (m.mode === 'col') {
    out.push({ label: 'Dar formato a la columna…', action: () => (fmtDlg.value = m.col) })
    if (formats.value[m.col]) out.push({ label: 'Quitar formato', action: () => { const f = { ...formats.value }; delete f[m.col]; formats.value = f } })
    out.push({ sep: true })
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
        {{ c }}<span class="rz" @mousedown.prevent.stop="start(i, $event)" @dblclick.stop="fit(i)" />
      </div>
    </div>
    <div class="body" :style="{ height: rs.n * RH + 'px', width }">
      <div v-for="(r, i) in slice" :key="from + i" :class="['row', { alt: (from + i) % 2 }]" :style="{ top: (from + i) * RH + 'px' }">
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
          :class="{ null: v === null, sel: inSel(from + i, j) }"
          :style="{ width: ws[j] + 'px' }"
          @mousedown.prevent="down('cell', from + i, j, $event)"
          @mouseenter="over('cell', from + i, j)"
          @contextmenu.prevent="ctx($event, 'cell', from + i, j)"
          @dblclick="onDbl(from + i, j)"
        >{{ show(v, j) }}</div>
      </div>
    </div>
  </div>
  <div v-if="stats" class="stats">
    <b>{{ stats.count.toLocaleString() }}</b> {{ stats.count === 1 ? 'celda seleccionada' : 'celdas seleccionadas' }}
    <template v-if="stats.numeric > 1"> · suma <b>{{ fmt(stats.sum) }}</b> · promedio <b>{{ fmt(stats.sum / stats.numeric) }}</b></template>
    <template v-else-if="stats.approx"> · selección grande: sin suma</template>
  </div>
  <ValueViewer v-if="viewer" :title="viewer.title" :value="viewer.value" :kind="viewer.kind" @close="viewer = null" @notify="notify" />
  </div>
</template>

<style scoped>
.gwrap { display: flex; flex-direction: column; height: 100%; }
.grid { flex: 1; min-height: 0; overflow: auto; font: 12px/24px Consolas, monospace; outline: none; user-select: none; }
.stats { flex: none; padding: 2px 10px; border-top: 1px solid var(--border); background: var(--panel); color: var(--muted); font: 12px/20px "Segoe UI", sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stats b { color: var(--text); font-weight: 600; }
.head { display: flex; position: sticky; top: 0; z-index: 3; background: var(--panel2); font-weight: 600; }
.body { position: relative; }
.row { display: flex; position: absolute; height: 24px; }
.head > div, .row > div { padding: 0 8px; box-sizing: border-box; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.head > div { position: relative; cursor: pointer; }
.head > div.fmt { text-decoration: underline dotted; text-underline-offset: 3px; }
.rn { position: sticky; left: 0; z-index: 2; background: var(--panel2); color: var(--muted); text-align: right; cursor: pointer; }
.head > .rn { z-index: 4; }
.rn.on, .head > div.on { background: var(--accent-bg); color: #fff; }
.sel { background: var(--accent-bg); }
.rz { position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
.rz:hover { background: var(--accent); }
.alt > div:not(.rn):not(.sel) { background: #ffffff06; }
.null { color: var(--muted); font-style: italic; }
</style>
