<script setup lang="ts">
import { computed, markRaw, onMounted, ref, watch } from 'vue'
import { monaco } from './monaco'
import { cancel, closeTab, disconnect, execute, run as runQuery, type DataSet, type Ev, type Profile } from './api'
import Connections from './Connections.vue'
import Explorer from './Explorer.vue'
import Grid from './Grid.vue'
import Options from './Options.vue'
import { getCatalog, invalidate } from './catalog'
import { exportSet, type Format } from './export'
import { settings } from './settings'
import { registerSqlProviders, registerTabExpand } from './sqlProviders'

const MAX_MSGS = 5000 // un bucle con PRINT no debe llenar la memoria ni la pantalla
// db = base elegida; applied = base en la que está realmente la conexión de la pestaña
interface Msg { text: string; error?: boolean; warn?: boolean }
interface Tab {
  id: string; title: string
  sets: DataSet[]; sel: number // result sets y el que se muestra
  msgs: Msg[]; view: 'grid' | 'msgs' // mensajes del servidor (PRINT, errores, filas afectadas)
  running: boolean; msg: string; err: boolean // msg = resumen para la barra de estado
  db: string; applied: string
  lastSql: string // última consulta ejecutada (de ahí sale la tabla de origen del resultado)
  lang: string // 'sql' o el lenguaje de un texto generado (json, xml, csharp…): solo las pestañas SQL se ejecutan
}
const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'

const showOptions = ref(false)
const profile = ref<Profile | null>(null)
const connected = computed(() => !!profile.value)
const dbs = ref<string[]>([])
const tabs = ref<Tab[]>([])
const active = ref('')
const host = ref<HTMLElement>()
const models = new Map<string, monaco.editor.ITextModel>() // fuera de Vue: los modelos no deben ser reactivos
let editor: monaco.editor.IStandaloneCodeEditor
let n = 0

// ancho y estado del explorador, recordados entre sesiones (localStorage puede no estar disponible)
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* sin almacenamiento */ } },
}
const asideW = ref(Number(store.get('asideW')) || 270)
const collapsed = ref(store.get('collapsed') === '1')
const setCollapsed = (v: boolean) => { collapsed.value = v; store.set('collapsed', v ? '1' : '0') }

// altura y estado del panel de resultados, recordados entre sesiones
const resH = ref(Number(store.get('resH')) || 300)
const resCollapsed = ref(store.get('resCollapsed') === '1')
const setResCollapsed = (v: boolean) => { resCollapsed.value = v; store.set('resCollapsed', v ? '1' : '0') }

