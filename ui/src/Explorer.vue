<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { execute } from './api'
import { getCatalog, invalidate } from './catalog'
import ContextMenu from './ContextMenu.vue'
import { loadTableDdl } from './ddl'
import type { MenuItem } from './menu'
import { alterFromCreate, fullName, scriptCreateTable, scriptDelete, scriptDrop, scriptExec, scriptFunctionCall, scriptInsert, scriptSelect, scriptUpdate } from './scriptgen'

type Kind = 'db' | 'folder' | 'table' | 'view' | 'proc' | 'func' | 'col'
interface N { label: string; kind: Kind; db: string; sub?: Kind; schema?: string; name?: string; open: boolean; loaded: boolean; children: N[] }

const props = defineProps<{ connected: boolean }>()
const emit = defineEmits<{
  open: [sql: string, db: string]; dbs: [names: string[]]; collapse: []
  dragmove: [x: number, y: number] // mientras se arrastra un nombre: el editor mueve el cursor para mostrar dónde caerá
  dragdrop: [text: string, x: number, y: number]
}>()

const TAB = '_explorer'
const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")
const roots = ref<N[]>([])
const err = ref('')
const filter = ref('')

// objeto → [FROM, WHERE] sobre las vistas de catálogo sys.*
const SRC: Record<string, [string, string]> = {
  table: ['sys.tables o', ''],
  view: ['sys.views o', ''],
  proc: ['sys.procedures o', ''],
  func: ['sys.objects o', "WHERE o.type IN ('FN','IF','TF')"],
}
const FOLDERS: [string, Kind][] = [['Tablas', 'table'], ['Vistas', 'view'], ['Procedimientos', 'proc'], ['Funciones', 'func']]
const TAG: Record<Kind, string> = { db: 'DB', folder: '', table: 'T', view: 'V', proc: 'P', func: 'ƒ', col: '·' }

const node = (p: Partial<N> & Pick<N, 'label' | 'kind' | 'db'>): N => ({ open: false, loaded: false, children: [], ...p })

async function rows(sql: string) {
  const [rs] = await execute(TAB, sql)
  return rs.rows.map(r => r.map(String))
}

async function load() {
  err.value = ''
  invalidate() // refrescar el explorador también relee el catálogo del autocompletado
  try {
    const names = (await rows('SELECT name FROM sys.databases ORDER BY name')).map(r => r[0])
    roots.value = names.map(name => node({ label: name, kind: 'db', db: name }))
    emit('dbs', names)
  } catch (e) { err.value = String(e) }
}

async function expand(n: N) {
  const { db } = n
  if (n.kind === 'db') {
    n.children = FOLDERS.map(([label, sub]) => node({ label, kind: 'folder', sub, db }))
  } else if (n.kind === 'folder') {
    const [from, where] = SRC[n.sub!]
    const r = await rows(`SELECT s.name, o.name FROM ${q(db)}.${from} JOIN ${q(db)}.sys.schemas s ON s.schema_id = o.schema_id ${where} ORDER BY 1, 2`)
    n.children = r.map(([s, o]) => node({ label: `${s}.${o}`, kind: n.sub!, db, schema: s, name: o, loaded: n.sub === 'proc' || n.sub === 'func' }))
  } else if (n.kind === 'table' || n.kind === 'view') {
    const full = `${q(db)}.${q(n.schema!)}.${q(n.name!)}`
    const r = await rows(
      `SELECT c.name, ty.name, c.max_length, c.is_nullable FROM ${q(db)}.sys.columns c JOIN ${q(db)}.sys.types ty ON ty.user_type_id = c.user_type_id WHERE c.object_id = OBJECT_ID(N'${lit(full)}') ORDER BY c.column_id`,
    )
    n.children = r.map(([c, t, len, nul]) =>
      node({ label: `${c} · ${t}${len !== '-1' && /char|binary/.test(t) ? `(${len})` : ''}${nul === 'true' || nul === '1' ? '' : ' not null'}`, kind: 'col', db, name: c, loaded: true }),
    )
  }
  n.loaded = true
}

const leaf = (n: N) => n.kind === 'col' || n.kind === 'proc' || n.kind === 'func'

async function toggle(n: N) {
  if (leaf(n)) return
  n.open = !n.open
  if (n.open && !n.loaded) {
    try { await expand(n) } catch (e) { err.value = String(e); n.open = false }
  }
}

