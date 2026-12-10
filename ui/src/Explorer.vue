<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { execute } from './api'
import { getCatalog, invalidate } from './catalog'
import BackupDialog from './BackupDialog.vue'
import ContextMenu from './ContextMenu.vue'
import { loadDefinition, loadTableDdl } from './ddl'
import ObjectSearch from './ObjectSearch.vue'
import PromptDialog from './PromptDialog.vue'
import type { MenuItem } from './menu'
import { alterFromCreate, fullName, scriptCreateTable, scriptDelete, scriptDrop, scriptExec, scriptFunctionCall, scriptInsert, scriptSelect, scriptUpdate } from './scriptgen'

// sec = sección de una tabla (Índices, Restricciones, Triggers); meta = un elemento de esa sección
type Kind = 'db' | 'folder' | 'table' | 'view' | 'proc' | 'func' | 'col' | 'sec' | 'meta'
interface N { label: string; kind: Kind; db: string; sub?: Kind; schema?: string; name?: string; open: boolean; loaded: boolean; children: N[]; filter?: string; trigger?: boolean; table?: string }

// `profile`: servidor de este explorador (vacío = el activo). Con varios servidores hay un explorador por cada uno.
const props = defineProps<{ connected: boolean; connKey: string; profile?: string; prod?: boolean; server?: string }>()
const pf = props.profile || undefined
const emit = defineEmits<{
  open: [sql: string, db: string]; dbs: [names: string[]]; collapse: []; compare: [db: string]; copyDb: [db: string]; compareData: [db: string, table: string]
  exportTable: [sql: string, db: string, name: string]
  dragmove: [x: number, y: number] // mientras se arrastra un nombre: el editor mueve el cursor para mostrar dónde caerá
  dragdrop: [text: string, x: number, y: number]
}>()

const TAB = '_explorer' + (props.profile ? '::' + props.profile : '')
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
const TAG: Record<Kind, string> = { db: 'DB', folder: '', table: 'T', view: 'V', proc: 'P', func: 'ƒ', col: '·', sec: '', meta: '·' }

const node = (p: Partial<N> & Pick<N, 'label' | 'kind' | 'db'>): N => ({ open: false, loaded: false, children: [], ...p })

const str = (rs: { rows: unknown[][] } | undefined) => (rs?.rows ?? []).map(r => r.map(String))
async function rows(sql: string) {
  const [rs] = await execute(TAB, sql, undefined, undefined, pf)
  return str(rs)
}

// ---------- estado del árbol por conexión: qué está abierto y los filtros de cada carpeta ----------
// claves: "base" para una base y "base|sub" para una carpeta (sub = table, view, proc, func)
interface Saved { open: string[]; filters: Record<string, string> }
const stateKey = () => 'explorer:' + props.connKey
let saved: Saved = { open: [], filters: {} }
function readSaved(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(stateKey()) ?? 'null')
    return v && Array.isArray(v.open) && v.filters ? v : { open: [], filters: {} }
  } catch { return { open: [], filters: {} } }
}
const nodeKey = (n: N) => (n.kind === 'db' ? n.db : `${n.db}|${n.sub}`)
function persist() {
  const open: string[] = [], filters: Record<string, string> = {}
  for (const d of roots.value) {
    if (d.open) open.push(nodeKey(d))
    for (const fo of d.children) {
      if (fo.open) open.push(nodeKey(fo))
      if (fo.filter) filters[nodeKey(fo)] = fo.filter
    }
  }
  // lo guardado de bases que no se han recargado (cerradas en esta sesión) se conserva
  const live = new Set(roots.value.map(d => d.db))
  for (const k of saved.open) if (!live.has(k.split('|')[0])) open.push(k)
  for (const [k, v] of Object.entries(saved.filters)) if (!live.has(k.split('|')[0])) filters[k] = v
  saved = { open, filters }
  try { localStorage.setItem(stateKey(), JSON.stringify(saved)) } catch { /* sin almacenamiento: no es grave */ }
}