function startHSplit(e: MouseEvent) {
  const sec = (e.currentTarget as HTMLElement).closest('section')!.getBoundingClientRect()
  const move = (ev: MouseEvent) => { resH.value = Math.round(Math.min(sec.height - 200, Math.max(80, sec.bottom - ev.clientY))) }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    store.set('resH', String(resH.value))
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

function startSplit() {
  const move = (e: MouseEvent) => { asideW.value = Math.min(700, Math.max(160, e.clientX)) }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    store.set('asideW', String(asideW.value))
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

const cur = computed(() => tabs.value.find(t => t.id === active.value))
const statusText = computed(() => (cur.value?.running ? 'Ejecutando…' : cur.value?.err ? 'Error' : cur.value?.msg ?? ''))

function openTab(sql = '', db = cur.value?.db ?? '', opts: { title?: string; language?: string } = {}) {
  const id = 't' + ++n
  models.set(id, monaco.editor.createModel(sql, opts.language ?? 'sql'))
  tabs.value.push({ id, title: opts.title ?? 'Consulta ' + n, sets: [], sel: 0, msgs: [], view: 'grid', running: false, msg: '', err: false, db, applied: '', lastSql: '', lang: opts.language ?? 'sql' })
  activate(id)
}

// texto generado desde la grilla (INSERT, UPDATE, código, JSON formateado…): se abre en una pestaña nueva
function openText(title: string, text: string, language: string) {
  openTab(text, cur.value?.db ?? '', { title, language })
}

// cambia de base en la conexión de la pestaña (equivale a USE)
async function changeDb() {
  const t = cur.value
  if (!t || !t.db || !connected.value) return
  try { await execute(t.id, 'USE ' + q(t.db)); t.applied = t.db } catch (e) { t.msg = String(e); t.err = true }
}

function activate(id: string) {
  active.value = id
  editor.setModel(models.get(id)!)
  editor.focus()
}

function close(id: string) {
  models.get(id)?.dispose()
  models.delete(id)
  closeTab(id)
  tabs.value = tabs.value.filter(t => t.id !== id)
  if (!tabs.value.length) openTab()
  else if (active.value === id) activate(tabs.value.at(-1)!.id)
}

async function run() {
  const t = cur.value
  if (!t || t.running || !connected.value || t.lang !== 'sql') return
  const sel = editor.getSelection()
  const sql = (sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : editor.getValue()).trim()
  if (!sql) return
  t.running = true; t.msg = ''; t.err = false; t.lastSql = sql
  t.sets = []; t.sel = 0; t.msgs = []; t.view = 'grid'
  if (resCollapsed.value) setResCollapsed(false) // al ejecutar se quiere ver el resultado
  const t0 = performance.now()
  let truncated = false, dropped = 0
  const note = (m: Msg) => { if (t.msgs.length < MAX_MSGS) t.msgs.push(m); else dropped++ }
  // llegan columnas, lotes de filas y mensajes mientras corre; las filas van a un array no reactivo
  const onEv = (e: Ev) => {
    if (e.kind === 'columns') t.sets[e.set] = { columns: e.columns, types: e.types, rows: markRaw([]), n: 0 }
    else if (e.kind === 'rows') {
      const s = t.sets[e.set]
      for (const r of e.rows) s.rows.push(r)
      s.n = s.rows.length
    } else if (e.kind === 'message') {
      note({ text: e.number ? `Msg ${e.number}, nivel ${e.class}, línea ${e.line}: ${e.text}` : e.text })
    } else if (e.kind === 'affected') {
      note({ text: `(${e.count} filas afectadas)` })
    } else if (e.kind === 'truncated') {
      truncated = true
      note({ text: `Resultado limitado a ${e.max.toLocaleString()} filas (Opciones → Máximo de filas). La conexión de esta pestaña se reinició.`, warn: true })
    }
  }
  try {
    if (t.db && t.db !== t.applied) { await execute(t.id, 'USE ' + q(t.db)); t.applied = t.db }
    await runQuery(t.id, sql, onEv, { maxRows: settings.maxRows, db: t.db })
    if (/\b(create|alter|drop)\b/i.test(sql)) invalidate(t.db) // el catálogo del autocompletado quedó viejo
    t.msg = `${t.sets.map(s => s.n).join(' + ') || 0} filas · ${Math.round(performance.now() - t0)} ms`
  } catch (e) {
    t.msg = String(e); t.err = true
    const cancelled = t.msg === 'cancelado'
    t.msgs.push({ text: cancelled ? 'Consulta cancelada.' : t.msg, error: !cancelled })
    t.view = 'msgs'
    if (cancelled) t.applied = '' // conexión descartada: se reaplica USE en la próxima ejecución
  } finally {
    t.running = false
  }
  if (dropped) t.msgs.push({ text: `… ${dropped} mensajes más omitidos (límite ${MAX_MSGS}).`, warn: true })
  if (!t.sets.length && !t.err) t.view = 'msgs' // sin filas (UPDATE, PRINT…): lo útil son los mensajes
  if (truncated) t.msg += ' · truncado'
  // el usuario pudo escribir USE: leer la base real de la conexión (si la conexión se descartó no hay nada que leer)
  if (t.msg === 'cancelado') return
  if (truncated) { t.applied = ''; return }
  try {
    const [[[name]]] = (await execute(t.id, 'SELECT DB_NAME()', t.db)).map(r => r.rows)
    t.db = t.applied = String(name)
  } catch { /* cancelado o sin conexión */ }
}

// exporta el result set que se está viendo (lo que hay en memoria, respetando el tope de filas)
const exporting = ref(false)
async function doExport(fmt: Format) {
  const t = cur.value
  const set = t?.sets[t.sel]
  if (!t || !set || exporting.value) return
  exporting.value = true
  const prev = t.msg
  t.msg = 'Exportando…'
  try {
    const r = await exportSet(set, fmt, t.title.toLowerCase().replace(/\s+/g, '_'))
    t.msg = r ? `Exportadas ${r.rows.toLocaleString()} filas a ${r.path}` : prev
  } catch (e) {
    t.msg = prev
    t.msgs.push({ text: `No se pudo exportar: ${e}`, error: true })
    t.view = 'msgs'
  } finally {
    exporting.value = false
  }
}

// una pestaña nueva todavía no sabe en qué base está: se lee de su conexión (el autocompletado la necesita)
async function refreshDb(t: Tab) {
  if (!connected.value || t.db || t.running) return
  try {
    const [[[name]]] = (await execute(t.id, 'SELECT DB_NAME()')).map(r => r.rows)
    if (!t.db) t.db = t.applied = String(name)
  } catch { /* sin conexión todavía */ }
}
watch([connected, active], () => cur.value && refreshDb(cur.value))
// calienta el catálogo de la base activa para que el primer autocompletado no espere
watch(() => [connected.value, cur.value?.db] as const, ([ok, db]) => { if (ok && db) getCatalog(db).catch(() => {}) }, { immediate: true })

function onConnected(p: Profile) {
  profile.value = p
  // las conexiones de las pestañas son nuevas: su base vuelve a ser la inicial del servidor
  tabs.value.forEach(t => { t.db = ''; t.applied = '' })
}

async function switchConn() {
  await disconnect()
  invalidate()
  profile.value = null
  dbs.value = []
}

onMounted(() => {
  monaco.editor.defineTheme('sms-dark', {
    base: 'vs-dark', inherit: true, rules: [],
    colors: { 'editor.background': '#1a1c20', 'editorGutter.background': '#1a1c20', 'editor.lineHighlightBackground': '#21252b' },
  })
  editor = monaco.editor.create(host.value!, {
    theme: 'sms-dark', automaticLayout: true, minimap: { enabled: false }, fontSize: settings.fontSize,
    fontFamily: "'Cascadia Code', Consolas, monospace", padding: { top: 8 }, scrollBeyondLastLine: false,
    dropIntoEditor: { enabled: true },
    // sugerencias solo del catálogo (no palabras del texto), Tab acepta y los snippets van arriba
    wordBasedSuggestions: 'off', tabCompletion: 'on', acceptSuggestionOnEnter: 'off', // Enter solo salta de línea; Tab acepta
 snippetSuggestions: 'top', quickSuggestions: { other: true, comments: false, strings: false },
  })
  const sqlCtx = { database: () => cur.value?.db ?? '', databases: () => dbs.value, catalog: getCatalog }
  registerSqlProviders(sqlCtx)
  registerTabExpand(editor, sqlCtx)
  watch(() => settings.fontSize, fontSize => editor.updateOptions({ fontSize }))
  editor.addCommand(monaco.KeyCode.F5, run)
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, run)
  openTab()
})
</script>

<template>
  <div class="app">
    <Connections v-if="!connected" @connected="onConnected" />

    <header class="top">
      <span class="logo">SQL</span><b>rust-sms</b>
      <div v-if="profile" class="pill"><i class="dot" />{{ profile.name }} <small>{{ profile.host }},{{ profile.port }}</small></div>
      <span class="sp" />
      <button class="ghost" @click="showOptions = true">⚙ Opciones</button>
      <button class="ghost" @click="switchConn">⇄ Cambiar conexión</button>
    </header>
    <Options v-if="showOptions" @close="showOptions = false; editor.focus()" />

    <div class="main">
      <aside v-if="!collapsed" :style="{ width: asideW + 'px' }">
        <Explorer :connected="connected" @open="openTab" @dbs="dbs = $event" @collapse="setCollapsed(true)" />
      </aside>
      <div v-if="!collapsed" class="split" @mousedown.prevent="startSplit" />
      <button v-else class="expand" title="Mostrar explorador" @click="setCollapsed(false)">»</button>

      <section>
        <div class="tabs">
          <div v-for="t in tabs" :key="t.id" :class="['tab', { on: t.id === active }]" @click="activate(t.id)">
            {{ t.title }}<span class="x" title="Cerrar" @click.stop="close(t.id)">×</span>
          </div>
          <button class="ghost plus" title="Nueva consulta" @click="openTab()">+</button>
        </div>

        <div class="toolbar">
          <button v-if="cur?.running" class="danger" @click="cancel(active)">■ Cancelar</button>
          <button v-else class="primary" :disabled="!connected || cur?.lang !== 'sql'" :title="cur?.lang !== 'sql' ? 'Esta pestaña es de solo texto: no se ejecuta' : undefined" @click="run">▶ Ejecutar</button>
          <select v-if="cur" v-model="cur.db" :disabled="!connected || cur.running" title="Base de datos" @change="changeDb">
            <option v-if="!cur.db" value="">(base actual)</option>
            <option v-for="d in dbs" :key="d" :value="d">{{ d }}</option>
          </select>
          <span class="hint">F5 o Ctrl+Enter · ejecuta la selección, o todo si no hay</span>
        </div>

        <div ref="host" class="editor" />

        <div v-if="!resCollapsed" class="hsplit" title="Arrastra para cambiar la altura · doble clic para contraer" @mousedown.prevent="startHSplit" @dblclick="setResCollapsed(true)" />
        <div :class="['results', { collapsed: resCollapsed }]" :style="resCollapsed ? undefined : { height: resH + 'px' }">
          <div class="sets">
            <button class="ghost tog" :title="resCollapsed ? 'Mostrar resultados' : 'Contraer resultados'" @click="setResCollapsed(!resCollapsed)">{{ resCollapsed ? '▴' : '▾' }}</button>
            <template v-if="cur && (cur.sets.length || cur.msgs.length)">
              <button
                v-for="(s, i) in cur.sets"
                :key="i"
                :class="['ghost', { on: !resCollapsed && cur.view === 'grid' && i === cur.sel }]"
                @click="cur.sel = i; cur.view = 'grid'; setResCollapsed(false)"
              >Resultado {{ i + 1 }} <small>{{ s.n }}</small></button>
              <button :class="['ghost', { on: !resCollapsed && cur.view === 'msgs' }]" @click="cur.view = 'msgs'; setResCollapsed(false)">
                Mensajes <small v-if="cur.msgs.length">{{ cur.msgs.length }}</small>
              </button>
            </template>
            <span v-else class="muted">Resultados</span>
            <span class="sp" />
            <template v-if="cur?.sets[cur.sel]">
              <span class="muted">Exportar</span>
              <button class="ghost" :disabled="exporting || cur.running" title="Exportar el resultado a CSV" @click="doExport('csv')">⤓ CSV</button>
              <button class="ghost" :disabled="exporting || cur.running" title="Exportar el resultado a JSON" @click="doExport('json')">⤓ JSON</button>
            </template>
          </div>
          <template v-if="!resCollapsed">
            <template v-if="cur && (cur.sets.length || cur.msgs.length)">
              <div v-if="cur.view === 'msgs'" class="msgs">
                <div v-for="(m, i) in cur.msgs" :key="i" :class="{ bad: m.error, warn: m.warn }">{{ m.text }}</div>
              </div>
              <div v-else-if="cur.sets[cur.sel]" class="grid-wrap">
                <Grid :rs="cur.sets[cur.sel]" :sql="cur.lastSql" :db="cur.db" :key="active + cur.sel" @open="openText" @notify="m => { if (cur) cur.msg = m }" />
              </div>
            </template>
            <div v-else class="msg">{{ cur?.running ? 'Ejecutando…' : 'Escribe una consulta y pulsa F5' }}</div>
          </template>
        </div>
      </section>
    </div>

    <footer class="status">
      <span><i :class="['dot', { off: !connected }]" />{{ profile ? profile.name : 'Sin conexión' }}</span>
      <span v-if="cur?.db">▤ {{ cur.db }}</span>
      <span class="sp" />
      <span :class="{ bad: cur?.err }">{{ statusText }}</span>
    </footer>
  </div>
</template>

<style>
.app { position: relative; display: flex; flex-direction: column; height: 100%; }
.sp { flex: 1; }
.dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--ok); }
.dot.off { background: var(--muted); }

