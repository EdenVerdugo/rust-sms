<script setup lang="ts">
import { computed, markRaw, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { monaco } from './monaco'
import { checkNow, update, updating, updText, watchUpdates } from './updates'
import History from './History.vue'
import Monitor from './Monitor.vue'
import AddServer from './AddServer.vue'
import MenuBar from './MenuBar.vue'
import PlanView from './PlanView.vue'
import StatsView from './StatsView.vue'
import MultiTargets from './MultiTargets.vue'
import { NO_NAME, nameColumns } from './colnames'
import CopyDb from './CopyDb.vue'
import { parseJob, type CopyJob } from './copyjob'
import SchemaCompare from './SchemaCompare.vue'
import CompareResults from './CompareResults.vue'
import DataCompare from './DataCompare.vue'
import PromptDialog from './PromptDialog.vue'
import NoteDialog from './NoteDialog.vue'
import NotesPanel from './NotesPanel.vue'
import { connKey, summary, targetKey, type Target } from './multi'
import { describe, findDestructive, needsConfirmation, severe } from './guard'
import { snapshot, StatsAcc, type Stats } from './stats'
import { isPlanXml, parsePlans } from './plan'
import { addEntry, type Entry } from './history'
import { appReady, cancel, closeTab, copyJobLoad, listProfiles, setTabProfile, unlockProfile, disconnect, execute, run as runQuery, type DataSet, type Ev, type Profile } from './api'
import ConfirmDialog, { type Choice } from './ConfirmDialog.vue'
import Connections from './Connections.vue'
import Explorer from './Explorer.vue'
import ExportQuery from './ExportQuery.vue'
import GridHost from './GridHost.vue'
import Options from './Options.vue'
import { getCatalog, invalidate } from './catalog'
import { exportSet, type Format } from './export'
import { basename, fileStamps, loadHistory, loadSession, saveHistory, pickFiles, pickSavePath, loadSnippets, saveSnippets, loadBinVars, saveBinVars, loadNotes, saveNotes, type Note, readHex, openFile, readTextFile, saveSession, startupFiles, suggestedName, writeTextFile, type Encoding, type Session, type Stamp } from './files'
import type { MenuItem } from './menu'
import ContextMenu from './ContextMenu.vue'
import { addRecent, loadRecent, removeRecent, saveRecent, shortDir } from './recent'
import { ColumnarRows } from './rowstore'
import { confirmMode, settings } from './settings'
import { monacoTheme, watchTheme } from './themes'
import { catalogDiags, lint, setLintLevels } from './sql/lint'
import { readOnlyGuard } from './readonly'
import { hover, nameAt, type Catalog } from './sql/intellisense'
import { loadDefinition, loadTableDdl } from './ddl'
import { scriptCreateTable } from './scriptgen'
import Assistant from './Assistant.vue'
import { assistantToolResult, onToolCall } from './assistant/client'
import { MAX_ROWS, runTool, type Policy, type Rows, type ToolDeps } from './assistant/tools'
import { depsSql, parseDeps } from './deps'
import { applyStats, parseTableMeta, tableMetaSql, tableStatsSql } from './tablemeta'
import DefinitionPeek from './DefinitionPeek.vue'
import TextCompare, { type Source } from './TextCompare.vue'
import DefinitionRefs from './DefinitionRefs.vue'
import { nameParts } from './catalog'
import { registerBinVarCompletions, registerBinVarHover, registerFormatter, registerLintActions, registerSqlProviders, registerTabExpand, registerUserSnippets } from './sqlProviders'
import { registerInsertHighlight } from './insertHighlight'
import Snippets from './Snippets.vue'
import BinVars from './BinVars.vue'
import { withDeclares, type BinVar } from './binvars'
import { expand, keyOf, setVars, toPlain, type Snippet, type Vars } from './snippets'

const MAX_MSGS = 5000 // un bucle con PRINT no debe llenar la memoria ni la pantalla
// db = base elegida; applied = base en la que está realmente la conexión de la pestaña
interface Msg { text: string; error?: boolean; warn?: boolean; line?: number } // line: línea del editor a la que apunta el error
// resultado de una ejecución: la pestaña misma (una conexión) o uno de sus destinos (varios servidores)
type Res = Pick<Tab, 'sets' | 'sel' | 'msgs' | 'view' | 'plan' | 'stats' | 'msg' | 'err' | 'running'>
const emptyRes = (): Res => ({ sets: [], sel: 0, msgs: [], view: 'grid', plan: null, stats: null, msg: '', err: false, running: false })
interface Multi { targets: Target[]; active: string; results: Record<string, Res> } // active = targetKey del destino que se ve
interface Tab {
  id: string; title: string; note: string // note = nota personal de la pestaña
  sets: DataSet[]; sel: number // result sets y el que se muestra
  msgs: Msg[]; view: 'grid' | 'msgs' | 'plan' | 'stats' // mensajes del servidor (PRINT, errores, filas afectadas)
  plan: { xmls: string[]; kind: 'estimado' | 'real' } | null // plan de ejecución de la última consulta
  stats: Stats | null // estadísticas IO/TIME de la última consulta
  multi: Multi | null // ejecución en varios servidores (null = solo la conexión de la pestaña)
  running: boolean; msg: string; err: boolean // msg = resumen para la barra de estado
  server: string | null // perfil en el que ejecuta la pestaña (null = el servidor activo)
  tran: number // @@TRANCOUNT de la conexión después de la última ejecución (>0 = transacción abierta)
  db: string; applied: string
  lastSql: string // última consulta ejecutada (de ahí sale la tabla de origen del resultado)
  lang: string // 'sql' o el lenguaje de un texto generado (json, xml, csharp…): solo las pestañas SQL se ejecutan
  path: string | null // archivo en disco, si la pestaña viene de uno o ya se guardó
  encoding: Encoding // con la que se leyó el archivo; al guardar se conserva
  dirty: boolean // cambios sin guardar
  stamp: Stamp | null // marca del archivo al leerlo o guardarlo: si en disco cambia, otro programa lo modificó
  missing: boolean // el archivo ya no existe en disco
}
const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'

const showOptions = ref(false)

// historial de consultas ejecutadas
const history = ref<Entry[]>([])
const showHistory = ref(false)
const showMonitor = ref(false)

// snippets propios: lista en memoria (la lee el autocompletado) y guardada en snippets.json
const snippets = ref<Snippet[]>([])
const snippetVars = ref<Vars>({})
// variables binarias (@Nombre = archivo): se guardan en binvars.json; al ejecutar se antepone su DECLARE
const binVars = ref<BinVar[]>([])
const showBinVars = ref(false)
function saveBinVarList(list: BinVar[]) {
  binVars.value = list
  saveBinVars(list).catch(() => { /* sin disco: siguen en memoria */ })
}
function insertBinVar(name: string) {
  showBinVars.value = false
  editor.focus()
  const sel = editor.getSelection()
  if (sel) editor.executeEdits('binvar', [{ range: sel, text: '@' + name, forceMoveMarkers: true }])
}
/** El SQL tal como se manda al servidor: con los DECLARE de las variables binarias que usa. */
const sqlToSend = (sql: string) => withDeclares(sql, binVars.value, readHex)
const snippetSeed = ref<string | null>(null) // diálogo abierto: texto seleccionado para «nuevo snippet»; null = cerrado
function openSnippets() {
  const sel = editor.getSelection()
  snippetSeed.value = sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : ''
}
function saveSnippetList(list: Snippet[], vars: Vars = snippetVars.value) {
  snippets.value = list
  snippetVars.value = vars
  setVars(vars)
  saveSnippets(list, vars).catch(() => { /* sin disco: siguen en memoria */ })
}
// inserta en el cursor como snippet de Monaco (marcadores con Tab); con texto seleccionado, ese texto llena el primer $1
function insertSnippet(sql: string) {
  snippetSeed.value = null
  const sel = editor.getSelection()
  const text = expand(sql, sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : '')
  editor.focus()
  const ctl = editor.getContribution('snippetController2') as { insert?: (t: string) => void } | null
  if (ctl?.insert) ctl.insert(text)
  else if (sel) editor.executeEdits('snippet', [{ range: sel, text: toPlain(sql), forceMoveMarkers: true }])
}
/** Atajo de un snippet: lo inserta; con «ejecutar» lo deja seleccionado y lo ejecuta (F5 sobre lo insertado). */
async function useSnippet(s: Snippet) {
  if (!s.run) { insertSnippet(s.sql); return }
  const t = cur.value, m = editor.getModel(), pos = editor.getPosition()
  if (!t || !m || !pos || t.lang !== 'sql' || !connected.value || t.running) { flash('Conéctate y elige una pestaña SQL libre para ejecutar el snippet'); return }
  const sel = editor.getSelection()
  const range = sel ?? new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column)
  const text = toPlain(s.sql, new Date(), undefined, sel && !sel.isEmpty() ? m.getValueInRange(sel) : '')
  const start = m.getOffsetAt(range.getStartPosition())
  editor.executeEdits('snippet-run', [{ range, text, forceMoveMarkers: true }])
  const a = m.getPositionAt(start), b = m.getPositionAt(start + text.length)
  editor.setSelection(new monaco.Selection(a.lineNumber, a.column, b.lineNumber, b.column))
  await run()
}
const persistHistory = () => { saveHistory(history.value).catch(() => { /* sin disco: el historial sigue en memoria */ }) }
function openFromHistory(e: Entry) {
  showHistory.value = false
  openTab(e.sql, e.db || cur.value?.db || '')
}
function insertFromHistory(e: Entry) {
  showHistory.value = false
  const sel = editor.getSelection()
  if (sel) editor.executeEdits('history', [{ range: sel, text: e.sql, forceMoveMarkers: true }])
  editor.focus()
}
function removeFromHistory(e: Entry) { history.value = history.value.filter(x => x !== e); persistHistory() }
async function clearHistory() {
  if (await ask('Borrar el historial', 'Se borran todas las consultas guardadas. No se puede deshacer.', [{ label: 'Cancelar', value: 'no' }, { label: 'Borrar', value: 'si', danger: true }]) !== 'si') return
  history.value = []
  persistHistory()
}

// actualizaciones: al arrancar se consulta GitHub Releases; si hay versión nueva aparece un botón en la barra superior
async function installUpdate() {
  const u = update.value
  if (!u || updating.value) return
  const r = await ask(`Actualizar a la versión ${u.version}`, `${u.body?.trim() || 'Hay una versión nueva.'}

Se descargará, se cerrará la app para instalarla y se volverá a abrir. Las pestañas se restauran.`, [
    { label: 'Ahora no', value: 'no' },
    { label: 'Actualizar', value: 'si', primary: true },
  ])
  if (r !== 'si') return
  updating.value = true
  updText.value = 'Descargando…'
  try {
    await flushSession()
    let total = 0, got = 0
    await u.downloadAndInstall(ev => {
      if (ev.event === 'Started') total = ev.data.contentLength ?? 0
      else if (ev.event === 'Progress') { got += ev.data.chunkLength; updText.value = total ? `Descargando… ${Math.round((got / total) * 100)} %` : `Descargando… ${(got / 1048576).toFixed(1)} MB` }
      else if (ev.event === 'Finished') updText.value = 'Instalando… la app se cerrará'
    }) // en Windows el instalador cierra la app y la vuelve a abrir
  } catch (e) {
    updating.value = false
    await ask('No se pudo actualizar', String(e), [{ label: 'Cerrar', value: 'ok', primary: true }])
  }
}

const profile = ref<Profile | null>(null)
const connected = computed(() => !!profile.value)
// varios servidores: el activo (el de «Cambiar conexión») más los agregados al explorador. Cada pestaña ejecuta en uno (server null = el activo).
const extra = ref<Profile[]>([])
const servers = computed<Profile[]>(() => (profile.value ? [profile.value, ...extra.value] : []))
const primaryId = computed(() => profile.value?.id ?? '')
const folded = reactive(new Set<string>()) // servidores del explorador con el árbol plegado
const toggleFold = (id: string) => { if (!folded.delete(id)) folded.add(id) }
const colorOf = (t: { server?: string | null }) => (t.server ? extra.value.find(p => p.id === t.server) : undefined)?.color ?? profile.value?.color // color del servidor al que apunta la pestaña
watch([profile, extra], () => { // el modo solo lectura se aplica en api.ts: ahí hay que saber qué perfiles lo tienen
  readOnlyGuard.setProfiles([...(profile.value ? [profile.value] : []), ...extra.value])
  readOnlyGuard.setPrimary(profile.value?.id ?? null)
}, { immediate: true, deep: true })
const tabProfile = computed(() => (cur.value?.server ? extra.value.find(p => p.id === cur.value!.server) : undefined) ?? profile.value) // el servidor de la pestaña actual
const dbsBy = ref<Record<string, string[]>>({}) // bases de cada servidor (las informa su explorador)
const isSysDb = (d: string) => ['master', 'model', 'msdb', 'tempdb'].includes(d.toLowerCase())
const dbs = computed(() => dbsBy.value[cur.value?.server ?? primaryId.value] ?? [])
const showAddServer = ref(false)
const explorers = new Map<string, { openSearch: () => void }>()
const asServer = (id: string) => (id === primaryId.value ? null : id)
const tabs = ref<Tab[]>([])
const active = ref('')
const host = ref<HTMLElement>()
const models = new Map<string, monaco.editor.ITextModel>() // fuera de Vue: los modelos no deben ser reactivos
let editor: monaco.editor.IStandaloneCodeEditor
const selLines = ref(0) // líneas seleccionadas en el editor (0 = sin selección)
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