async function activate(n: N) {
  const full = () => `${q(n.db)}.${q(n.schema!)}.${q(n.name!)}`
  try {
    if (n.kind === 'table' || n.kind === 'view') emit('open', `SELECT TOP 100 * FROM ${full()}`, n.db)
    else if (n.kind === 'proc' || n.kind === 'func') emit('open', await definition(n), n.db)
  } catch (e) { err.value = String(e) }
}

// ---------- "Script como…" (clic derecho) ----------

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Definición (CREATE…) de una vista, procedimiento o función, tal como la guarda SQL Server. */
async function definition(n: N): Promise<string> {
  const id = `${q(n.db)}.${q(n.schema!)}.${q(n.name!)}`
  const [rs] = await execute(TAB, `SELECT definition FROM ${q(n.db)}.sys.sql_modules WHERE object_id = OBJECT_ID(N'${lit(id)}')`)
  const def = rs?.rows[0]?.[0]
  if (def === null || def === undefined) throw new Error(`${n.schema}.${n.name} no tiene definición visible (objeto cifrado o sin permisos)`)
  return String(def)
}

async function catalogTable(n: N) {
  const t = (await getCatalog(n.db)).tables.find(x => eq(x.schema, n.schema!) && eq(x.name, n.name!))
  if (!t) throw new Error(`No se encontró ${n.schema}.${n.name} en el catálogo; actualiza el explorador (⟳)`)
  return t
}

async function catalogRoutine(n: N) {
  const r = (await getCatalog(n.db)).routines.find(x => eq(x.schema, n.schema!) && eq(x.name, n.name!))
  if (!r) throw new Error(`No se encontró ${n.schema}.${n.name} en el catálogo; actualiza el explorador (⟳)`)
  return r
}

/** Abre el script en una pestaña nueva de esa base; si falla, el error se muestra en el explorador. */
const scriptTo = (n: N, build: () => string | Promise<string>) => async () => {
  try {
    err.value = ''
    emit('open', await build(), n.db)
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  }
}

const SEP: MenuItem = { sep: true }

function menuFor(n: N): MenuItem[] {
  if (n.kind === 'db') return [{ label: 'Nueva consulta', action: () => emit('open', '', n.db) }, { label: 'Actualizar', action: load }]
  if (n.kind === 'col') return [{ label: 'Copiar nombre', action: () => void navigator.clipboard.writeText(n.name!) }]
  if (n.kind === 'folder') return []

  const name = fullName(n.schema!, n.name!)
  const copy: MenuItem = { label: 'Copiar nombre', action: () => void navigator.clipboard.writeText(name) }
  const create = { label: 'CREATE', action: scriptTo(n, () => (n.kind === 'table' ? loadTableDdl(n.db, n.schema!, n.name!).then(scriptCreateTable) : definition(n))) }
  const alter = { label: 'ALTER', action: scriptTo(n, async () => alterFromCreate(await definition(n))) }
  const drop = { label: 'DROP', action: scriptTo(n, () => scriptDrop(n.kind as 'table' | 'view' | 'proc' | 'func', n.schema!, n.name!)) }

  if (n.kind === 'table') {
    return [
      {
        label: 'Script como',
        children: [
          { label: 'SELECT (primeras 1000 filas)', action: scriptTo(n, async () => scriptSelect(await catalogTable(n), 1000)) },
          { label: 'SELECT', action: scriptTo(n, async () => scriptSelect(await catalogTable(n))) },
          { label: 'INSERT', action: scriptTo(n, async () => scriptInsert(await catalogTable(n))) },
          { label: 'UPDATE', action: scriptTo(n, async () => scriptUpdate(await catalogTable(n))) },
          { label: 'DELETE', action: scriptTo(n, async () => scriptDelete(await catalogTable(n))) },
          SEP,
          create,
          drop,
        ],
      },
      copy,
    ]
  }
  if (n.kind === 'view') {
    return [
      {
        label: 'Script como',
        children: [
          { label: 'SELECT (primeras 1000 filas)', action: scriptTo(n, async () => scriptSelect(await catalogTable(n), 1000)) },
          { label: 'SELECT', action: scriptTo(n, async () => scriptSelect(await catalogTable(n))) },
          SEP,
          create,
          alter,
          drop,
        ],
      },
      copy,
    ]
  }
  const call = n.kind === 'proc'
    ? { label: 'EXEC', action: scriptTo(n, async () => scriptExec(await catalogRoutine(n))) }
    : { label: 'SELECT (llamada)', action: scriptTo(n, async () => scriptFunctionCall(await catalogRoutine(n))) }
  return [{ label: 'Script como', children: [call, SEP, create, alter, drop] }, copy]
}