async function load() {
  err.value = ''
  invalidate(undefined, pf) // refrescar el explorador también relee el catálogo del autocompletado
  try {
    const names = (await rows('SELECT name FROM sys.databases ORDER BY name')).map(r => r[0])
    roots.value = names.map(name => node({ label: name, kind: 'db', db: name }))
    emit('dbs', names)
    saved = readSaved()
    await restore()
  } catch (e) { err.value = String(e) }
}

/** Vuelve a abrir las bases y carpetas que estaban abiertas la última vez en esta conexión. */
async function restore() {
  const open = new Set(saved.open)
  for (const d of roots.value) {
    if (!open.has(d.db)) continue
    try {
      await expand(d)
      d.open = true
      for (const fo of d.children) {
        if (!open.has(nodeKey(fo))) continue
        await expand(fo)
        fo.open = true
      }
    } catch { /* una base que ya no se puede leer se queda cerrada */ }
  }
}

// ---------- filtro por carpeta (clic derecho en Tablas, Vistas…) ----------
const kids = (n: N) => {
  const f = n.kind === 'folder' && n.filter ? n.filter.toLowerCase() : ''
  return f ? n.children.filter(c => c.label.toLowerCase().includes(f)) : n.children
}
const shown = (n: N) => (n.kind === 'folder' && n.loaded ? ` (${n.filter ? kids(n).length + ' / ' : ''}${n.children.length})` : n.kind === 'sec' ? ` (${n.children.length})` : '')
const prompt = ref<{ n: N } | null>(null)
async function openFilter(n: N) {
  if (!n.loaded) { try { await expand(n) } catch (e) { err.value = String(e); return } }
  prompt.value = { n }
}
function setFilter(n: N, v: string) {
  n.filter = v || undefined
  if (v) n.open = true
  prompt.value = null
  persist()
}