const notesW = ref(Number(store.get('notesW')) || 300)
function startNotesSplit() {
  const move = (e: MouseEvent) => { notesW.value = Math.min(800, Math.max(220, window.innerWidth - e.clientX)) }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    store.set('notesW', String(notesW.value))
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
// lo que muestra el panel de resultados: la pestaña misma o, en varios servidores, el destino elegido
const res = computed<Res | undefined>(() => {
  const t = cur.value
  if (!t) return undefined
  const m = t.multi
  return m ? m.results[m.active] ?? emptyRes() : t
})
const resDb = computed(() => {
  const m = cur.value?.multi
  return m ? m.targets.find(g => targetKey(g) === m.active)?.db ?? '' : cur.value?.db ?? ''
})
const statusText = computed(() => (cur.value?.running ? 'Ejecutando…' : cur.value?.err ? 'Error' : cur.value?.msg ?? ''))

// ---------- pestañas, archivos y sesión ----------

const savedVersion = new Map<string, number>() // versión del modelo en el último guardado: igual = sin cambios (también tras deshacer)
const viewStates = new Map<string, unknown>() // cursor, selección y scroll por pestaña
let sessionProfile: string | null = null // perfil con el que se guardó la sesión: solo con él se conservan las bases de cada pestaña
let sessionServers: string[] = [] // servidores agregados en la sesión guardada: se reconectan al conectar
let ready = false // no guardar la sesión antes de restaurarla

interface OpenOpts { server?: string | null; multi?: Target[]; title?: string; language?: string; path?: string | null; encoding?: Encoding; dirty?: boolean; view?: unknown; silent?: boolean; stamp?: Stamp | null; note?: string }

function openTab(sql = '', db = cur.value?.db ?? '', opts: OpenOpts = {}) {
  const id = 't' + ++n
  const model = monaco.editor.createModel(sql, opts.language ?? 'sql')
  models.set(id, model)
  // un texto generado o recién abierto parte "limpio"; solo una sesión restaurada con cambios sin guardar parte sucia
  savedVersion.set(id, opts.dirty ? -1 : model.getAlternativeVersionId())
  model.onDidChangeContent(() => {
    const t = tabs.value.find(x => x.id === id)
    if (t) t.dirty = model.getAlternativeVersionId() !== savedVersion.get(id)
    scheduleSave()
  })
  if (opts.view) viewStates.set(id, opts.view)
  const server = opts.server !== undefined ? opts.server : cur.value?.server ?? null // una pestaña nueva hereda el servidor de la actual
  if (server) void setTabProfile(id, server)
  tabs.value.push({
    id, title: opts.title ?? 'Consulta ' + n, note: opts.note ?? '', sets: [], sel: 0, msgs: [], view: 'grid', plan: null, stats: null, multi: opts.multi?.length ? { targets: opts.multi, active: '', results: {} } : null, running: false, msg: '', err: false, server, tran: 0, db, applied: '', lastSql: '',
    lang: opts.language ?? 'sql', path: opts.path ?? null, encoding: opts.encoding ?? 'utf-8-bom', dirty: !!opts.dirty, stamp: opts.stamp ?? null, missing: false,
  })
  if (!opts.silent) activate(id)
  scheduleSave()
}

const flash = (m: string) => { const t = cur.value; if (t) { t.msg = m; t.err = false } } // mensaje breve en la barra de estado

async function copyText(text: string, ok: string) {
  try { await navigator.clipboard.writeText(text); flash(ok) } catch { flash('No se pudo copiar') }
}
function copyResults() {
  const r = res.value
  if (!r) return
  const cell = (v: unknown) => (v === null || v === undefined ? 'NULL' : String(v).replace(/[\t\r\n]+/g, ' '))
  const parts = r.sets.map(s => [s.columns.join('\t'), ...s.rows.slice(0, s.n).map(row => row.map(cell).join('\t'))].join('\n'))
  if (r.msgs.length) parts.push(r.msgs.map(m => m.text).join('\n'))
  void copyText(parts.join('\n\n'), 'Resultados y mensajes copiados')
}

// archivos recientes (el menú "Recientes")
const recent = ref<string[]>(loadRecent())
const touchRecent = (p: string) => { recent.value = addRecent(recent.value, p); saveRecent(recent.value) }

async function openPath(p: string) {
  const open = tabs.value.find(t => t.path && t.path.toLowerCase() === p.toLowerCase())
  if (open) { activate(open.id); return } // ya está abierto: se muestra esa pestaña en vez de duplicarla
  try {
    const f = await readTextFile(p)
    const blank = cur.value
    if (blank && !blank.path && !blank.dirty && blank.lang === 'sql' && !blank.sets.length && !blank.msgs.length && models.get(blank.id)!.getValue() === '') {
      // la pestaña en blanco que hay al arrancar se aprovecha en lugar de dejarla al lado
      const model = models.get(blank.id)!
      model.setValue(f.text)
      savedVersion.set(blank.id, model.getAlternativeVersionId())
      Object.assign(blank, { title: basename(p), path: p, encoding: f.encoding, stamp: f.stamp, dirty: false })
      scheduleSave()
    } else {
      openTab(f.text, cur.value?.db ?? '', { title: basename(p), path: p, encoding: f.encoding, stamp: f.stamp })
    }
    touchRecent(p)
  } catch (e) {
    recent.value = removeRecent(recent.value, p) // un archivo que ya no se puede abrir sale de la lista
    saveRecent(recent.value)
    flash(`No se pudo abrir ${basename(p)}: ${e}`)
  }
}

// ---------- cambios hechos fuera de la app ----------

/** Vuelve a leer el archivo de la pestaña y reemplaza su texto, conservando el cursor y el scroll. */
async function reloadFromDisk(t: Tab) {
  const f = await readTextFile(t.path!)
  const model = models.get(t.id)!
  const view = t.id === active.value ? editor.saveViewState() : null
  model.setValue(f.text)
  if (view) editor.restoreViewState(view)
  savedVersion.set(t.id, model.getAlternativeVersionId())
  Object.assign(t, { dirty: false, encoding: f.encoding, stamp: f.stamp, missing: false })
}

let checking = false
/** Compara la marca de cada archivo abierto con la de disco. Sin cambios locales se recarga solo; con cambios locales pregunta. */
async function checkFiles(only?: Tab) {
  const list = (only ? [only] : tabs.value).filter(t => t.path && t.stamp)
  if (checking || confirmState.value || !list.length) return
  checking = true
  try {
    const now = await fileStamps(list.map(t => t.path!))
    for (const [i, t] of list.entries()) {
      const s = now[i]
      if (!s) {
        // el archivo desapareció: la pestaña conserva el texto, queda como sin guardar y guardar lo recrea
        if (!t.missing) {
          t.missing = true
          savedVersion.set(t.id, -1)
          t.dirty = true
          flash(`«${t.title}» ya no existe en el disco (movido o borrado); se conserva el texto`)
        }
        continue
      }
      t.missing = false
      if (s.mtime === t.stamp!.mtime && s.size === t.stamp!.size) continue
      if (!t.dirty) {
        await reloadFromDisk(t)
        flash(`«${t.title}» cambió en el disco y se recargó`)
        continue
      }
      const r = await ask('El archivo cambió en el disco', `«${t.title}» fue modificado por otro programa y tienes cambios sin guardar aquí. ¿Qué versión quieres?`, [
        { label: 'Recargar del disco', value: 'reload', danger: true },
        { label: 'Conservar la mía', value: 'keep', primary: true },
      ])
      if (r === 'reload') await reloadFromDisk(t)
      else t.stamp = s // se queda con la suya; no se vuelve a preguntar por este cambio
    }
  } catch { /* sin acceso al disco: se reintenta en el próximo foco */ } finally {
    checking = false
  }
}

async function openFiles() {
  try { for (const p of await pickFiles()) await openPath(p) } catch (e) { flash(`No se pudo abrir: ${e}`) }
}

/** Guarda la pestaña; sin archivo (o con `as`) pide dónde. Devuelve false si se cancela o falla. */
async function saveTab(t: Tab, as = false): Promise<boolean> {
  let path = t.path
  if (!path || as) {
    const picked = await pickSavePath(path ?? suggestedName(t.title, t.lang))
    if (!picked) return false
    path = picked
  }
  try {
    // si otro programa cambió el archivo desde que lo abrimos, guardar lo pisaría sin que se note
    if (t.path === path && t.stamp && !t.missing) {
      const [s] = await fileStamps([path])
      if (s && (s.mtime !== t.stamp.mtime || s.size !== t.stamp.size)) {
        const r = await ask('El archivo cambió en el disco', `«${t.title}» fue modificado por otro programa. Si guardas, se perderán esos cambios.`, [
          { label: 'Sobrescribir', value: 'overwrite', danger: true },
          { label: 'Cancelar', value: 'cancel', primary: true },
        ])
        if (r !== 'overwrite') return false
      }
    }
    const model = models.get(t.id)!
    const wanted = t.encoding
    const w = await writeTextFile(path, model.getValue(), wanted)
    Object.assign(t, { encoding: w.encoding, path, title: basename(path), stamp: w.stamp, missing: false, dirty: false })
    savedVersion.set(t.id, model.getAlternativeVersionId())
    touchRecent(path)
    // la codificación del archivo se conserva; solo cambia si no admite algún carácter del texto
    flash(w.encoding === wanted ? `Guardado: ${path}` : `Guardado como ${w.encoding} (el texto tiene caracteres que ${wanted} no admite): ${path}`)
    scheduleSave()
    return true
  } catch (e) {
    flash(`No se pudo guardar: ${e}`)
    return false
  }
}

// diálogo de confirmación como promesa
const confirmState = ref<{ title: string; message: string; choices: Choice[]; resolve: (v: string) => void } | null>(null)
const ask = (title: string, message: string, choices: Choice[]) => new Promise<string>(resolve => { confirmState.value = { title, message, choices, resolve } })

/** Cierra la pestaña; si tiene cambios sin guardar pregunta antes. */
async function requestClose(id: string) {
  const t = tabs.value.find(x => x.id === id)
  if (!t) return
  if (t.tran > 0 && (await ask('Transacción abierta', `«${t.title}» tiene una transacción sin confirmar (@@TRANCOUNT = ${t.tran}). Al cerrar la pestaña se revierte (ROLLBACK).`, [
    { label: 'Cancelar', value: 'cancel', focus: true },
    { label: 'Cerrar y revertir', value: 'close', danger: true },
  ])) !== 'close') return
  // una pestaña sin archivo y vacía se cierra sin preguntar
  if (t.dirty && (t.path || models.get(id)!.getValue().trim() !== '')) {
    const r = await ask('¿Guardar los cambios?', `«${t.title}» tiene cambios sin guardar.`, [
      { label: 'Guardar', value: 'save', primary: true },
      { label: 'No guardar', value: 'discard', danger: true },
      { label: 'Cancelar', value: 'cancel' },
    ])
    if (r === 'cancel' || (r === 'save' && !(await saveTab(t)))) return
  }
  close(id)
}

// reordenar pestañas arrastrando (con el mouse: el drag HTML5 no llega porque Tauri captura el drop de archivos)
const dragTab = ref<string | null>(null)
let dragMoved = false
function startTabDrag(e: MouseEvent, id: string) {
  if ((e.target as HTMLElement).closest('.x')) return
  e.preventDefault() // evita seleccionar el texto al arrastrar
  const x0 = e.clientX
  dragMoved = false
  const move = (ev: MouseEvent) => {
    if (!dragMoved && Math.abs(ev.clientX - x0) < 5) return
    dragMoved = true
    dragTab.value = id
    const els = [...document.querySelectorAll<HTMLElement>('.tabs .tab')]
    const to = els.findIndex(el => { const r = el.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right })
    const from = tabs.value.findIndex(t => t.id === id)
    if (to < 0 || to === from) return
    tabs.value.splice(to, 0, tabs.value.splice(from, 1)[0])
  }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    dragTab.value = null
    setTimeout(() => { dragMoved = false }) // después del click que sigue al mouseup
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}
function onTabClick(id: string) { if (!dragMoved) activate(id) }

function sessionSnapshot(): Session {
  if (active.value && models.has(active.value)) viewStates.set(active.value, editor.saveViewState())
  return {
    v: 1,
    profileId: profile.value?.id ?? sessionProfile,
    servers: profile.value ? extra.value.map(p => p.id) : sessionServers,
    active: Math.max(0, tabs.value.findIndex(t => t.id === active.value)),
    tabs: tabs.value.map(t => ({
      title: t.title, note: t.note, lang: t.lang, text: models.get(t.id)!.getValue(), server: t.server, path: t.path, encoding: t.encoding, dirty: t.dirty, stamp: t.stamp, db: t.db, multi: t.multi?.targets ?? null, view: viewStates.get(t.id) ?? null,
    })),
  }
}

// la sesión se guarda poco después de cada cambio (si la app se cierra mal, no se pierde lo escrito) y al cerrar la ventana
let sessionTimer: ReturnType<typeof setTimeout> | undefined
function scheduleSave() {
  clearTimeout(sessionTimer)
  sessionTimer = setTimeout(flushSession, 800)
}
async function flushSession() {
  clearTimeout(sessionTimer)
  if (!ready || !editor) return
  try { await saveSession(sessionSnapshot()) } catch { /* sin disco o permisos: no es motivo para molestar */ }
}

async function restoreSession() {
  const s = await loadSession()
  if (!s?.tabs.length) { openTab(); ready = true; return }
  sessionProfile = s.profileId
  sessionServers = s.servers ?? []
  for (const st of s.tabs) {
    let { text, encoding, dirty, path, stamp } = st
    // una pestaña sin cambios pendientes se relee del disco (el archivo pudo cambiar fuera); si ya no existe queda como texto sin guardar
    if (path && !dirty) {
      try { const f = await readTextFile(path); text = f.text; encoding = f.encoding; stamp = f.stamp } catch { path = null; dirty = true; stamp = null }
    }
    // con cambios pendientes se conserva la marca de cuando se abrió: si el archivo cambió mientras la app estaba cerrada, el aviso salta al verificar
    openTab(text, st.db, { title: path ? basename(path) : st.title, language: st.lang, path, encoding, dirty, stamp: path ? stamp ?? null : null, view: st.view, silent: true, note: st.note, multi: st.multi ?? undefined, server: st.server ?? null })
  }
  activate(tabs.value[Math.min(s.active, tabs.value.length - 1)].id)
  ready = true
  checkFiles() // incluye los archivos con cambios pendientes que cambiaron en disco
}

// texto generado desde la grilla (INSERT, UPDATE, código, JSON formateado…): se abre en una pestaña nueva
function openText(title: string, text: string, language: string) {
  openTab(text, cur.value?.db ?? '', { title, language })
}

/** Mueve la pestaña a otro servidor (null = el activo): su conexión se suelta y la base vuelve a la inicial del servidor. */
async function moveTab(t: Tab, id: string | null) {
  t.server = id; t.db = ''; t.applied = ''; t.tran = 0
  await setTabProfile(t.id, id)
  scheduleSave()
  void refreshDb(t)
}
function onServer(e: Event) {
  const t = cur.value
  const el = e.target as HTMLSelectElement
  if (!t) return
  if (el.value === '__add') { el.value = t.server ?? primaryId.value; showAddServer.value = true; return }
  void moveTab(t, asServer(el.value))
}
async function addServer(p: Profile) {
  showAddServer.value = false
  if (servers.value.some(x => x.id === p.id)) return
  if (!(await ensureAccess([{ profileId: p.id, db: '' }]))) return
  extra.value = [...extra.value, p]
  scheduleSave()
}
async function removeServer(id: string) {
  extra.value = extra.value.filter(p => p.id !== id)
  delete dbsBy.value[id]
  explorers.delete(id)
  for (const t of tabs.value) if (t.server === id) await moveTab(t, null)
  scheduleSave()
}
/** Reconecta los servidores agregados la última vez; los que fallan o se cancelan se descartan y sus pestañas vuelven al servidor activo. */
async function restoreServers() {
  const ids = sessionServers.filter(id => id !== primaryId.value)
  sessionServers = []
  if (!ids.length) return
  let saved: Profile[] = []
  try { saved = (await listProfiles()).profiles } catch { /* sin perfiles */ }
  for (const id of ids) {
    const p = saved.find(x => x.id === id)
    if (p && (await ensureAccess([{ profileId: id, db: '' }]))) extra.value = [...extra.value, p]
  }
  for (const t of tabs.value) if (t.server && !extra.value.some(p => p.id === t.server)) await moveTab(t, null)
}

// cambia de base en la conexión de la pestaña (equivale a USE)
async function changeDb() {
  const t = cur.value
  if (!t || !t.db || !connected.value) return
  try { await execute(t.id, 'USE ' + q(t.db)); t.applied = t.db } catch (e) { t.msg = String(e); t.err = true }
}

function activate(id: string) {
  if (active.value && models.has(active.value)) viewStates.set(active.value, editor.saveViewState()) // para volver donde se estaba
  active.value = id
  editor.setModel(models.get(id)!)
  const vs = viewStates.get(id)
  if (vs) editor.restoreViewState(vs as monaco.editor.ICodeEditorViewState)
  editor.focus()
  scheduleSave()
  const t = tabs.value.find(x => x.id === id)
  if (t?.path) void checkFiles(t) // al volver a una pestaña se revisa si su archivo cambió
}

function close(id: string) {
  models.get(id)?.dispose()
  models.delete(id)
  savedVersion.delete(id)
  viewStates.delete(id)
  closeTab(id)
  tabs.value = tabs.value.filter(t => t.id !== id)
  if (!tabs.value.length) openTab()
  else if (active.value === id) activate(tabs.value.at(-1)!.id)
  scheduleSave()
}

const MAX_PLANS = 150, MAX_PLAN_CHARS = 20_000_000 // tope de planes reales guardados por ejecución
// plan de ejecución: "real" acompaña a la ejecución (SET STATISTICS XML) y "estimado" no ejecuta nada (SET SHOWPLAN_XML)
const actualPlan = ref(false)
const statsOn = ref(false) // SET STATISTICS IO, TIME durante la ejecución

async function showEstimated() {
  const t = cur.value
  if (!t || t.running || !connected.value || t.lang !== 'sql') return
  const sel = editor.getSelection()
  const sql = (sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : editor.getValue()).trim()
  if (!sql) return
  t.running = true; t.msg = 'Calculando el plan estimado…'; t.err = false
  let on = false
  try {
    if (t.db && t.db !== t.applied) { await execute(t.id, 'USE ' + q(t.db)); t.applied = t.db }
    await execute(t.id, 'SET SHOWPLAN_XML ON', undefined, true)
    on = true
    // sin reintento: una conexión nueva no tendría el SET y la consulta se ejecutaría de verdad
    const sets = await execute(t.id, sql, t.db, true)
    const xmls = sets.flatMap(s => s.rows.map(r => r[0])).filter(isPlanXml)
    if (!xmls.length) throw new Error('El servidor no devolvió un plan para esta consulta')
    t.plan = { xmls, kind: 'estimado' }; t.view = 'plan'
    if (resCollapsed.value) setResCollapsed(false)
    t.msg = 'Plan estimado'
  } catch (e) {
    t.msg = String(e); t.err = true
  } finally {
    if (on) await execute(t.id, 'SET SHOWPLAN_XML OFF', undefined, true).catch(() => { /* conexión perdida: el SET se va con ella */ })
    t.running = false
  }
}

/**
 * Ejecuta `sql` volcando el resultado en `r`: la propia pestaña (una conexión, `tgt` = null) o uno de sus destinos (varios servidores).
 * `key` identifica la conexión en el backend. Devuelve si se canceló o se truncó.
 */
let runOffset: number | null = null // líneas previas al SQL ejecutado (selección o espacios iniciales); null = no se sabe
// «línea N» del servidor → línea del editor. Dentro de un EXEC la línea es del procedimiento, no del editor.
const errLine = (text: string, off: number | null, sql: string) => {
  const m = off === null || /^\s*exec(ute)?\b/i.test(sql) ? null : /nivel \d+, línea (\d+):/.exec(text)
  return m ? Number(m[1]) + off! : undefined
}
async function execInto(t: Tab, r: Res, key: string, sql: string, tgt: Target | null) {
  const off = runOffset; runOffset = null
  const profileId = tgt?.profileId
  const db = tgt ? tgt.db : t.db
  const ex = (s: string, d?: string) => execute(key, s, d, undefined, profileId)
  r.running = true; r.msg = ''; r.err = false
  r.sets = []; r.sel = 0; r.msgs = []; r.view = 'grid'; r.plan = null; r.stats = null
  const t0 = performance.now()
  let truncated = false, dropped = 0, memoryFull = false
  let inSet = false, affected = 0 // el conteo que sigue a un result set es de su SELECT; los demás son de INSERT/UPDATE/DELETE
  const note = (m: Msg) => { if (r.msgs.length < MAX_MSGS) r.msgs.push(m); else dropped++ }
  const withPlan = actualPlan.value
  const withStats = statsOn.value
  const acc = new StatsAcc()
  const planSets = new Set<number>(), planXmls: string[] = []
  let planBytes = 0, planDropped = 0
  const slot = new Map<number, number>() // número de result set del servidor → posición en r.sets (los de plan no ocupan lugar)
  // llegan columnas, lotes de filas y mensajes mientras corre; las filas van a un array no reactivo
  const onEv = (e: Ev) => {
    if (e.kind === 'columns') {
      // con "plan real" cada instrucción devuelve además un result set con su plan en XML: no es un resultado, va a la pestaña Plan
      if (withPlan && e.columns.length === 1 && /showplan/i.test(e.columns[0])) { planSets.add(e.set); return }
      inSet = true
      slot.set(e.set, r.sets.length)
      r.sets.push({ columns: e.columns.map(c => c || NO_NAME), types: e.types, rows: markRaw(new ColumnarRows(e.types)), n: 0 })
    } else if (e.kind === 'rows') {
      if (planSets.has(e.set)) {
        // un procedimiento con ciclos devuelve el plan de cada ejecución de cada instrucción: se guardan solo las primeras
        for (const row of e.rows) {
          const x = row[0]
          if (!isPlanXml(x)) continue
          if (planXmls.length < MAX_PLANS && planBytes + x.length <= MAX_PLAN_CHARS) { planXmls.push(x); planBytes += x.length; r.plan ??= { xmls: planXmls, kind: 'real' } }
          else planDropped++
        }
        return
      }
      const s = r.sets[slot.get(e.set)!]
      try {
        ;(s.rows as ColumnarRows).append(e.rows)
        s.n = s.rows.length
      } catch (err) {
        // sin memoria para seguir guardando el resultado: se corta la consulta en vez de dejarlo a medias sin aviso
        if (!memoryFull) {
          memoryFull = true
          note({ text: `Se agotó la memoria al guardar el resultado (${err}). Se detuvo la lectura; usa Exportar consulta… para volcar resultados muy grandes.`, error: true })
          void cancel(key)
        }
      }
    } else if (e.kind === 'message') {
      if (withStats && acc.add(e.text)) return // va a la pestaña Estadísticas, no a Mensajes
      { const text = e.number ? `Msg ${e.number}, nivel ${e.class}, línea ${e.line}: ${e.text}` : e.text; note({ text, line: e.class > 10 ? errLine(text, off, sql) : undefined }) }
    } else if (e.kind === 'affected') {
      if (inSet) inSet = false
      else affected += e.count
      note({ text: `(${e.count} filas afectadas)` })
    } else if (e.kind === 'truncated') {
      truncated = true
      note({ text: `Resultado limitado a ${e.max.toLocaleString()} filas (Opciones → Máximo de filas). La conexión de esta pestaña se reinició.`, warn: true })
    }
  }
  try {
    if (tgt) await ex('USE ' + q(db), db) // cada destino parte siempre de su base
    else if (t.db && t.db !== t.applied) { await ex('USE ' + q(t.db)); t.applied = t.db }
    if (withPlan) await ex('SET STATISTICS XML ON')
    if (withStats) await ex('SET STATISTICS IO ON; SET STATISTICS TIME ON')
    await runQuery(key, await sqlToSend(sql), onEv, { maxRows: settings.maxRows, db, profile: profileId })
    if (r.sets.some(s => s.columns.includes(NO_NAME))) nameColumns(sql, r.sets.map(s => s.columns)).forEach((cols, i) => { r.sets[i].columns = cols }) // variables sin alias (colnames.ts)
    if (!tgt && /\b(create|alter|drop)\b/i.test(sql)) invalidate(t.db, t.server ?? undefined) // el catálogo del autocompletado quedó viejo
    r.msg = `${r.sets.map(s => s.n).join(' + ') || 0} filas${affected ? ` · ${affected.toLocaleString()} afectadas` : ''} · ${Math.round(performance.now() - t0)} ms${r.plan ? ' · plan real en la pestaña Plan' : ''}${acc.empty ? '' : ' · estadísticas en su pestaña'}`
  } catch (e) {
    r.msg = String(e); r.err = true
    const cancelled = r.msg === 'cancelado'
    r.msgs.push({ text: cancelled ? 'Consulta cancelada.' : r.msg, error: !cancelled, line: cancelled ? undefined : errLine(r.msg, off, sql) })
    r.view = 'msgs'
    if (cancelled && !tgt) t.applied = '' // conexión descartada: se reaplica USE en la próxima ejecución
  } finally {
    if (withPlan) await ex('SET STATISTICS XML OFF').catch(() => { /* conexión descartada */ })
    if (withStats) await ex('SET STATISTICS IO OFF; SET STATISTICS TIME OFF').catch(() => { /* conexión descartada */ })
    if (withStats && !acc.empty) r.stats = snapshot(acc)
    r.running = false
    r.sets.forEach(s => s.rows.finish?.()) // libera la capacidad sobrante de los arreglos
  }
  if (planDropped) r.msgs.push({ text: `Plan real limitado a las primeras ${planXmls.length} instrucciones; se omitieron ${planDropped.toLocaleString()} planes más (el procedimiento ejecutó muchas más).`, warn: true })
  if (dropped) r.msgs.push({ text: `… ${dropped} mensajes más omitidos (límite ${MAX_MSGS}).`, warn: true })
  // sin filas ni mensajes (ALTER PROCEDURE, CREATE, SET…): se avisa que terminó, como SSMS, en vez de dejar el panel vacío
  if (!r.sets.length && !r.msgs.length && !r.err && r.msg !== 'cancelado') r.msgs.push({ text: `Comandos completados correctamente. (${Math.round(performance.now() - t0)} ms)` })
  if (!r.sets.length && !r.err) r.view = 'msgs' // sin filas (UPDATE, PRINT…): lo útil son los mensajes
  if (truncated) r.msg += ' · truncado'
  return { cancelled: r.msg === 'cancelado', truncated, ms: Math.round(performance.now() - t0) }
}

/** Pide confirmación si la consulta tiene sentencias destructivas (según Opciones → Seguridad). true = seguir. */
async function confirmDestructive(sql: string, where: string, t?: Tab): Promise<boolean> {
  const prod = !!tabProfile.value?.prod // conexión de producción: se confirma todo, sin importar Opciones
  const hits = needsConfirmation(findDestructive(sql), prod ? 'all' : confirmMode())
  if (!hits.length) return true
  const bad = severe(hits) || prod
  const counts = await Promise.all(hits.map(f => (t && f.countSql ? countRows(t, f.countSql) : null)))
  const r = await ask(prod ? '⚠ PRODUCCIÓN: sentencia destructiva' : bad ? '⚠ Sentencia destructiva' : 'Confirmar cambios', `${hits.map((f, i) => describe(f, counts[i])).join('\n')}\n\nSe ejecutará en: ${where}`, [
    { label: 'Cancelar', value: 'no', focus: true },
    { label: 'Ejecutar de todas formas', value: 'si', danger: bad, primary: !bad },
  ])
  return r === 'si'
}
/** En producción, los errores del linter (salvo UPDATE/DELETE sin WHERE, que ya pide confirmar confirmDestructive) piden confirmar antes de ejecutar. true = seguir. */
async function lintGate(sql: string, t: Tab): Promise<boolean> {
  if (!tabProfile.value?.prod || !settings.lint) return true
  let ds = lint(sql, settings.lintOff)
  try { if (t.db) ds = ds.concat(catalogDiags(sql, await getCatalog(t.db, t.server ?? undefined), t.db, settings.lintOff)) } catch { /* sin catálogo: solo las reglas del texto */ }
  const errs = ds.filter(d => d.level === 'error' && d.rule !== 'update-sin-where' && d.rule !== 'delete-sin-where')
  if (!errs.length) return true
  const lines = errs.slice(0, 6).map(d => { const [title, detail] = d.message.split('\n'); return `línea ${sql.slice(0, d.s).split('\n').length}: ${title}${detail ? ' — ' + detail : ''}` })
  const r = await ask('⚠ PRODUCCIÓN: el linter encontró errores', `${lines.join('\n')}${errs.length > 6 ? `\n… y ${errs.length - 6} más` : ''}\n\nSe ejecutará en: ${whereOf(t)}`, [
    { label: 'Cancelar', value: 'no', focus: true },
    { label: 'Ejecutar de todas formas', value: 'si', danger: true },
  ])
  return r === 'si'
}
/** Conexión de solo lectura: si la consulta escribe se avisa antes de pedir ninguna otra confirmación. true = puede ir. */
async function readOnlyGate(sql: string, t: Tab): Promise<boolean> {
  const blocked = readOnlyGuard.check(t.id, sql)
  if (!blocked) return true
  await ask('Conexión de solo lectura', blocked, [{ label: 'Entendido', value: 'ok', primary: true, focus: true }])
  return false
}

/** Cuántas filas tocaría un UPDATE/DELETE, contadas ahora con un SELECT en la misma sesión. null si no se pudo (variables, permisos…) o tardó más de 5 s. */
async function countRows(t: Tab, sql: string): Promise<number | null> {
  const timer = setTimeout(() => void cancel(t.id), 5000)
  try {
    const n = (await execute(t.id, await sqlToSend(sql), t.db, true))[0]?.rows[0]?.[0]
    return n == null ? null : Number(n)
  } catch { return null } finally { clearTimeout(timer) }
}
const whereOf = (t: Tab) => `${tabProfile.value?.name ?? ''} / ${t.db || '(base actual)'}`

function goToLine(n: number) {
  const line = Math.min(n, editor.getModel()!.getLineCount())
  editor.setPosition({ lineNumber: line, column: 1 }); editor.revealLineInCenter(line); editor.setSelection({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: editor.getModel()!.getLineMaxColumn(line) }); editor.focus()
}
const selectedSql = () => {
  const sel = editor.getSelection()
  return (sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : editor.getValue()).trim()
}

async function run() {
  const t = cur.value
  if (!t || t.running || !connected.value || t.lang !== 'sql') return
  if (t.multi) return runMulti(t)
  const sql = selectedSql()
  if (!sql) return
  t.running = true // mientras se confirma no se admite otra ejecución
  if (!(await readOnlyGate(sql, t)) || !(await confirmDestructive(sql, whereOf(t), t)) || !(await lintGate(sql, t))) { t.running = false; return }
  t.lastSql = sql
  if (resCollapsed.value) setResCollapsed(false) // al ejecutar se quiere ver el resultado
  const sel = editor.getSelection(), raw = sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : editor.getValue()
  runOffset = (sel && !sel.isEmpty() ? sel.startLineNumber - 1 : 0) + (raw.slice(0, raw.length - raw.trimStart().length).match(/\n/g)?.length ?? 0)
  const { cancelled, truncated, ms } = await execInto(t, t, t.id, sql, null)
  if (!cancelled) {
    history.value = addEntry(history.value, { sql, at: Date.now(), server: tabProfile.value?.name ?? '', db: t.db, ms, rows: t.err ? null : t.sets.reduce((a, x) => a + x.n, 0), ...(t.err ? { error: t.msg } : {}) })
    persistHistory()
  }
  // el usuario pudo escribir USE: leer la base real de la conexión (si la conexión se descartó no hay nada que leer)
  if (cancelled) return
  if (truncated) { t.applied = ''; return }
  try {
    const [[[name, tran]]] = (await execute(t.id, 'SELECT DB_NAME(), @@TRANCOUNT', t.db)).map(r => r.rows)
    t.db = t.applied = String(name)
    t.tran = Number(tran) || 0
  } catch { /* cancelado o sin conexión */ }
}

// ---------- varios servidores: la misma consulta en cada destino (conexión + base), en paralelo y cada uno con su resultado ----------

const profileNames = ref<Record<string, string>>({})
async function refreshProfileNames() {
  try { profileNames.value = Object.fromEntries((await listProfiles()).profiles.map(p => [p.id, p.name])) } catch { /* fuera de Tauri */ }
}
const targetLabel = (g: Target) => `${profileNames.value[g.profileId] ?? g.profileId} / ${g.db}`

const schemaCmp = ref<{ source: Target | null } | null>(null) // comparar esquemas
const copyDb = ref<Target | null>(null) // copiar una base a otra conexión
const copyResume = ref<CopyJob | null>(null) // copia pendiente guardada en disco (se cortó la red o se cerró la app a mitad): se ofrece retomarla
/** Abre la copia entre conexiones que quedó a medias (guardada en disco), minimizada para no estorbar. `announce`: avisar si no hay ninguna (desde el menú). */
async function openPendingCopy(announce: boolean) {
  if (copyDb.value) { copyRef.value?.expand(); return }
  const job = parseJob(await copyJobLoad().catch(() => null))
  if (job) { copyResume.value = job; copyDb.value = job.source } else if (announce) await ask('Copia pendiente', 'No hay ninguna copia entre conexiones pendiente.', [{ label: 'Aceptar', value: 'ok', primary: true, focus: true }])
}
const copyRef = ref<InstanceType<typeof CopyDb> | null>(null) // si hay una copia (quizá en segundo plano), el menú la vuelve a abrir en vez de iniciar otra
const showCmpResults = ref(false) // comparar resultados entre destinos
const dataCmp = ref<{ source: Target | null; table: string } | null>(null) // comparar datos de tablas
// destinos de la pestaña que ya tienen resultado (sin error): lo que se puede comparar
const cmpEntries = computed(() => {
  const m = cur.value?.multi
  return m ? m.targets.filter(g => m.results[targetKey(g)]?.sets.length && !m.results[targetKey(g)].running).map(g => ({ key: targetKey(g), label: targetLabel(g), sets: m.results[targetKey(g)].sets })) : []
})
const showTargets = ref(false)
function openTargets() {
  void refreshProfileNames()
  showTargets.value = true
}
function applyTargets(list: Target[]) {
  const t = cur.value
  showTargets.value = false
  if (!t) return
  t.multi = list.length ? { targets: list, active: targetKey(list[0]), results: {} } : null
  scheduleSave()
  editor.focus()
}

// pide la contraseña de los perfiles de los destinos que aún no la tienen en esta sesión; false = el usuario canceló o falló
const pwPrompt = ref<{ title: string; resolve: (v: string | null) => void } | null>(null)
const askPassword = (title: string) => new Promise<string | null>(resolve => { pwPrompt.value = { title, resolve } })
async function ensureAccess(targets: Target[]): Promise<boolean> {
  for (const pid of new Set(targets.map(g => g.profileId))) {
    try {
      await execute(`_multi::${pid}`, 'SELECT 1', undefined, undefined, pid)
    } catch (e) {
      if (String(e) !== 'PASSWORD_REQUIRED') { flash(`${profileNames.value[pid] ?? pid}: ${e}`); return false }
      const pw = await askPassword(`Contraseña de «${profileNames.value[pid] ?? pid}»`)
      if (pw === null) return false
      try { await unlockProfile(pid, pw) } catch (e2) { flash(`${profileNames.value[pid] ?? pid}: ${e2}`); return false }
    }
  }
  return true
}

async function runMulti(t: Tab) {
  const m = t.multi
  if (!m || !m.targets.length) return
  const sql = selectedSql()
  if (!sql) return
  await refreshProfileNames()
  const hits = needsConfirmation(findDestructive(sql), confirmMode())
  const risky = severe(hits)
  const ok = await ask(`Ejecutar en ${m.targets.length} destinos`, `${m.targets.map(targetLabel).join('\n')}${hits.length ? `\n\n⚠ ${hits.map(describe).join('\n⚠ ')}\n\nSe aplicará en TODOS esos destinos.` : ''}`, [
    { label: 'Cancelar', value: 'no', focus: risky },
    { label: `Ejecutar en ${m.targets.length}`, value: 'si', primary: !risky, danger: risky },
  ])
  if (ok !== 'si') return
  t.running = true // mientras se resuelven las contraseñas no se admite otra ejecución
  try {
    if (!(await ensureAccess(m.targets))) return
    await closeTab('_multi') // las conexiones de prueba ya no hacen falta
    t.lastSql = sql
    m.results = Object.fromEntries(m.targets.map(g => [targetKey(g), emptyRes()]))
    if (!m.results[m.active]) m.active = targetKey(m.targets[0])
    if (resCollapsed.value) setResCollapsed(false)
    const t0 = performance.now()
    const outcomes = await Promise.all(m.targets.map(g => execInto(t, m.results[targetKey(g)], connKey(t.id, g), sql, g)))
    const failed = m.targets.filter(g => m.results[targetKey(g)].err).length
    const cancelled = outcomes.filter(o => o.cancelled).length
    t.err = failed - cancelled > 0
    t.msg = summary(m.targets.length, failed - cancelled, cancelled)
    history.value = addEntry(history.value, { sql, at: Date.now(), server: `${m.targets.length} destinos`, db: '', ms: Math.round(performance.now() - t0), rows: t.err ? null : m.targets.reduce((a, g) => a + m.results[targetKey(g)].sets.reduce((x, s) => x + s.n, 0), 0), ...(t.err ? { error: t.msg } : {}) })
    persistHistory()
  } finally {
    t.running = false
  }
}

// aplica el script de edición de la grilla por la conexión de la pestaña (o del destino que se ve en varios servidores)
async function applyGridEdits(script: string) {
  const t = cur.value
  if (!t) throw new Error('No hay una pestaña activa.')
  if (t.running) throw new Error('Espera a que termine la ejecución en curso.')
  const m = t.multi
  const g = m ? m.targets.find(x => targetKey(x) === m.active) : undefined
  await execute(g ? connKey(t.id, g) : t.id, script, g ? g.db : t.db, undefined, g?.profileId)
}

// cancelar: la conexión de la pestaña o, en varios servidores, la de cada destino que sigue corriendo
function cancelCur() {
  const t = cur.value
  if (!t) return
  if (t.multi) { for (const g of t.multi.targets) if (t.multi.results[targetKey(g)]?.running) void cancel(connKey(t.id, g)) }
  else void cancel(t.id)
}

// exportar la consulta (la selección o todo el editor) directo a un archivo, sin el tope de filas
const exportJob = ref<{ sql: string; db: string; name: string; profile?: string } | null>(null)
async function openExportQuery() {
  const t = cur.value
  if (!t || !connected.value || t.lang !== 'sql') return
  const sel = editor.getSelection()
  const sql = (sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : editor.getValue()).trim()
  if (!sql) return flash('Escribe una consulta para exportar')
  if (!(await confirmDestructive(sql, whereOf(t)))) return
  exportJob.value = { sql, db: t.db, name: t.title.replace(/\.sql$/i, ''), profile: t.server ?? undefined }
}

// exporta el result set que se está viendo (lo que hay en memoria, respetando el tope de filas)
const exporting = ref(false)
// clic derecho en la pestaña de un resultado: exportar ese result set sin tener que seleccionarlo
const tabMenu = ref<{ x: number; y: number; id: string } | null>(null)
const textCmp = ref<{ sources: Source[]; left: number; right: number } | null>(null) // comparar texto de pestañas / selección
/** left/right = id de pestaña; sin left y con texto seleccionado, el lado izquierdo es la selección. */
function openTextCmp(right?: string, left?: string) {
  const sel = editor.getSelection()
  const selText = !left && sel && !sel.isEmpty() ? editor.getModel()!.getValueInRange(sel) : ''
  const sources: Source[] = tabs.value.map(t => ({ label: t.title, text: models.get(t.id)!.getValue() }))
  const idx = (id?: string) => tabs.value.findIndex(t => t.id === id)
  if (selText) sources.unshift({ label: `Selección de «${cur.value?.title}»`, text: selText })
  const off = selText ? 1 : 0
  const li = selText ? 0 : idx(left ?? active.value) + off
  const ri = right ? idx(right) + off : (tabs.value.length > 1 ? (idx(active.value) + 1) % tabs.value.length + off : li)
  textCmp.value = { sources, left: li, right: ri }
}
async function closeMany(ids: string[]) {
  for (const id of ids) {
    if (!tabs.value.some(t => t.id === id)) continue
    await requestClose(id)
    if (tabs.value.some(t => t.id === id)) return // canceló: no seguir con las demás
  }
}
// los archivos en disco se titulan con su nombre; solo las pestañas sin archivo se renombran
const renaming = ref<string | null>(null)
function startRename(id: string) { if (!tabs.value.find(t => t.id === id)?.path) renaming.value = id }
function doRename(v: string) {
  const t = tabs.value.find(x => x.id === renaming.value)
  if (t && v) t.title = v
  renaming.value = null
}
// notas: una por pestaña (en la sesión, diálogo) y un bloc lateral con varias notas (notes.json)
const noteFor = ref<string | null>(null) // id de la pestaña cuya nota se edita
const noteValue = () => tabs.value.find(t => t.id === noteFor.value)?.note ?? ''
function saveNote(v: string) {
  const t = tabs.value.find(x => x.id === noteFor.value)
  if (t) t.note = v
  noteFor.value = null
}
const notes = ref<Note[]>([])
const showNotes = ref(store.get('notes') === '1')
let notesLoaded = false
let notesTimer: ReturnType<typeof setTimeout> | undefined
void loadNotes().then(l => {
  const old = store.get('note') // bloc de una sola nota de la versión anterior (localStorage)
  if (!l.length && old) l = [{ id: crypto.randomUUID(), text: old }]
  notes.value = l
  notesLoaded = true
})
watch(notes, () => {
  if (!notesLoaded) return
  clearTimeout(notesTimer)
  notesTimer = setTimeout(() => saveNotes(notes.value).catch(() => { /* sin disco: siguen en memoria */ }), 500)
})
const toggleNotes = () => { showNotes.value = !showNotes.value; store.set('notes', showNotes.value ? '1' : '0') }
const tabNotes = computed(() => tabs.value.filter(t => t.note).map(t => ({ id: t.id, title: t.title, note: t.note })))
const editorSelection = () => { const r = editor.getSelection(); return r && !r.isEmpty() ? editor.getModel()!.getValueInRange(r) : '' }
function insertNote(text: string) {
  const r = editor.getSelection()
  if (r) editor.executeEdits('note', [{ range: r, text, forceMoveMarkers: true }])
  editor.focus()
}
const tabItems = (id: string): MenuItem[] => {
  const ids = tabs.value.map(t => t.id)
  const i = ids.indexOf(id)
  return [
    { label: 'Comparar con la pestaña activa…', disabled: id === active.value, action: () => openTextCmp(id, active.value) },
    { label: 'Cambiar título…', disabled: !!tabs.value[i].path, action: () => startRename(id) },
    { label: tabs.value[i].note ? 'Editar nota…' : 'Agregar nota…', action: () => (noteFor.value = id) },
    { label: 'Cerrar', action: () => void requestClose(id) },
    { label: 'Cerrar otras', disabled: ids.length < 2, action: () => void closeMany(ids.filter(x => x !== id)) },
    { label: 'Cerrar a la derecha', disabled: i === ids.length - 1, action: () => void closeMany(ids.slice(i + 1)) },
    { label: 'Cerrar todas', action: () => void closeMany(ids) },
  ]
}
const setMenu = ref<{ x: number; y: number; i: number } | null>(null)
const setItems = (i: number): MenuItem[] => [
  { label: 'Exportar a CSV…', disabled: exporting.value || !!cur.value?.running, action: () => void doExport('csv', i) },
  { label: 'Exportar a JSON…', disabled: exporting.value || !!cur.value?.running, action: () => void doExport('json', i) },
]
async function doExport(fmt: Format, i?: number) {
  const t = cur.value
  const r = res.value
  const set = r?.sets[i ?? r.sel]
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
watch(() => [connected.value, cur.value?.db, cur.value?.server] as const, ([ok, db, server]) => { if (ok && db) getCatalog(db, server ?? undefined).catch(() => {}) }, { immediate: true })

function onConnected(p: Profile, targets?: Target[]) {
  profile.value = p
  void refreshProfileNames()
  // las conexiones de las pestañas son nuevas. Con el mismo servidor de la sesión guardada conservan su base (el USE se
  // aplica al ejecutar); con otro, vuelven a la base inicial porque esos nombres de base pueden no existir ahí
  const same = p.id === sessionProfile
  tabs.value.forEach(t => { if (!same && !t.server) t.db = ''; t.applied = '' })
  sessionProfile = p.id
  scheduleSave()
  void restoreServers()
  if (targets?.length) openTab('', undefined, { multi: targets, title: `Multi (${targets.length})` })
}

/** ¿Seguir? Si alguna pestaña tiene una transacción abierta, avisa que se revertirá. */
async function confirmOpenTrans(action: string) {
  const open = tabs.value.filter(t => t.tran > 0)
  if (!open.length) return true
  const names = open.map(t => `«${t.title}» (@@TRANCOUNT = ${t.tran})`).join(', ')
  return (await ask('Transacciones abiertas', `${open.length === 1 ? 'Esta pestaña tiene' : 'Estas pestañas tienen'} una transacción sin confirmar: ${names}. Al continuar se revierte (ROLLBACK).`, [
    { label: 'Cancelar', value: 'cancel', focus: true },
    { label: `${action} y revertir`, value: 'go', danger: true },
  ])) === 'go'
}

async function switchConn() {
  if (!(await confirmOpenTrans('Cambiar conexión'))) return
  await disconnect()
  invalidate()
  profile.value = null
  extra.value = []; dbsBy.value = {}; sessionServers = []; explorers.clear()
  tabs.value.forEach(t => { t.server = null }) // el backend ya olvidó los servidores de las pestañas
}

onMounted(() => {
  void openPendingCopy(false)
  loadHistory().then(h => { history.value = h })
  watchTheme(() => monaco.editor.setTheme(monacoTheme()))
  editor = monaco.editor.create(host.value!, {
    theme: monacoTheme(), automaticLayout: true, minimap: { enabled: false }, fontSize: settings.fontSize,
    fontFamily: "'Cascadia Code', Consolas, monospace", padding: { top: 8 }, scrollBeyondLastLine: false,
    dropIntoEditor: { enabled: true },
    // sugerencias solo del catálogo (no palabras del texto), Tab acepta y los snippets van arriba
    wordBasedSuggestions: 'off', tabCompletion: 'on', acceptSuggestionOnEnter: 'off', // Enter solo salta de línea; Tab acepta
 snippetSuggestions: 'top', quickSuggestions: { other: true, comments: false, strings: false },
  })
  // linter: subrayados con la explicación en el tooltip; se recalcula 400 ms después de dejar de escribir y al cambiar de pestaña
  const SEV = { error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning, info: monaco.MarkerSeverity.Hint }
  let lintTimer = 0
  const mark = (m: monaco.editor.ITextModel, ds: { rule: string; level: 'error' | 'warning' | 'info'; s: number; e: number; message: string }[]) =>
    monaco.editor.setModelMarkers(m, 'lint', ds.map(d => {
      const a = m.getPositionAt(d.s), z = m.getPositionAt(d.e)
      return { severity: SEV[d.level], message: d.message, source: 'lint', code: d.rule, startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: z.lineNumber, endColumn: z.column }
    }))
  const runLint = async () => {
    const m = editor.getModel()
    if (!m) return
    const on = settings.lint && m.getLanguageId() === 'sql' && m.getValueLength() < 500_000
    if (!on) { mark(m, []); return }
    const text = m.getValue()
    const ds = lint(text, settings.lintOff)
    mark(m, ds)
    // reglas con catálogo (tablas, columnas, INSERT, EXEC, conversiones): necesitan el catálogo de la base de la pestaña (asíncrono; sin conexión o sin catálogo simplemente no se avisa)
    const db = cur.value?.db
    if (!db) return
    try {
      const cat = await getCatalog(db, cur.value?.server ?? undefined)
      if (editor.getModel() !== m || m.getValue() !== text) return // cambió mientras cargaba: el siguiente ciclo lo recalcula
      const extra = catalogDiags(text, cat, db, settings.lintOff)
      if (extra.length) mark(m, [...ds, ...extra])
    } catch { /* catálogo no disponible */ }
  }
  editor.onDidChangeModelContent(() => { clearTimeout(lintTimer); lintTimer = window.setTimeout(() => void runLint(), 400) })
  editor.onDidChangeModel(() => void runLint())
  editor.onDidChangeCursorSelection(e => { const x = e.selection; selLines.value = x.isEmpty() ? 0 : x.endLineNumber - x.startLineNumber + (x.endColumn === 1 && x.endLineNumber > x.startLineNumber ? 0 : 1) }) // si termina en la columna 1 esa última línea no cuenta
  watch(() => settings.lintLevels, v => setLintLevels(v), { immediate: true }) // niveles propios: antes de recalcular los subrayados
  watch(() => [settings.lint, settings.lintOff, settings.lintLevels, cur.value?.db, cur.value?.server], () => void runLint())
  void runLint()
  // asistente: llamadas a herramientas desde Claude Code (servidor MCP local → evento → aquí)
  onToolCall(async c => {
    let out: { text: string; isError: boolean }
    try { out = await runTool(c.name, c.args, assistantDeps()) } catch (e) { out = { text: e instanceof Error ? e.message : String(e), isError: true } }
    await assistantToolResult(c.id, out.text, out.isError).catch(() => { /* el backend ya no esperaba */ })
  }).then(u => { unlistenTool = u }).catch(() => { /* fuera de Tauri (vista previa del frontend) */ })
  // gancho para las pruebas E2E (scripts/e2e): lee los subrayados del linter de la pestaña activa sin tener que pasar el cursor sobre cada uno
  ;(window as unknown as { __sms: unknown }).__sms = {
    markers: () => monaco.editor.getModelMarkers({ resource: editor.getModel()?.uri }).filter(m => m.source === 'lint').map(m => ({ rule: m.code, severity: m.severity, line: m.startLineNumber, col: m.startColumn, message: m.message.split('\n').slice(0, 2).join(' | ') })),
  }
  const sqlCtx = { database: () => cur.value?.db ?? '', databases: () => dbs.value, catalog: (db: string) => getCatalog(db, cur.value?.server ?? undefined) }
  // sin liberar los proveedores, cada remontaje (HMR) los duplica y el tooltip sale repetido
  providers = [
    registerSqlProviders(sqlCtx),
    registerUserSnippets(() => snippets.value),
    registerBinVarCompletions(() => binVars.value),
    registerLintActions(() => settings.lintOff, async () => { const t = cur.value; return t?.db ? { cat: await getCatalog(t.db, t.server ?? undefined).catch(() => null), db: t.db } : null }),
    registerFormatter(msg => flash(msg)),
  ]
  providers.push(registerBinVarHover(() => binVars.value, p => void openFile(p).catch(e => flash(`No se pudo abrir el archivo: ${e}`)), async p => (await fileStamps([p]))[0]?.size ?? null))
  loadBinVars().then(v => { binVars.value = v })
  loadSnippets().then(l => { snippets.value = l.snippets; snippetVars.value = l.vars; setVars(l.vars) })
  registerTabExpand(editor, sqlCtx, () => snippets.value)
  registerInsertHighlight(editor)
  watch(() => settings.fontSize, fontSize => editor.updateOptions({ fontSize }))
  // F2 (como en SSMS con Ir a la definición): abre en una pestaña nueva la definición del objeto bajo el cursor
  editor.addAction({ id: 'sms.goToDefinition', label: 'Ir a la definición (F2)', keybindings: [monaco.KeyCode.F2], contextMenuGroupId: 'navigation', contextMenuOrder: 1, run: () => void goToDefinition() })
  editor.addAction({ id: 'sms.peekDefinition', label: 'Ver la definición en una ventana (Alt+F12)', keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.F12], contextMenuGroupId: 'navigation', contextMenuOrder: 2, run: () => void peekDefinition() })
  editor.addAction({ id: 'sms.showUsages', label: 'Dónde se usa (Shift+F12)', keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F12], contextMenuGroupId: 'navigation', contextMenuOrder: 3, run: () => void showUsages() })
  // Ctrl+clic sobre el nombre de un objeto = F2
  editor.onMouseDown(e => {
    if (e.event.leftButton && (e.event.ctrlKey || e.event.metaKey) && e.target.type === monaco.editor.MouseTargetType.CONTENT_TEXT && e.target.position) {
      editor.setPosition(e.target.position)
      void goToDefinition()
    }
  })
  editor.addCommand(monaco.KeyCode.F5, run)
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL, showEstimated)
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyM, () => { actualPlan.value = !actualPlan.value })
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, run)
  window.addEventListener('keydown', onKey, true)
  // al cerrar la ventana se guarda la sesión antes de salir
  getCurrentWindow().onCloseRequested(async e => {
    // transacciones sin confirmar: al cerrar la ventana se revierten, así que se pregunta antes
    if (!(await confirmOpenTrans('Cerrar la aplicación'))) { e.preventDefault(); return }
    await flushSession()
  }).catch(() => { /* fuera de Tauri (vista previa del frontend) */ })
  window.addEventListener('focus', onFocus)
  // archivos de Windows soltados sobre la ventana
  getCurrentWebview().onDragDropEvent(e => {
    const p = e.payload
    if (p.type === 'enter') dropHint.value = p.paths.some(isTextPath)
    else if (p.type === 'leave') dropHint.value = false
    else if (p.type === 'drop') {
      dropHint.value = false
      void (async () => { for (const f of p.paths.filter(isTextPath)) await openPath(f) })()
    }
  }).catch(() => { /* fuera de Tauri */ })
  // un .sql abierto desde el sistema con la app ya abierta llega por este evento (ver single-instance en el backend)
  listen<string[]>('open-files', e => { void (async () => { for (const f of e.payload) await openPath(f) })() }).catch(() => { /* fuera de Tauri */ })
  // y con la app cerrada, el .sql viene en la línea de comandos
  restoreSession().then(async () => {
    try { for (const f of await startupFiles()) await openPath(f) } catch { /* sin archivos */ }
    appReady().catch(() => { /* fuera de Tauri */ })
    checkNow().catch(() => { /* sin red, sin releases o fuera de Tauri */ })
    stopWatching = watchUpdates()
  })
})
let stopWatching: (() => void) | undefined
let providers: ({ dispose(): void } | (() => void))[] = []
onUnmounted(() => {
  unlistenTool?.()
  providers.forEach(p => (typeof p === 'function' ? p() : p.dispose()))
  providers = []
  stopWatching?.()
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('focus', onFocus)
})