const menu = ref<{ x: number; y: number; items: MenuItem[] } | null>(null)
function onCtx(e: MouseEvent, n: N) {
  const items = menuFor(n)
  menu.value = items.length ? { x: e.clientX, y: e.clientY, items } : null
}
const closeMenu = () => (menu.value = null)
onMounted(() => window.addEventListener('mousedown', closeMenu))
onUnmounted(() => window.removeEventListener('mousedown', closeMenu))

// texto que se suelta en el editor al arrastrar un nodo
function dragText(n: N) {
  if (n.kind === 'db') return q(n.db)
  if (n.kind === 'col') return q(n.name!)
  if (n.kind === 'folder') return ''
  return `${q(n.schema!)}.${q(n.name!)}`
}
// Arrastre propio con el mouse (no el HTML5): el WebView debe dejar el drag-drop nativo activo para poder soltar archivos
// de Windows en la ventana, y con eso el arrastre HTML5 entre elementos de la página deja de funcionar.
const drag = ref<{ text: string; x: number; y: number } | null>(null)
let justDragged = false // el clic que sigue a soltar un arrastre no debe expandir ni abrir nada

function dragStart(e: MouseEvent, n: N) {
  const text = dragText(n)
  if (!text || e.button !== 0) return
  const [x0, y0] = [e.clientX, e.clientY]
  let moving = false
  const move = (ev: MouseEvent) => {
    if (!moving && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return // umbral: un clic con temblor no es un arrastre
    moving = true
    drag.value = { text, x: ev.clientX, y: ev.clientY }
    emit('dragmove', ev.clientX, ev.clientY)
  }
  const up = (ev: MouseEvent) => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    if (moving) {
      justDragged = true
      setTimeout(() => (justDragged = false))
      emit('dragdrop', text, ev.clientX, ev.clientY)
    }
    drag.value = null
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

const onNodeClick = (n: N) => { if (!justDragged) toggle(n) }
const onNodeDblClick = (n: N) => { if (!justDragged) activate(n) }

// filtro: un nodo se ve si coincide o si algún descendiente cargado coincide
// el texto se aplica con 150 ms de retraso para no recalcular el árbol en cada tecla
const f = ref('')
let ft: ReturnType<typeof setTimeout>
watch(filter, v => { clearTimeout(ft); ft = setTimeout(() => (f.value = v.trim().toLowerCase()), 150) })
const lc = new WeakMap<N, string>() // etiquetas en minúsculas, calculadas una vez
const hit = (n: N) => {
  let s = lc.get(n)
  if (s === undefined) lc.set(n, (s = n.label.toLowerCase()))
  return s.includes(f.value)
}
const vis = (n: N): boolean => hit(n) || n.children.some(vis)

const flat = computed(() => {
  const out: { n: N; d: number }[] = []
  const walk = (l: N[], d: number, parentHit: boolean) =>
    l.forEach(n => {
      if (f.value && !parentHit && !vis(n)) return
      out.push({ n, d })
      const auto = !!f.value && !hit(n) && n.children.some(vis) // abre solo los ancestros de coincidencias
      if (n.open || auto) walk(n.children, d + 1, !!f.value && hit(n))
    })
  walk(roots.value, 0, !f.value)
  return out
})

// con filtro activo, carga los objetos de las bases abiertas para poder buscar en ellos
// ponytail: solo busca en bases abiertas y objetos cargados; las columnas solo de tablas ya expandidas.
let timer: ReturnType<typeof setTimeout>
watch(f, v => {
  clearTimeout(timer)
  if (!v) return
  timer = setTimeout(async () => {
    try {
      for (const db of roots.value.filter(d => d.open)) {
        if (!db.loaded) await expand(db)
        for (const fo of db.children) if (!fo.loaded) await expand(fo)
      }
    } catch (e) { err.value = String(e) }
  }, 300)
})

// ventana visible de la lista
const RH = 22
const list = ref<HTMLElement>()
const top = ref(0), h = ref(600)
const view = computed(() => {
  const start = Math.max(0, Math.floor(top.value / RH) - 10)
  const end = Math.min(flat.value.length, start + Math.ceil(h.value / RH) + 20)
  return flat.value.slice(start, end).map((r, k) => ({ ...r, i: start + k }))
})
function sync() {
  if (!list.value) return
  top.value = list.value.scrollTop
  h.value = list.value.clientHeight
}
let ro: ResizeObserver | undefined
onMounted(() => { sync(); ro = new ResizeObserver(sync); list.value && ro.observe(list.value) })
onUnmounted(() => ro?.disconnect())

watch(() => props.connected, c => c && load(), { immediate: true })
</script>

<template>
  <div class="tree">
    <div class="bar">
      <span class="title">Explorador de objetos</span>
      <button class="ghost" title="Actualizar" @click="load">⟳</button>
      <button class="ghost" title="Contraer panel" @click="emit('collapse')">«</button>
    </div>
    <div class="search">
      <input v-model="filter" class="filter" placeholder="Filtrar (bases abiertas)…" @keydown.esc="filter = ''" />
    </div>
    <div ref="list" class="list" @scroll="sync">
      <div v-if="err" class="err">{{ err }}</div>
      <div v-if="f && !flat.length" class="empty">Sin coincidencias</div>
      <!-- virtualizado: una base con miles de objetos solo dibuja las filas visibles -->
      <div class="spacer" :style="{ height: flat.length * RH + 'px' }">
        <div
          v-for="r in view"
          :key="r.i"
          class="node"
          :title="r.n.label"
          :style="{ top: r.i * RH + 'px', paddingLeft: 8 + r.d * 14 + 'px' }"
          @mousedown="dragStart($event, r.n)"
          @click="onNodeClick(r.n)"
          @dblclick="onNodeDblClick(r.n)"
          @contextmenu.prevent="onCtx($event, r.n)"
        >
          <span class="arrow">{{ leaf(r.n) ? '' : r.n.open || (f && r.n.children.some(vis) && !hit(r.n)) ? '▾' : '▸' }}</span>
          <span v-if="TAG[r.n.kind]" :class="['tag', r.n.kind]">{{ TAG[r.n.kind] }}</span>{{ r.n.label }}
        </div>
      </div>
    </div>
    <ContextMenu v-if="menu" :x="menu.x" :y="menu.y" :items="menu.items" @close="closeMenu" />
    <!-- lo que se está arrastrando, siguiendo al mouse -->
    <div v-if="drag" class="dragghost" :style="{ left: drag.x + 14 + 'px', top: drag.y + 10 + 'px' }">{{ drag.text }}</div>
  </div>
</template>

<style scoped>
/* cabecera y filtro fijos; solo la lista hace scroll (evita solapes con sticky) */
.tree { display: flex; flex-direction: column; height: 100%; font-size: 13px; }
.bar { flex: none; display: flex; align-items: center; gap: 2px; height: 34px; padding: 0 6px 0 10px; background: var(--panel2); border-bottom: 1px solid var(--border); }
.title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; }
.bar button { flex: none; padding: 2px 8px; }
.search { flex: none; padding: 8px; border-bottom: 1px solid var(--border); }
.filter { display: block; width: 100%; }
.list { flex: 1; min-height: 0; overflow: auto; user-select: none; }
.dragghost { position: fixed; z-index: 90; max-width: 360px; padding: 2px 8px; overflow: hidden; border: 1px solid var(--accent); border-radius: 4px; background: var(--accent-bg); font: 12px Consolas, monospace; white-space: nowrap; text-overflow: ellipsis; pointer-events: none; }
.spacer { position: relative; min-width: 100%; }
.node { position: absolute; left: 0; right: 0; height: 22px; line-height: 22px; cursor: pointer; padding: 0 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.node:hover { background: var(--hover); }
.arrow { display: inline-block; width: 14px; }
.tag { display: inline-block; min-width: 16px; margin-right: 4px; font-size: 10px; text-align: center; color: #9cdcfe; }
.tag.proc, .tag.func { color: #dcdcaa; }
.tag.view { color: #c586c0; }
.err { color: var(--danger); padding: 8px; }
.empty { color: var(--muted); padding: 8px; }
</style>