// ---------- búsqueda en objetos ----------
// ---------- renombrar objetos (sp_rename) ----------
const renaming = ref<N | null>(null)
async function doRename(n: N, to: string) {
  renaming.value = null
  if (!to || to === n.name) return
  if (/[.[\]'"]/.test(to) || to !== to.trim()) { err.value = 'El nombre nuevo no puede llevar puntos, corchetes ni comillas.'; return }
  try {
    err.value = ''
    const old = `${q(n.schema!)}.${q(n.name!)}`
    await execute(TAB, `USE ${q(n.db)}; EXEC sp_rename N'${lit(old)}', N'${lit(to)}', N'OBJECT'`, undefined, undefined, pf)
    n.name = to
    n.label = `${n.schema}.${to}`
    invalidate(n.db, pf) // el autocompletado debe ver el nombre nuevo
  } catch (e) { err.value = String(e) }
}

const NO_NAME = /[.[\]'"]/
const renamingCol = ref<N | null>(null)
async function doRenameCol(n: N, to: string) {
  renamingCol.value = null
  if (!to || to === n.name) return
  if (NO_NAME.test(to) || to !== to.trim()) { err.value = 'El nombre nuevo no puede llevar puntos, corchetes ni comillas.'; return }
  try {
    err.value = ''
    await execute(TAB, `USE ${q(n.db)}; EXEC sp_rename N'${lit(`${q(n.schema!)}.${q(n.table!)}.${q(n.name!)}`)}', N'${lit(to)}', N'COLUMN'`, undefined, undefined, pf)
    n.label = to + n.label.slice(n.name!.length)
    n.name = to
    invalidate(n.db, pf)
  } catch (e) { err.value = String(e) }
}

const backup = ref<{ mode: 'backup' | 'restore'; db: string } | null>(null)
const renamingDb = ref<N | null>(null)
async function doRenameDb(n: N, to: string) {
  renamingDb.value = null
  if (!to || to === n.db) return
  if (/[\]'"]/.test(to) || to !== to.trim()) { err.value = 'El nombre nuevo no puede llevar corchetes ni comillas.'; return }
  try {
    err.value = ''
    await execute(TAB, `USE master; ALTER DATABASE ${q(n.db)} MODIFY NAME = ${q(to)}`, undefined, undefined, pf)
    await load() // el nombre es la llave de todo el árbol: se relee
  } catch (e) { err.value = String(e) }
}

const searching = ref<{ db: string } | null>(null)
const dbNames = computed(() => roots.value.map(d => d.db))

/** Elementos de una tabla o vista: columnas, y las secciones Índices, Restricciones y Triggers cuando las tiene. Una sola ronda. */
async function tableChildren(n: N): Promise<N[]> {
  const { db } = n
  const full = `${q(db)}.${q(n.schema!)}.${q(n.name!)}`
  const oid = `OBJECT_ID(N'${lit(full)}')`
  const sql = `
SELECT c.name, ty.name, c.max_length, c.is_nullable FROM ${q(db)}.sys.columns c JOIN ${q(db)}.sys.types ty ON ty.user_type_id = c.user_type_id WHERE c.object_id = ${oid} ORDER BY c.column_id;
SELECT i.name, i.type_desc, i.is_unique, i.is_primary_key, i.is_unique_constraint,
  STUFF((SELECT ', ' + c.name + CASE WHEN ic.is_descending_key = 1 THEN ' DESC' ELSE '' END FROM ${q(db)}.sys.index_columns ic JOIN ${q(db)}.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 ORDER BY ic.key_ordinal FOR XML PATH('')), 1, 2, '')
FROM ${q(db)}.sys.indexes i WHERE i.object_id = ${oid} AND i.type > 0 ORDER BY i.index_id;
SELECT fk.name, rs.name + '.' + ro.name,
  STUFF((SELECT ', ' + c.name FROM ${q(db)}.sys.foreign_key_columns fc JOIN ${q(db)}.sys.columns c ON c.object_id = fc.parent_object_id AND c.column_id = fc.parent_column_id WHERE fc.constraint_object_id = fk.object_id ORDER BY fc.constraint_column_id FOR XML PATH('')), 1, 2, '')
FROM ${q(db)}.sys.foreign_keys fk JOIN ${q(db)}.sys.objects ro ON ro.object_id = fk.referenced_object_id JOIN ${q(db)}.sys.schemas rs ON rs.schema_id = ro.schema_id WHERE fk.parent_object_id = ${oid} ORDER BY fk.name;
SELECT name, definition FROM ${q(db)}.sys.check_constraints WHERE parent_object_id = ${oid} ORDER BY name;
SELECT name, is_disabled FROM ${q(db)}.sys.triggers WHERE parent_id = ${oid} ORDER BY name`
  const [cols, idx, fks, chk, trg] = (await execute(TAB, sql, undefined, undefined, pf)).map(str)
  const out = cols.map(([c, t, len, nul]) =>
    node({ label: `${c} · ${t}${len !== '-1' && /char|binary/.test(t) ? `(${len})` : ''}${nul === 'true' || nul === '1' ? '' : ' not null'}`, kind: 'col', db, name: c, loaded: true, ...(n.kind === 'table' ? { schema: n.schema, table: n.name } : {}) }),
  )
  const meta = (label: string, name: string, extra: Partial<N> = {}) => node({ label, kind: 'meta', db, name, loaded: true, ...extra })
  const sec = (label: string, children: N[]) => { if (children.length) out.push(node({ label, kind: 'sec', db, loaded: true, children })) }
  const flag = (v: string) => v === 'true' || v === '1'
  sec('Índices', idx.map(([name, type, uniq, pk, uq, colsTxt]) =>
    meta(`${name} · ${type.toLowerCase()}${flag(pk) ? ' · PK' : flag(uq) ? ' · UQ' : flag(uniq) ? ' · único' : ''} · (${colsTxt})`, name)))
  sec('Restricciones', [
    ...fks.map(([name, ref, colsTxt]) => meta(`${name} · FK (${colsTxt}) → ${ref}`, name)),
    ...chk.map(([name, def]) => meta(`${name} · CHECK ${def}`, name)),
  ])
  sec('Triggers', trg.map(([name, off]) => meta(`${name}${flag(off) ? ' (deshabilitado)' : ''}`, name, { schema: n.schema, trigger: true })))
  return out
}

async function expand(n: N) {
  const { db } = n
  if (n.kind === 'db') {
    n.children = FOLDERS.map(([label, sub]) => node({ label, kind: 'folder', sub, db, filter: saved.filters[`${db}|${sub}`] }))
  } else if (n.kind === 'folder') {
    const [from, where] = SRC[n.sub!]
    const r = await rows(`SELECT s.name, o.name FROM ${q(db)}.${from} JOIN ${q(db)}.sys.schemas s ON s.schema_id = o.schema_id ${where} ORDER BY 1, 2`)
    n.children = r.map(([s, o]) => node({ label: `${s}.${o}`, kind: n.sub!, db, schema: s, name: o, loaded: n.sub === 'proc' || n.sub === 'func' }))
  } else if (n.kind === 'table' || n.kind === 'view') {
    n.children = await tableChildren(n)
  }
  n.loaded = true
}

const leaf = (n: N) => n.kind === 'col' || n.kind === 'meta' || n.kind === 'proc' || n.kind === 'func'

async function toggle(n: N) {
  if (leaf(n)) return
  n.open = !n.open
  if (n.open && !n.loaded) {
    try { await expand(n) } catch (e) { err.value = String(e); n.open = false }
  }
  if (n.kind === 'db' || n.kind === 'folder') persist()
}

async function activate(n: N) {
  const full = () => `${q(n.db)}.${q(n.schema!)}.${q(n.name!)}`
  try {
    if (n.kind === 'table' || n.kind === 'view') emit('open', `SELECT TOP 100 * FROM ${full()}`, n.db)
    else if (n.kind === 'proc' || n.kind === 'func' || (n.kind === 'meta' && n.trigger)) emit('open', await definition(n), n.db)
  } catch (e) { err.value = String(e) }
}

// ---------- "Script como…" (clic derecho) ----------

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Definición (CREATE…) de una vista, procedimiento o función, tal como la guarda SQL Server. */
const definition = (n: N) => loadDefinition(n.db, n.schema!, n.name!, TAB, pf)

async function catalogTable(n: N) {
  const t = (await getCatalog(n.db, pf)).tables.find(x => eq(x.schema, n.schema!) && eq(x.name, n.name!))
  if (!t) throw new Error(`No se encontró ${n.schema}.${n.name} en el catálogo; actualiza el explorador (⟳)`)
  return t
}

async function catalogRoutine(n: N) {
  const r = (await getCatalog(n.db, pf)).routines.find(x => eq(x.schema, n.schema!) && eq(x.name, n.name!))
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
  if (n.kind === 'db') return [{ label: 'Nueva consulta', action: () => emit('open', '', n.db) }, { label: 'Buscar en objetos…', action: () => (searching.value = { db: n.db }) }, { label: 'Renombrar…', action: () => (renamingDb.value = n) }, { label: 'Respaldar…', action: () => (backup.value = { mode: 'backup', db: n.db }) }, { label: 'Restaurar desde .bak…', action: () => (backup.value = { mode: 'restore', db: n.db }) }, { label: 'Copiar a otra conexión…', action: () => emit('copyDb', n.db) }, { label: 'Comparar esquema con…', action: () => emit('compare', n.db) }, { label: 'Actualizar', action: load }]
  if (n.kind === 'meta' && n.trigger) return [{ label: 'Ver definición', action: () => void activate(n) }, { label: 'Copiar nombre', action: () => void navigator.clipboard.writeText(n.name!) }]
  if (n.kind === 'col' && n.table) return [{ label: 'Renombrar…', action: () => (renamingCol.value = n) }, { label: 'Copiar nombre', action: () => void navigator.clipboard.writeText(n.name!) }]
  if (n.kind === 'col' || n.kind === 'meta') return [{ label: 'Copiar nombre', action: () => void navigator.clipboard.writeText(n.name!) }]
  if (n.kind === 'sec') return []
  if (n.kind === 'folder') {
    return [
      { label: 'Filtrar…', action: () => void openFilter(n) },
      ...(n.filter ? [{ label: 'Quitar filtro', action: () => setFilter(n, '') }] : []),
    ]
  }

  const name = fullName(n.schema!, n.name!)
  // abre en una pestaña el código de la rutina o vista, o el CREATE TABLE reconstruido
  const view: MenuItem = { label: 'Ver definición', action: scriptTo(n, () => (n.kind === 'table' ? loadTableDdl(n.db, n.schema!, n.name!, pf).then(scriptCreateTable) : definition(n))) }
  const top: MenuItem = { label: 'Seleccionar primeras 100 filas', action: () => void activate(n) }
  const rename: MenuItem = { label: 'Renombrar…', action: () => (renaming.value = n) }
  const copy: MenuItem = { label: 'Copiar nombre', action: () => void navigator.clipboard.writeText(name) }
  const create = { label: 'CREATE', action: scriptTo(n, () => (n.kind === 'table' ? loadTableDdl(n.db, n.schema!, n.name!, pf).then(scriptCreateTable) : definition(n))) }
  const alter = { label: 'ALTER', action: scriptTo(n, async () => alterFromCreate(await definition(n))) }
  const drop = { label: 'DROP', action: scriptTo(n, () => scriptDrop(n.kind as 'table' | 'view' | 'proc' | 'func', n.schema!, n.name!)) }

  if (n.kind === 'table') {
    return [
      view,
      top,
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
      rename,
      { label: 'Comparar datos con…', action: () => emit('compareData', n.db, `${n.schema}.${n.name}`) },
      { label: 'Exportar a archivo…', action: () => emit('exportTable', `SELECT * FROM ${name}`, n.db, n.name!) },
      copy,
    ]
  }
  if (n.kind === 'view') {
    return [
      view,
      top,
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
      rename,
      copy,
    ]
  }
  const call = n.kind === 'proc'
    ? { label: 'EXEC', action: scriptTo(n, async () => scriptExec(await catalogRoutine(n))) }
    : { label: 'SELECT (llamada)', action: scriptTo(n, async () => scriptFunctionCall(await catalogRoutine(n))) }
  return [view, { label: 'Script como', children: [call, SEP, create, alter, drop] }, rename, copy]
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
  if (n.kind === 'folder' || n.kind === 'sec') return ''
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
const vis = (n: N): boolean => hit(n) || kids(n).some(vis)

// bases de sistema agrupadas en un nodo plegable (cerrado por defecto) al final de la lista
const SYSTEM = ['master', 'model', 'msdb', 'tempdb']
const sysGroup = reactive(node({ label: 'Bases de sistema', kind: 'sec', db: '', loaded: true, open: localStorage.getItem('explorer:sysopen') === '1' }))
watch(() => sysGroup.open, v => { try { localStorage.setItem('explorer:sysopen', v ? '1' : '0') } catch { /* sin almacenamiento */ } })
const isSys = (n: N) => SYSTEM.includes(n.db.toLowerCase())

const flat = computed(() => {
  const out: { n: N; d: number }[] = []
  const walk = (l: N[], d: number, parentHit: boolean) =>
    l.forEach(n => {
      if (f.value && !parentHit && !vis(n)) return
      out.push({ n, d })
      const auto = !!f.value && !hit(n) && kids(n).some(vis) // abre solo los ancestros de coincidencias
      if (n.open || auto) walk(kids(n), d + 1, !!f.value && hit(n))
    })
  walk(roots.value.filter(d => !isSys(d)), 0, !f.value)
  const sys = roots.value.filter(isSys)
  sysGroup.children = sys
  if (sys.length && (!f.value || sys.some(vis))) {
    out.push({ n: sysGroup, d: 0 })
    if (sysGroup.open || f.value) walk(sys, 1, !f.value)
  }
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
defineExpose({ openSearch: () => roots.value.length && (searching.value = { db: roots.value.find(d => d.open)?.db ?? roots.value[0].db }) })
</script>

<template>
  <div class="tree">
    <div class="bar">
      <span class="title">Explorador de objetos</span>
      <button class="ghost ico" title="Buscar en objetos: nombre, columnas o dentro de las definiciones (Ctrl+Shift+F)" aria-label="Buscar en objetos" :disabled="!roots.length" @click="searching = { db: roots.find(d => d.open)?.db ?? roots[0].db }">
        <svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21" /></svg>
      </button>
      <button class="ghost ico" title="Actualizar" aria-label="Actualizar" @click="load">
        <svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.6-5.9" /><path d="M20 4v5h-5" /></svg>
      </button>
      <button class="ghost ico" title="Ocultar el explorador" aria-label="Ocultar el explorador" @click="emit('collapse')">
        <svg viewBox="0 0 24 24"><path d="M13 6l-6 6 6 6" /><path d="M20 6l-6 6 6 6" /></svg>
      </button>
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
          <span class="arrow">{{ leaf(r.n) ? '' : r.n.open || (f && kids(r.n).some(vis) && !hit(r.n)) ? '▾' : '▸' }}</span>
          <span v-if="TAG[r.n.kind]" :class="['tag', r.n.kind]">{{ TAG[r.n.kind] }}</span>{{ r.n.label }}<span v-if="shown(r.n)" class="cnt">{{ shown(r.n) }}</span><span v-if="r.n.filter" class="fil" title="Carpeta filtrada">filtro: {{ r.n.filter }}</span>
        </div>
      </div>
    </div>
    <PromptDialog v-if="prompt" :title="`Filtrar «${prompt.n.label}»`" label="El nombre contiene (vacío quita el filtro)" :value="prompt.n.filter ?? ''" @submit="v => setFilter(prompt!.n, v)" @cancel="prompt = null" />
    <PromptDialog v-if="renamingCol" :title="`Renombrar columna «${renamingCol.name}»`" label="Nombre nuevo" :value="renamingCol.name ?? ''" ok="Renombrar" note="Usa sp_rename. Vistas, rutinas y aplicaciones que usen el nombre anterior dejarán de funcionar hasta que las corrijas." @submit="v => doRenameCol(renamingCol!, v)" @cancel="renamingCol = null" />
    <PromptDialog v-if="renamingDb" :title="`Renombrar base «${renamingDb.db}»`" label="Nombre nuevo" :value="renamingDb.db" ok="Renombrar" note="ALTER DATABASE … MODIFY NAME. Falla si hay otras conexiones usando la base. Los archivos físicos conservan su nombre." @submit="v => doRenameDb(renamingDb!, v)" @cancel="renamingDb = null" />
    <PromptDialog v-if="renaming" :title="`Renombrar «${renaming.label}»`" label="Nombre nuevo (sin esquema)" :value="renaming.name ?? ''" ok="Renombrar" note="Usa sp_rename. El texto de la definición (CREATE) no se actualiza solo: si otras rutinas, vistas o aplicaciones usan el nombre anterior, dejarán de funcionar hasta que las corrijas." @submit="v => doRename(renaming!, v)" @cancel="renaming = null" />
    <BackupDialog v-if="backup" :mode="backup.mode" :db="backup.db" :server="server ?? ''" :profile="profile" :prod="!!prod" @close="backup = null" @done="load" />
    <ObjectSearch v-if="searching" :dbs="dbNames" :db="searching.db" :profile="profile" @close="searching = null" @open="(sql, db) => { searching = null; emit('open', sql, db) }" />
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
.ico { display: grid; place-items: center; width: 30px; height: 28px; padding: 0 !important; }
.ico svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.search { flex: none; padding: 8px; border-bottom: 1px solid var(--border); }
.filter { display: block; width: 100%; }
.list { flex: 1; min-height: 0; overflow: auto; user-select: none; }
.dragghost { position: fixed; z-index: 90; max-width: 360px; padding: 2px 8px; overflow: hidden; border: 1px solid var(--accent); border-radius: 4px; background: var(--accent-bg); font: 12px Consolas, monospace; white-space: nowrap; text-overflow: ellipsis; pointer-events: none; }
.spacer { position: relative; min-width: 100%; }
.node { position: absolute; left: 0; right: 0; height: 22px; line-height: 22px; cursor: pointer; padding: 0 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.node:hover { background: var(--hover); }
.arrow { display: inline-block; width: 14px; }
.tag { display: inline-block; min-width: 16px; margin-right: 4px; font-size: 10px; text-align: center; color: var(--tag-a); }
.tag.proc, .tag.func { color: var(--tag-b); }
.tag.view { color: var(--tag-c); }
.cnt { margin-left: 6px; color: var(--muted); }
.fil { margin-left: 8px; padding: 0 6px; border-radius: 8px; background: var(--accent-bg); color: var(--accent); font-size: 11px; }
.tag.sec { display: none; }
.err { color: var(--danger); padding: 8px; }
.empty { color: var(--muted); padding: 8px; }
</style>