const onFocus = () => { void checkFiles() } // al volver a la app se revisa si algún archivo abierto cambió en disco
const isTextPath = (p: string) => /.(sql|txt)$/i.test(p)

// ---------- menú Recientes, soltar archivos y arrastrar desde el explorador ----------

const recentItems = computed<MenuItem[]>(() =>
  recent.value.length
    ? [
        ...recent.value.map(p => ({ label: basename(p), hint: shortDir(p), action: () => openPath(p) })),
        { sep: true },
        { label: 'Borrar la lista', action: () => { recent.value = []; saveRecent([]) } },
      ]
    : [{ label: 'No hay archivos recientes', disabled: true }],
)

// barra de menú general: lo que tiene que ver con archivos y con la aplicación; la barra de la pestaña queda para lo que se hace con la consulta
const menus = computed(() => {
  const t = cur.value
  const sqlOk = !!t && t.lang === 'sql' && connected.value
  const idle = sqlOk && !t.running
  return [
    {
      label: 'Archivo',
      items: [
        { label: 'Nueva consulta', hint: 'Ctrl+N', action: () => openTab() },
        { label: 'Abrir…', hint: 'Ctrl+O', action: openFiles },
        { label: 'Recientes', children: recentItems.value },
        { sep: true },
        { label: 'Guardar', hint: 'Ctrl+S', disabled: !t, action: () => t && saveTab(t) },
        { label: 'Guardar como…', hint: 'Ctrl+Shift+S', disabled: !t, action: () => t && saveTab(t, true) },
        { label: 'Cerrar pestaña', hint: 'Ctrl+W', disabled: !t, action: () => t && requestClose(t.id) },
        { sep: true },
        { label: 'Exportar consulta a archivo…', disabled: !idle, action: openExportQuery },
        { sep: true },
        { label: 'Cambiar conexión', action: switchConn },
      ],
    },
    {
      label: 'Consulta',
      items: [
        { label: 'Ejecutar', hint: 'F5', disabled: !idle, action: run },
        { label: 'Cancelar', disabled: !t?.running, action: cancelCur },
        { label: 'Ejecutar en varios servidores…', disabled: !sqlOk || !!t?.running, action: openTargets },
        { sep: true },
        { label: 'Formatear SQL (selección o todo)', hint: 'Shift+Alt+F', disabled: t?.lang !== 'sql', action: () => void editor.getAction(editor.getSelection()?.isEmpty() === false ? 'editor.action.formatSelection' : 'editor.action.formatDocument')?.run() },
        { label: 'Ir a la definición del objeto', hint: 'F2 · Ctrl+clic', disabled: !sqlOk, action: () => void goToDefinition() },
        { label: 'Ver la definición en una ventana', hint: 'Alt+F12', disabled: !sqlOk, action: () => void peekDefinition() },
        { label: 'Dónde se usa el objeto', hint: 'Shift+F12', disabled: !sqlOk, action: () => void showUsages() },
        { sep: true },
        { label: 'Plan de ejecución estimado', hint: 'Ctrl+L', disabled: !idle || !!t?.multi, action: showEstimated },
        { label: (actualPlan.value ? '✓ ' : '') + 'Incluir plan de ejecución real', hint: 'Ctrl+M', action: () => (actualPlan.value = !actualPlan.value) },
        { label: (statsOn.value ? '✓ ' : '') + 'Incluir estadísticas de E/S y tiempo', action: () => (statsOn.value = !statsOn.value) },
        { sep: true },
        { label: 'Comparar resultados entre destinos…', disabled: cmpEntries.value.length < 2, action: () => (showCmpResults.value = true) },
        { label: 'Historial de consultas…', hint: 'Ctrl+Shift+H', action: () => (showHistory.value = true) },
      ],
    },
    {
      label: 'Herramientas',
      items: [
        { label: 'Comparar resultados entre destinos…', disabled: cmpEntries.value.length < 2, action: () => (showCmpResults.value = true) },
        { label: 'Comparar texto de pestañas o selección…', action: () => openTextCmp() },
        { label: 'Comparar datos de tablas…', action: () => (dataCmp.value = { source: tabProfile.value ? { profileId: tabProfile.value.id, db: cur.value?.db ?? '' } : null, table: '' }) },
        { label: 'Snippets…', action: openSnippets },
        { label: 'Variables binarias (imágenes, archivos)…', action: () => (showBinVars.value = true) },
        { label: 'Monitor de actividad…', disabled: !connected.value, action: () => (showMonitor.value = true) },
        { label: 'Asistente (Claude)…', hint: 'Ctrl+Shift+A', action: () => (showAssistant.value = !showAssistant.value) },
        { label: 'Retomar copia pendiente…', action: () => void openPendingCopy(true) },
        { label: 'Comparar esquemas…', action: () => (schemaCmp.value = { source: tabProfile.value ? { profileId: tabProfile.value.id, db: cur.value?.db ?? '' } : null }) },
      ],
    },
    {
      label: 'Ver',
      items: [
        { label: collapsed.value ? 'Mostrar el explorador de objetos' : 'Ocultar el explorador de objetos', action: () => setCollapsed(!collapsed.value) },
        { label: resCollapsed.value ? 'Mostrar el panel de resultados' : 'Ocultar el panel de resultados', action: () => setResCollapsed(!resCollapsed.value) },
        { sep: true },
        { label: 'Opciones…', action: () => (showOptions.value = true) },
      ],
    },
  ] as { label: string; items: MenuItem[] }[]
})