.top { display: flex; align-items: center; gap: 10px; height: 42px; padding: 0 12px; background: var(--panel); border-bottom: 1px solid var(--border); }
.logo { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 6px; background: var(--accent); color: #fff; font-weight: 700; font-size: 10px; }
.pill { display: flex; align-items: center; margin-left: 12px; padding: 3px 12px; border: 1px solid var(--border); border-radius: 14px; background: var(--bg); }
.pill small { margin-left: 6px; color: var(--muted); }

.main { display: flex; flex: 1; min-height: 0; }
aside { flex: none; overflow: hidden; background: var(--panel); }
.split { flex: none; width: 4px; cursor: col-resize; background: var(--border); }
.split:hover { background: var(--accent); }
.expand { flex: none; width: 24px; padding: 0; border: 0; border-right: 1px solid var(--border); border-radius: 0; background: var(--panel); }
section { display: flex; flex: 1; flex-direction: column; min-width: 0; }

.tabs { display: flex; align-items: flex-end; gap: 2px; padding: 6px 8px 0; background: var(--panel); border-bottom: 1px solid var(--border); }
.tab { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border: 1px solid transparent; border-bottom: 0; border-radius: 6px 6px 0 0; color: var(--muted); cursor: pointer; }
.tab:hover { background: var(--hover); }
.tab.on { margin-bottom: -1px; background: var(--bg); border-color: var(--border); border-top: 2px solid var(--accent); color: var(--text); }
.x { opacity: 0.5; font-size: 15px; line-height: 1; }
.x:hover { opacity: 1; color: var(--danger); }
.plus { align-self: center; padding: 2px 9px; font-size: 16px; }

.toolbar { display: flex; align-items: center; gap: 10px; padding: 6px 10px; background: var(--panel); border-bottom: 1px solid var(--border); }
.hint { margin-left: auto; color: var(--muted); font-size: 12px; }

.editor { flex: 1; min-height: 80px; }
.hsplit { flex: none; height: 4px; cursor: row-resize; background: var(--border); }
.hsplit:hover { background: var(--accent); }
.results { display: flex; flex: none; flex-direction: column; min-height: 34px; max-height: calc(100% - 200px); background: var(--bg); }
.results.collapsed { border-top: 1px solid var(--border); }
.tog { padding: 2px 8px; }
.grid-wrap { flex: 1; min-height: 0; }
.sets { display: flex; gap: 4px; padding: 4px 8px; background: var(--panel); border-bottom: 1px solid var(--border); }
.sets .on { background: var(--accent-bg); }
.sets { align-items: center; }
.sets small, .muted { margin-left: 4px; color: var(--muted); }
.msgs { flex: 1; padding: 10px 14px; overflow: auto; font: 13px/1.6 Consolas, monospace; white-space: pre-wrap; user-select: text; }
.msgs .bad { color: var(--danger); }
.msgs .warn { color: #e5c07b; }
.msg { flex: 1; margin: 0; padding: 16px; overflow: auto; color: var(--muted); font: 13px Consolas, monospace; white-space: pre-wrap; }
.msg.bad { color: var(--danger); }

.status { display: flex; align-items: center; gap: 18px; height: 24px; padding: 0 12px; background: var(--accent); color: #fff; font-size: 12px; }
.status .bad { font-weight: 600; }
.status .dot { background: #fff; }
.status .dot.off { background: #ffffff80; }
</style>
