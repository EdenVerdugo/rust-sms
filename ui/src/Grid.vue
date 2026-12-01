<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { DataSet, Value } from './api'

const props = defineProps<{ rs: DataSet }>()
const RH = 24, W = 160, RN = 48 // alto de fila fijo (permite virtualizar), ancho por defecto, ancho del número de fila
const top = ref(0), h = ref(400)
const box = ref<HTMLElement>()
const ws = ref<number[]>([]) // ancho por columna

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

watch(() => props.rs, rs => { ws.value = rs.columns.map(() => W); ranges.value = []; gesture = null }, { immediate: true })

const first = computed(() => Math.floor(top.value / RH))
const from = computed(() => Math.max(0, first.value - 8)) // filas extra arriba y abajo: el scroll rápido no deja huecos
const slice = computed(() => (props.rs.n, props.rs.rows.slice(from.value, first.value + Math.ceil(h.value / RH) + 8))) // lee n: rows no es reactivo
const width = computed(() => RN + ws.value.reduce((a, b) => a + b, 0) + 'px')

const show = (v: Value) =>
  v === null ? 'NULL' : String(v)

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

// menú contextual: si el elemento pulsado no está seleccionado, pasa a ser la selección
const menu = ref<{ x: number; y: number } | null>(null)
function ctx(e: MouseEvent, mode: Mode, r: number, c: number) {
  const on = mode === 'row' ? rowOn(r) : mode === 'col' ? colOn(c) : inSel(r, c)
  if (!on) {
    anchor = { r: mode === 'col' ? 0 : r, c: mode === 'row' ? 0 : c }
    ranges.value = [rect(mode, r, c)]
  }
  box.value?.focus()
  menu.value = { x: e.clientX, y: e.clientY }
}
const closeMenu = () => (menu.value = null)
onMounted(() => window.addEventListener('mousedown', closeMenu))
onUnmounted(() => window.removeEventListener('mousedown', closeMenu))
function run(f: () => void) {
  f()
  closeMenu()
}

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
  const rs = new Set<number>(), cs = new Set<number>()
  for (const g of ranges.value) {
    for (let r = g.r0; r <= g.r1; r++) rs.add(r)
    for (let c = g.c0; c <= g.c1; c++) cs.add(c)
  }
  const R = [...rs].sort((a, b) => a - b), C = [...cs].sort((a, b) => a - b)
  const lines = R.map(r => C.map(c => (inSel(r, c) ? show(props.rs.rows[r][c]) : '')).join('\t'))
  if (withHead) lines.unshift(C.map(c => props.rs.columns[c]).join('\t'))
  writeClip(lines.join('\n'))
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
  const len = Math.max(props.rs.columns[i].length, ...props.rs.rows.slice(0, 200).map(r => show(r[i]).length))
  ws.value[i] = Math.min(600, Math.max(40, len * 7.5 + 20))
}
</script>

<template>
  <div ref="box" class="grid" tabindex="0" @scroll="sync(); closeMenu()" @keydown="key" @contextmenu.prevent>
    <div v-if="menu" class="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @mousedown.stop>
      <div @click="run(() => copy(false))">Copiar <kbd>Ctrl+C</kbd></div>
      <div @click="run(() => copy(true))">Copiar con encabezados <kbd>Ctrl+Shift+C</kbd></div>
      <hr />
      <div @click="run(selectAll)">Seleccionar todo <kbd>Ctrl+A</kbd></div>
    </div>
    <div class="head" :style="{ width }">
      <div class="rn" :class="{ on: allOn }" :style="{ width: RN + 'px' }" title="Seleccionar todo (Ctrl+A)" @mousedown.prevent="selectAll" @contextmenu.prevent="ctx($event, 'cell', 0, 0)" />
      <div
        v-for="(c, i) in rs.columns"
        :key="i"
        :class="{ on: colOn(i) }"
        :style="{ width: ws[i] + 'px' }"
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
        >{{ show(v) }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.grid { overflow: auto; height: 100%; font: 12px/24px Consolas, monospace; outline: none; user-select: none; }
.head { display: flex; position: sticky; top: 0; z-index: 3; background: var(--panel2); font-weight: 600; }
.body { position: relative; }
.row { display: flex; position: absolute; height: 24px; }
.head > div, .row > div { padding: 0 8px; box-sizing: border-box; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.head > div { position: relative; cursor: pointer; }
.rn { position: sticky; left: 0; z-index: 2; background: var(--panel2); color: var(--muted); text-align: right; cursor: pointer; }
.head > .rn { z-index: 4; }
.rn.on, .head > div.on { background: var(--accent-bg); color: #fff; }
.sel { background: var(--accent-bg); }
.rz { position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
.rz:hover { background: var(--accent); }
.alt > div:not(.rn):not(.sel) { background: #ffffff06; }
.null { color: var(--muted); font-style: italic; }
.menu { position: fixed; z-index: 10; min-width: 240px; padding: 4px 0; background: var(--panel2); border: 1px solid var(--border); box-shadow: 0 2px 8px #000a; font: 13px 'Segoe UI', sans-serif; line-height: 1.4; }
.menu div { display: flex; justify-content: space-between; gap: 24px; padding: 4px 16px; cursor: pointer; }
.menu div:hover { background: var(--accent-bg); }
.menu kbd { color: var(--muted); font: inherit; }
.menu hr { margin: 4px 0; border: 0; border-top: 1px solid var(--border); }
</style>