const dropHint = ref(false)

const overEditor = (x: number, y: number) => {
  const r = host.value?.getBoundingClientRect()
  return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
}
// al arrastrar un nombre del explorador, el cursor del editor sigue al mouse para mostrar dónde caerá
function onDragMove(x: number, y: number) {
  if (!overEditor(x, y)) return
  const p = editor.getTargetAtClientPoint(x, y)?.position
  if (p) editor.setPosition(p)
}
function onDragDrop(text: string, x: number, y: number) {
  if (!overEditor(x, y)) return
  const p = editor.getTargetAtClientPoint(x, y)?.position ?? editor.getPosition()
  if (!p) return
  editor.executeEdits('explorer-drop', [{ range: new monaco.Range(p.lineNumber, p.column, p.lineNumber, p.column), text, forceMoveMarkers: true }])
  editor.focus()
}

// atajos de archivo: funcionan con el foco en el editor, en la grilla o en cualquier parte
function onKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyA') { e.preventDefault(); e.stopPropagation(); showAssistant.value = !showAssistant.value; return }
  // atajo de un snippet (solo con el cursor en el editor y sin diálogos encima)
  const sk = keyOf(e)
  if (sk && editor?.hasTextFocus() && !(showOptions.value || showHistory.value || showMonitor.value || snippetSeed.value !== null || showBinVars.value || confirmState.value)) {
    const hit = snippets.value.find(x => x.key === sk)
    if (hit) { e.preventDefault(); e.stopPropagation(); void useSnippet(hit); return }
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey || !connected.value || showOptions.value || showHistory.value || showMonitor.value || snippetSeed !== null || showBinVars.value || confirmState.value) return
  const k = e.key.toLowerCase()
  const t = cur.value
  if (k === 's' && t) saveTab(t, e.shiftKey)
  else if (k === 'o' && !e.shiftKey) openFiles()
  else if (k === 'n' && !e.shiftKey) openTab()
  else if (k === 'w' && !e.shiftKey && t) requestClose(t.id)
  else if (k === 'h' && e.shiftKey) showHistory.value = true
  else if (k === 'f' && e.shiftKey) {
    if (collapsed.value) setCollapsed(false)
    nextTick(() => explorers.get(cur.value?.server ?? primaryId.value)?.openSearch())
  } else return
  e.preventDefault()
  e.stopPropagation()
}

// ---------- F2: definición del objeto bajo el cursor ----------
// F2 abre una pestaña, Alt+F12 la muestra en una ventana, Shift+F12 lista dónde se usa; Ctrl+clic = F2.
interface Found { db: string; schema: string; name: string; kind: 'table' | 'module' }

/** Objeto bajo el cursor (tabla, vista, procedimiento o función; resuelve alias, sinónimos y nombres de otra base). Avisa en la barra de estado si no hay. */
async function objectAtCursor(): Promise<Found | null> {
  const t = cur.value, m = editor.getModel(), pos = editor.getPosition()
  if (!t || !m || !pos || t.lang !== 'sql' || !connected.value) return null
  const text = m.getValue(), off = m.getOffsetAt(pos)
  const profile = t.server ?? undefined
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  // ¿qué es esquema.nombre en esa base? 'table' = CREATE reconstruido, 'module' = sys.sql_modules
  const find = (db: string, cat: Catalog, schema: string, name: string): Found | null => {
    const tb = cat.tables.find(x => eq(x.name, name) && (!schema || eq(x.schema, schema)))
    if (tb) return { db, schema: tb.schema, name: tb.name, kind: tb.kind === 'View' ? 'module' : 'table' }
    const r = cat.routines.find(x => eq(x.name, name) && (!schema || eq(x.schema, schema)))
    return r ? { db, schema: r.schema, name: r.name, kind: 'module' } : null
  }
  try {
    let db = t.db
    let found: Found | null = null
    // el cursor suele quedar justo al final del nombre recién escrito: si ahí no hay nada se prueba con el carácter anterior
    const cat0 = db ? await getCatalog(db, profile) : null
    const h = cat0 ? hover(text, off, cat0) ?? (off > 0 ? hover(text, off - 1, cat0) : null) : null
    if (h?.kind === 'missing') { flash(`«${h.full}» no existe en la base «${db}»`); return null }
    if (h?.table?.synonym) { // sinónimo: se usa el objeto al que apunta
      const p = nameParts(h.table.synonym)
      if (p.length === 3 || p.length === 2) {
        db = p.length === 3 ? p[0] : db
        found = find(db, await getCatalog(db, profile), p[p.length - 2], p[p.length - 1])
      }
    } else if (h?.table && (h.table.kind === 'Table' || h.table.kind === 'View')) found = find(db, { tables: [h.table], routines: [], databases: [] }, h.table.schema, h.table.name)
    else if (h?.routine) found = { db, schema: h.routine.schema, name: h.routine.name, kind: 'module' }
    else {
      const p = nameAt(text, off)
      if (p && p.length >= 3) { // base.esquema.objeto
        db = p[p.length - 3]
        found = find(db, await getCatalog(db, profile), p[p.length - 2], p[p.length - 1])
      }
    }
    if (!found) flash('Pon el cursor sobre una tabla, vista, procedimiento o función que exista')
    return found
  } catch (e) { flash(e instanceof Error ? e.message : String(e)); return null }
}

/** Texto de la definición: CREATE TABLE reconstruido, o el CREATE de la vista, procedimiento, función o trigger. */
async function definitionOf(f: Found, server?: string | null) {
  const profile = server ?? undefined
  return f.kind === 'table'
    ? scriptCreateTable(await loadTableDdl(f.db, f.schema, f.name, profile))
    : loadDefinition(f.db, f.schema, f.name, profile ? `_script::${profile}` : '_script', profile)
}

async function openFound(f: Found, server = cur.value?.server) {
  try { openTab(await definitionOf(f, server), f.db, { server: server ?? null, title: f.name }) } catch (e) { flash(e instanceof Error ? e.message : String(e)) }
}

async function goToDefinition() {
  const f = await objectAtCursor()
  if (f) await openFound(f)
}

// ---------- asistente (Claude Code): las herramientas las atiende la app ----------
// El backend (servidor MCP local) reenvía cada llamada de Claude como evento; aquí se resuelve con el catálogo, el linter y las guardas de la app
// y se responde. La política de datos de la conexión de la pestaña activa decide qué puede ver (ver assistant/tools.ts).
const showAssistant = ref(false)
// se monta la primera vez que se abre y después solo se oculta: cerrar y abrir no pierde la conversación que se está viendo
const assistantMounted = ref(false)
watch(showAssistant, v => { if (v) assistantMounted.value = true })
function assistantDeps(): ToolDeps {
  const t = cur.value
  const p = tabProfile.value
  const db = t?.db ?? ''
  const server = t?.server ?? undefined
  const key = server ? `_assistant::${server}` : '_assistant' // conexión propia: no toca la de la pestaña
  const needDb = () => { if (!db) throw new Error('La pestaña no tiene una base de datos elegida'); return db }
  const useDb = () => execute(key, 'USE ' + q(needDb()), undefined, undefined, server) // la conexión se reinicia tras un tope de filas: se fija la base cada vez
  return {
    policy: (p?.assistant ?? 'schema') as Policy,
    prod: !!p?.prod,
    conn: p?.name ?? '',
    db,
    tab: () => (t ? { sql: editor.getValue(), selection: editor.getSelection() && !editor.getSelection()!.isEmpty() ? editor.getModel()!.getValueInRange(editor.getSelection()!) : '', message: t.msg, error: t.err } : null),
    catalog: dbName => getCatalog(dbName || needDb(), server),
    databases: async () => dbsBy.value[server ?? primaryId.value] ?? [],
    definition: o => definitionOf(o, t?.server),
    query: async sql => {
      await useDb()
      const rows: Rows['rows'] = []
      let columns: string[] = []
      let truncated = false
      const timer = setTimeout(() => void cancel(key), 20_000)
      try {
        await runQuery(key, sql, e => {
          if (e.kind === 'columns' && e.set === 0) columns = e.columns
          else if (e.kind === 'rows' && e.set === 0) { for (const r of e.rows) if (rows.length <= MAX_ROWS) rows.push(r) }
          else if (e.kind === 'truncated') truncated = true
        }, { maxRows: MAX_ROWS + 1, db, profile: server })
      } finally { clearTimeout(timer) }
      return { columns, rows, truncated }
    },
    confirm: async message => (await ask('Asistente: consulta en producción', message, [{ label: 'Cancelar', value: 'no', focus: true }, { label: 'Permitir esta consulta', value: 'si', primary: true }])) === 'si',
    lint: async sql => {
      let ds = lint(sql, settings.lintOff)
      try { if (db) ds = ds.concat(catalogDiags(sql, await getCatalog(db, server), db, settings.lintOff)) } catch { /* sin catálogo: solo las reglas del texto */ }
      return ds.map(d => ({ rule: d.rule, level: d.level, line: sql.slice(0, d.s).split('\n').length, title: d.message.split('\n').slice(0, 2).filter(Boolean).join(' — ') }))
    },
    plan: async sql => {
      await useDb()
      let on = false
      try {
        await execute(key, 'SET SHOWPLAN_XML ON', undefined, true, server)
        on = true
        const sets = await execute(key, sql, undefined, true, server) // sin reintento: una conexión nueva no tendría el SET y la consulta se ejecutaría de verdad
        const xmls = sets.flatMap(s => s.rows.map(r => r[0])).filter(isPlanXml)
        if (!xmls.length) throw new Error('El servidor no devolvió un plan para esta consulta')
        return parsePlans(xmls)
      } finally { if (on) await execute(key, 'SET SHOWPLAN_XML OFF', undefined, true, server).catch(() => { /* conexión perdida: el SET se va con ella */ }) }
    },
    related: async o => { const [a, b] = await execute(key, depsSql(o.db, o.schema, o.name), undefined, undefined, server); return parseDeps(o.db, a, b) },
    tableMeta: async o => {
      const meta = parseTableMeta(await execute(key, tableMetaSql(o.db, o.schema, o.name), undefined, undefined, server))
      try { applyStats(meta, await execute(key, tableStatsSql(o.db, o.schema, o.name), undefined, undefined, server)) } catch { /* sin permiso sobre las DMV: sin filas estimadas ni uso de índices */ }
      return meta
    },
    // lo que se ve en el panel de resultados de la pestaña activa (en varios servidores, el destino elegido)
    results: () => {
      const r = res.value
      if (!t || !r) return null
      return {
        sets: r.sets.map(ds => ({ columns: ds.columns, types: ds.types, total: ds.n, rows: (a: number, b: number) => ds.rows.slice(a, b) })),
        selected: r.sel,
        messages: r.msgs.map(m => ({ text: m.text, error: m.error, warn: m.warn })),
        lastSql: t.lastSql,
        status: r.running ? 'ejecutando…' : r.err ? `error: ${r.msg}` : r.msg,
        running: r.running,
        db: resDb.value,
      }
    },
    // plan REAL: ejecuta la consulta en la conexión propia del asistente y se queda solo con el XML del plan (las filas se descartan al llegar)
    planReal: async sql => {
      await useDb()
      const xmls: string[] = []
      let on = false
      const timer = setTimeout(() => void cancel(key), 60_000)
      try {
        await execute(key, 'SET STATISTICS XML ON', undefined, true, server)
        on = true
        await runQuery(key, sql, e => { if (e.kind === 'rows') for (const row of e.rows) if (isPlanXml(row[0])) xmls.push(row[0] as string) }, { db, profile: server, noRetry: true })
      } finally {
        clearTimeout(timer)
        if (on) await execute(key, 'SET STATISTICS XML OFF', undefined, true, server).catch(() => { /* conexión perdida: el SET se va con ella */ })
      }
      if (!xmls.length) throw new Error('No se obtuvo el plan real: la consulta falló o tardó más de 60 s y se canceló')
      return parsePlans(xmls)
    },
  }
}
/** SQL que propone el asistente: se inserta tal cual en el cursor (sin interpretarlo como plantilla de snippet). */
function insertPlain(sql: string) {
  const sel = editor.getSelection()
  const pos = editor.getPosition()
  const range = sel ?? (pos ? new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column) : null)
  if (!range) return
  editor.executeEdits('assistant', [{ range, text: sql, forceMoveMarkers: true }])
  editor.focus()
}
let unlistenTool: (() => void) | undefined

const peek = ref<{ found: Found; sql: string } | null>(null)
async function peekDefinition() {
  const f = await objectAtCursor()
  if (!f) return
  try { peek.value = { found: f, sql: await definitionOf(f, cur.value?.server) } } catch (e) { flash(e instanceof Error ? e.message : String(e)) }
}

function openPeeked() {
  const f = peek.value?.found
  peek.value = null
  if (f) void openFound(f)
}

const refsFor = ref<Found | null>(null)
async function showUsages() {
  const f = await objectAtCursor()
  if (f) refsFor.value = f
}
/** Un objeto de la lista «Dónde se usa»: se abre su definición en una pestaña. */
function openRelated(it: { db: string; schema: string; name: string; type: string }) {
  refsFor.value = null
  void openFound({ db: it.db, schema: it.schema, name: it.name, kind: it.type === 'USER_TABLE' ? 'table' : 'module' })
}

// base elegida, nombre o archivo de una pestaña cambian: se guarda la sesión
watch(() => tabs.value.map(t => `${t.title}|${t.path}|${t.db}|${t.note}`).join('\n'), scheduleSave)
</script>

<template>
  <div class="app">
    <Connections v-if="!connected" @connected="onConnected" @update="installUpdate" />

    <header class="top">
      <span class="logo">SQL</span><b>rust-sms</b>
      <MenuBar :menus="menus" />
      <div v-if="tabProfile" class="pill"><i class="dot" :style="tabProfile.color ? { background: tabProfile.color } : undefined" />{{ tabProfile.name }} <b v-if="tabProfile.prod" class="prodtag">PROD</b> <b v-if="tabProfile.read_only" class="rotag" title="Solo lectura: se rechazan las sentencias que escriben">SOLO LECTURA</b> <small>{{ tabProfile.host }},{{ tabProfile.port }}</small></div>
      <span class="sp" />
      <button v-if="update" class="update" :disabled="updating" @click="installUpdate">{{ updating ? updText : `⬆ Actualizar a ${update.version}` }}</button>
      <button :class="['ghost', { on: showAssistant }]" title="Asistente (Claude): preguntas sobre la base y la consulta (Ctrl+Shift+A)" @click="showAssistant = !showAssistant">✦ Asistente</button>
      <button class="ghost" @click="showOptions = true">⚙ Opciones</button>
      <button class="ghost" @click="switchConn">⇄ Cambiar conexión</button>
    </header>
    <DataCompare v-if="dataCmp" :source="dataCmp.source" :table="dataCmp.table" @close="dataCmp = null; editor.focus()" @open="sql => { dataCmp = null; openTab(sql) }" />
    <CompareResults v-if="showCmpResults" :entries="cmpEntries" @close="showCmpResults = false; editor.focus()" />
    <CopyDb v-if="copyDb" ref="copyRef" :source="copyDb" :resume="copyResume ?? undefined" @close="copyDb = null; copyResume = null; editor.focus()" />
    <SchemaCompare v-if="schemaCmp" :source="schemaCmp.source" @close="schemaCmp = null; editor.focus()" @open="sql => { schemaCmp = null; openTab(sql) }" />
    <MultiTargets v-if="showTargets" :targets="cur?.multi?.targets ?? []" :multi="!!cur?.multi" @apply="applyTargets" @newtab="l => { showTargets = false; openTab('', undefined, { multi: l, title: `Multi (${l.length})` }) }" @clear="applyTargets([])" @close="showTargets = false; editor.focus()" />
    <PromptDialog v-if="pwPrompt" :title="pwPrompt.title" label="Contraseña (solo se recuerda en esta sesión)" value="" secret ok="Conectar" @submit="v => { pwPrompt!.resolve(v); pwPrompt = null }" @cancel="pwPrompt!.resolve(null); pwPrompt = null" />
    <AddServer v-if="showAddServer" :exclude="servers.map(p => p.id)" @close="showAddServer = false" @pick="addServer" />
    <BinVars v-if="showBinVars" :vars="binVars" @close="showBinVars = false; editor.focus()" @save="saveBinVarList" @insert="insertBinVar" />
    <Snippets v-if="snippetSeed !== null" :snippets="snippets" :vars="snippetVars" :seed="snippetSeed" @close="snippetSeed = null; editor.focus()" @save="saveSnippetList" @insert="insertSnippet" @open="(name, sql) => { snippetSeed = null; openTab(toPlain(sql), undefined, { title: name }) }" />
    <TextCompare v-if="textCmp" v-bind="textCmp" @close="textCmp = null; editor.focus()" />
    <DefinitionPeek v-if="peek" :title="`${peek.found.schema}.${peek.found.name} · ${peek.found.db}`" :sql="peek.sql" @close="peek = null; editor.focus()" @open="openPeeked" />
    <DefinitionRefs v-if="refsFor" :db="refsFor.db" :schema="refsFor.schema" :name="refsFor.name" :profile="cur?.server ?? undefined" @close="refsFor = null; editor.focus()" @open="openRelated" />
    <Monitor v-if="showMonitor" :profile="cur?.server ?? undefined" :key="cur?.server ?? ''" @close="showMonitor = false; editor.focus()" />
    <History v-if="showHistory" :entries="history" @close="showHistory = false; editor.focus()" @open="openFromHistory" @insert="insertFromHistory" @remove="removeFromHistory" @clear="clearHistory" />
    <Options v-if="showOptions" @close="showOptions = false; editor.focus()" />
    <ExportQuery v-if="exportJob" :sql="exportJob.sql" :db="exportJob.db" :name="exportJob.name" :profile="exportJob.profile" @close="exportJob = null; editor.focus()" @done="flash" />
    <div v-if="dropHint" class="drop"><span>Suelta aquí para abrir el archivo</span></div>
    <NoteDialog v-if="noteFor !== null" title="Nota de la pestaña" :value="noteValue()" @submit="saveNote" @cancel="noteFor = null" />
    <PromptDialog v-if="renaming" title="Cambiar título" label="Título de la pestaña" :value="tabs.find(t => t.id === renaming)?.title ?? ''" @submit="doRename" @cancel="renaming = null" />
    <ConfirmDialog
      v-if="confirmState"
      :title="confirmState.title"
      :message="confirmState.message"
      :choices="confirmState.choices"
      @choose="v => { confirmState!.resolve(v); confirmState = null }"
    />

    <div class="main">
      <aside v-if="!collapsed" :style="{ width: asideW + 'px' }">
        <div v-for="sv in servers" :key="sv.id" :class="['srv', { folded: folded.has(sv.id) && servers.length > 1 }]">
          <div v-if="servers.length > 1" class="srvbar" :title="`${sv.host},${sv.port}`" @click="toggleFold(sv.id)">
            <span class="chev">{{ folded.has(sv.id) ? '▸' : '▾' }}</span><i class="dot" :style="sv.color ? { background: sv.color } : undefined" /><b>{{ sv.name }}</b>
            <span class="sp" />
            <button v-if="sv.id !== primaryId" class="ghost" title="Quitar este servidor del explorador (las pestañas que lo usan vuelven al servidor activo)" @click.stop="removeServer(sv.id)">×</button>
          </div>
          <Explorer
            v-show="!folded.has(sv.id) || servers.length < 2" :ref="(el: any) => (el ? explorers.set(sv.id, el) : explorers.delete(sv.id))" :connected="connected" :conn-key="sv.id" :profile="sv.id === primaryId ? '' : sv.id" :prod="!!sv.prod" :server="sv.name"
            @open="(sql, db) => openTab(sql, db, { server: asServer(sv.id) })" @export-table="(sql, db, name) => (exportJob = { sql, db, name, profile: asServer(sv.id) ?? undefined })"
            @dbs="v => (dbsBy[sv.id] = v)" @collapse="setCollapsed(true)" @compare="db => (schemaCmp = { source: { profileId: sv.id, db } })" @copy-db="db => (copyDb ? copyRef?.expand() : (copyDb = { profileId: sv.id, db }))"
            @compare-data="(db, table) => (dataCmp = { source: { profileId: sv.id, db }, table })" @dragmove="onDragMove" @dragdrop="onDragDrop"
          />
        </div>
        <button v-if="connected" class="addsrv" title="Agregar otro servidor al explorador" @click="showAddServer = true">＋ Agregar servidor</button>
      </aside>
      <div v-if="!collapsed" class="split" @mousedown.prevent="startSplit" />
      <button v-else class="expand" title="Mostrar explorador" @click="setCollapsed(false)"><svg viewBox="0 0 24 24"><path d="M4 6l6 6-6 6" /><path d="M11 6l6 6-6 6" /></svg></button>

      <section>
        <div class="tabs">
          <TransitionGroup name="tab" tag="div" class="tabs-list">
          <div v-for="t in tabs" :key="t.id" :class="['tab', { on: t.id === active, dragging: t.id === dragTab }]" :title="[t.path, t.note].filter(Boolean).join('\n\n') || undefined" @click="onTabClick(t.id)" @dblclick="startRename(t.id)" @mousedown.left="startTabDrag($event, t.id)" :style="colorOf(t) ? { borderTop: `3px solid ${colorOf(t)}` } : undefined" @mousedown.middle.prevent="requestClose(t.id)" @contextmenu.prevent="tabMenu = { x: $event.clientX, y: $event.clientY, id: t.id }">
            {{ t.title }}<span v-if="t.note" class="note-ico">📝</span><span v-if="t.dirty" class="modified" title="Cambios sin guardar">●</span><span class="x" title="Cerrar (Ctrl+W)" @click.stop="requestClose(t.id)">×</span>
          </div>
          </TransitionGroup>
          <button class="ghost plus" title="Nueva consulta" @click="openTab()">+</button>
          <button class="ghost plus" :class="{ on: showNotes }" title="Bloc de notas" @click="toggleNotes">📝</button>
          <ContextMenu v-if="tabMenu" :x="tabMenu.x" :y="tabMenu.y" :items="tabItems(tabMenu.id)" @close="tabMenu = null" />
        </div>

        <div class="toolbar">
          <button v-if="cur?.running" class="danger" @click="cancelCur">■ Cancelar</button>
          <button v-else class="primary" :disabled="!connected || cur?.lang !== 'sql'" :title="cur?.lang !== 'sql' ? 'Esta pestaña es de solo texto: no se ejecuta' : undefined" @click="run">▶ Ejecutar{{ cur?.multi ? ` en ${cur.multi.targets.length}` : '' }}</button>
          <button v-if="cur?.multi" class="ghost multi" title="Elegir en qué servidores y bases se ejecuta" :disabled="cur.running" @click="openTargets">⛁ {{ cur.multi.targets.length }} destinos</button>
          <select v-if="cur && !cur.multi && connected" :value="cur.server ?? primaryId" :disabled="cur.running || cur.tran > 0" :title="cur.tran > 0 ? 'Termina la transacción abierta antes de cambiar de servidor' : 'Servidor de esta pestaña'" @change="onServer">
            <option v-for="sv in servers" :key="sv.id" :value="sv.id">{{ sv.name }}</option>
            <option value="__add">＋ Agregar servidor…</option>
          </select>
          <select v-if="cur && !cur.multi" v-model="cur.db" :disabled="!connected || cur.running" title="Base de datos" @change="changeDb">
            <option v-if="!cur.db" value="">(base actual)</option>
            <option v-for="d in dbs.filter(d => !isSysDb(d))" :key="d" :value="d">{{ d }}</option>
            <optgroup label="Sistema"><option v-for="d in dbs.filter(isSysDb)" :key="d" :value="d">{{ d }}</option></optgroup>
          </select>
          <button class="ghost" :disabled="!connected || cur?.lang !== 'sql' || cur?.running || !!cur?.multi" title="Ejecuta la consulta de nuevo y la escribe a un archivo CSV o JSON, sin el tope de filas" @click="openExportQuery">Exportar consulta…</button>
          <button class="ghost" :disabled="!connected || cur?.lang !== 'sql' || cur?.running || !!cur?.multi" title="Muestra el plan de ejecución estimado sin ejecutar la consulta (Ctrl+L)" @click="showEstimated">Plan estimado</button>
          <button :class="['ghost', { on: statsOn }]" title="Si está activo, al ejecutar (F5) se miden las lecturas por tabla (IO) y los tiempos (TIME), en la pestaña Estadísticas" @click="statsOn = !statsOn">Estadísticas {{ statsOn ? '✓' : '' }}</button>
          <button :class="['ghost', { on: actualPlan }]" title="Si está activo, al ejecutar (F5) se guarda además el plan con las filas y tiempos reales, en la pestaña Plan junto a los resultados (Ctrl+M)" @click="actualPlan = !actualPlan">Plan real {{ actualPlan ? '✓' : '' }}</button>
          <span class="hint">F5 o Ctrl+Enter · ejecuta la selección, o todo si no hay</span>
        </div>

        <div ref="host" class="editor" />

        <div v-if="!resCollapsed" class="hsplit" title="Arrastra para cambiar la altura · doble clic para contraer" @mousedown.prevent="startHSplit" @dblclick="setResCollapsed(true)" />
        <div :class="['results', { collapsed: resCollapsed }]" :style="resCollapsed ? undefined : { height: resH + 'px' }">
          <div v-if="cur?.multi && !resCollapsed" class="targets">
            <button v-for="g in cur.multi.targets" :key="targetKey(g)" :class="['ghost', { on: targetKey(g) === cur.multi.active }]" :title="targetLabel(g)" @click="cur.multi.active = targetKey(g)">
              <i :class="['st', cur.multi.results[targetKey(g)]?.running ? 'run' : cur.multi.results[targetKey(g)]?.err ? 'bad' : cur.multi.results[targetKey(g)]?.msg ? 'ok' : '']" />{{ targetLabel(g) }}
            </button>
            <span class="sp" />
            <button class="ghost" :disabled="cmpEntries.length < 2" title="Compara el resultado entre dos destinos: filas distintas, que faltan o que sobran" @click="showCmpResults = true">⇄ Comparar resultados</button>
          </div>
          <ContextMenu v-if="setMenu" :x="setMenu.x" :y="setMenu.y" :items="setItems(setMenu.i)" @close="setMenu = null" />
          <div class="sets">
            <button class="ghost tog" :title="resCollapsed ? 'Mostrar resultados' : 'Contraer resultados'" @click="setResCollapsed(!resCollapsed)">{{ resCollapsed ? '▴' : '▾' }}</button>
            <template v-if="res && (res.sets.length || res.msgs.length || res.plan || res.stats)">
              <button
                v-for="(s, i) in res.sets"
                :key="i"
                :class="['ghost', { on: !resCollapsed && res.view === 'grid' && i === res.sel }]"
                @click="res.sel = i; res.view = 'grid'; setResCollapsed(false)"
                @contextmenu.prevent="setMenu = { x: $event.clientX, y: $event.clientY, i }"
              >Resultado {{ i + 1 }} <small>{{ s.n }}</small></button>
              <button :class="['ghost', { on: !resCollapsed && res.view === 'msgs' }]" @click="res.view = 'msgs'; setResCollapsed(false)">
                Mensajes <small v-if="res.msgs.length">{{ res.msgs.length }}</small>
              </button>
              <button v-if="res.stats" :class="['ghost', { on: !resCollapsed && res.view === 'stats' }]" @click="res.view = 'stats'; setResCollapsed(false)">Estadísticas</button>
              <button v-if="res.plan" :class="['ghost', { on: !resCollapsed && res.view === 'plan' }]" @click="res.view = 'plan'; setResCollapsed(false)">Plan <small>{{ res.plan.kind }}</small></button>
            </template>
            <span v-else class="muted">Resultados</span>
            <span class="sp" />
            <button v-if="res && (res.sets.length || res.msgs.length)" class="ghost" title="Copiar todos los resultados (con encabezados, separados por tabulaciones) y los mensajes" @click="copyResults">⧉ Copiar todo</button>
            <template v-if="res?.sets[res.sel]">
              <span class="muted">Exportar</span>
              <button class="ghost" :disabled="exporting || cur?.running" title="Exportar el resultado a CSV" @click="doExport('csv')">⤓ CSV</button>
              <button class="ghost" :disabled="exporting || cur?.running" title="Exportar el resultado a JSON" @click="doExport('json')">⤓ JSON</button>
            </template>
          </div>
          <template v-if="!resCollapsed">
            <template v-if="res && (res.sets.length || res.msgs.length || res.plan || res.stats)">
              <div v-if="res.view === 'stats' && res.stats" class="grid-wrap">
                <StatsView :stats="res.stats" />
              </div>
              <div v-else-if="res.view === 'plan' && res.plan" class="grid-wrap">
                <PlanView :xmls="res.plan.xmls" :kind="res.plan.kind" @open="sql => openTab(sql)" />
              </div>
              <div v-else-if="res.view === 'msgs'" class="msgs">
                <div v-for="(m, i) in res.msgs" :key="i" :class="{ bad: m.error, warn: m.warn, link: m.line }" :title="m.line ? `Doble clic para ir a la línea ${m.line} del editor` : undefined" @dblclick="m.line && goToLine(m.line)">{{ m.text }}</div>
              </div>
              <div v-else-if="res.sets[res.sel]" class="grid-wrap">
                <GridHost :rs="res.sets[res.sel]" :running="cur?.running" :apply="applyGridEdits" :sql="cur!.lastSql" :db="resDb" :server="cur?.server ?? undefined" :key="active + (cur?.multi?.active ?? '') + res.sel" @open="openText" @notify="flash" />
              </div>
            </template>
            <div v-else class="msg">{{ cur?.running ? 'Ejecutando…' : 'Escribe una consulta y pulsa F5' }}</div>
          </template>
        </div>
      </section>
      <div v-if="showNotes" class="split" @mousedown.prevent="startNotesSplit" />
      <NotesPanel v-if="showNotes" :style="{ width: notesW + 'px' }" v-model:notes="notes" :tab-notes="tabNotes" :selection="editorSelection" :confirm="(t, m) => ask(t, m, [{ label: 'Cancelar', value: 'no' }, { label: 'Eliminar', value: 'si', danger: true }]).then(v => v === 'si')" @insert="insertNote" @open-tab="id => { activate(id); noteFor = id }" @close="toggleNotes" />
      <Assistant v-if="assistantMounted" v-show="showAssistant" :conn="tabProfile?.name ?? ''" :db="cur?.db ?? ''" :policy="(tabProfile?.assistant ?? 'schema') as Policy" :prod="!!tabProfile?.prod" @close="showAssistant = false; editor.focus()" @insert="insertPlain" @open="sql => openTab(sql)" />
    </div>

    <footer class="status" :style="tabProfile?.color ? { background: tabProfile.color } : undefined">
      <span><i :class="['dot', { off: !connected }]" />{{ tabProfile ? tabProfile.name : 'Sin conexión' }}</span>
      <span v-if="cur?.db">▤ {{ cur.db }}</span>
      <span v-if="cur?.tran" class="tran" title="La conexión de esta pestaña tiene una transacción sin confirmar: haz COMMIT o ROLLBACK">⚠ Transacción abierta ({{ cur.tran }})</span>
      <span class="sp" />
      <span v-if="selLines">{{ selLines }} {{ selLines === 1 ? 'línea seleccionada' : 'líneas seleccionadas' }}</span>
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
.logo { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 6px; background: var(--accent); color: var(--on-accent); font-weight: 700; font-size: 10px; }
.update { margin-right: 8px; padding: 3px 12px; border-radius: 14px; background: var(--accent, #3b82f6); color: var(--on-accent); border: 0; cursor: pointer; }
.update:disabled { opacity: .6; cursor: default; }
.pill { display: flex; align-items: center; margin-left: 12px; padding: 3px 12px; border: 1px solid var(--border); border-radius: 14px; background: var(--bg); }
.rotag { margin-left: 6px; padding: 0 6px; border-radius: 3px; background: var(--accent); color: var(--on-accent); font-size: 10px; }
.prodtag { margin-left: 6px; padding: 0 6px; border-radius: 3px; background: #b91c1c; color: #fff; font-size: 10px; }
.pill small { margin-left: 6px; color: var(--muted); }

.main { display: flex; flex: 1; min-height: 0; }
aside { display: flex; flex: none; flex-direction: column; overflow: hidden; background: var(--panel); }
.srv { display: flex; flex: 1 1 0; flex-direction: column; min-height: 0; overflow: hidden; }
.srv.folded { flex: none; }
.srvbar { cursor: pointer; user-select: none; }
.srvbar .chev { width: 10px; color: var(--muted); }
.srv + .srv { border-top: 2px solid var(--border); }
.srv > :deep(.tree) { flex: 1; min-height: 0; height: auto; }
.srvbar { flex: none; display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 8px; background: var(--bg); border-bottom: 1px solid var(--border); font-size: 12px; }
.srvbar .dot { margin: 0; }
.srvbar button { padding: 0 6px; }
.addsrv { flex: none; margin: 4px 8px; padding: 4px; border: 1px dashed var(--border); border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; }
.addsrv:hover { color: var(--text); border-color: var(--accent); }
.split { flex: none; width: 4px; cursor: col-resize; background: var(--border); }
.split:hover { background: var(--accent); }
.expand svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.expand { flex: none; width: 28px; padding: 0; border: 0; border-right: 1px solid var(--border); border-radius: 0; background: var(--panel); }
section { display: flex; flex: 1; flex-direction: column; min-width: 0; }

.tabs { display: flex; align-items: flex-end; gap: 2px; padding: 6px 8px 0; background: var(--panel); border-bottom: 1px solid var(--border); }
.tab { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border: 1px solid transparent; border-bottom: 0; border-radius: 6px 6px 0 0; color: var(--muted); cursor: pointer; }
.tab:hover { background: var(--hover); }
.tabs-list { display: flex; align-items: flex-end; gap: 2px; }
.tab { user-select: none; }
.note-ico { font-size: 11px; }
.tab-move { transition: transform .15s; }
.tab.dragging { background: var(--hover); box-shadow: 0 4px 12px rgba(0,0,0,.35); outline: 1px solid var(--accent); cursor: grabbing; position: relative; z-index: 1; }
.tab.on { margin-bottom: -1px; background: var(--bg); border-color: var(--border); border-top: 2px solid var(--accent); color: var(--text); }
.modified { margin-left: -2px; color: var(--accent); font-size: 10px; }
.drop { position: absolute; inset: 0; z-index: 40; display: grid; place-items: center; background: rgba(11, 27, 51, 0.8); border: 2px dashed var(--accent); pointer-events: none; }
.drop span { padding: 10px 18px; border-radius: 8px; background: var(--panel); font-size: 15px; }
.vsep { align-self: stretch; width: 1px; margin: 2px 4px; background: var(--border); }
.x { opacity: 0.5; font-size: 15px; line-height: 1; }
.x:hover { opacity: 1; color: var(--danger); }
.plus { align-self: center; padding: 2px 9px; font-size: 16px; }

.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 6px 10px; background: var(--panel); border-bottom: 1px solid var(--border); }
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
.targets { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; border-bottom: 1px solid var(--border); background: var(--panel2); }
.targets .st { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--muted); }
.targets .st.ok { background: #3fb97b; }
.targets .st.bad { background: var(--danger); }
.targets .st.run { background: var(--accent); animation: pulse 1s infinite; }
@keyframes pulse { 50% { opacity: 0.3; } }
.toolbar button { white-space: nowrap; }
.toolbar .on { background: var(--accent-bg); border-color: var(--accent); }
.sets { align-items: center; }
.sets small, .muted { margin-left: 4px; color: var(--muted); }
.msgs { flex: 1; padding: 10px 14px; overflow: auto; font: 13px/1.6 Consolas, monospace; white-space: pre-wrap; user-select: text; }
.msgs .bad { color: var(--danger); }
.msgs .link { cursor: pointer; }
.msgs .link:hover { text-decoration: underline; }
.msgs .warn { color: var(--warn-fg); }
.msg { flex: 1; margin: 0; padding: 16px; overflow: auto; color: var(--muted); font: 13px Consolas, monospace; white-space: pre-wrap; }
.msg.bad { color: var(--danger); }

.status { display: flex; align-items: center; gap: 18px; height: 24px; padding: 0 12px; background: var(--accent); color: var(--on-accent); font-size: 12px; }
.status .bad { font-weight: 600; }
.status .tran { padding: 0 8px; border-radius: 3px; background: var(--warn-fg); color: #000; font-weight: 600; }
.status .dot { background: var(--on-accent); }
.status .dot.off { background: color-mix(in srgb, var(--on-accent) 50%, transparent); }
</style>
