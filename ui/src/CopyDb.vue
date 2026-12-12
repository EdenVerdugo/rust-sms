<script setup lang="ts">
// Copiar una base a otra conexión (p. ej. producción → desarrollo) leyendo por una y escribiendo por la otra: no hace falta acceso al disco de los servidores.
// Crea las tablas, carga los datos por páginas (con máscara opcional en columnas de texto) y al final agrega índices, claves foráneas, CHECK y módulos.
//
// Resistente a cortes: cada página se carga en una transacción, así que el destino siempre tiene un prefijo ordenado de lo copiado y se retoma desde su llave máxima.
// Ante un corte de red reintenta solo (hasta MAX_OUTAGE_MS); se puede pausar; y el trabajo se guarda en disco para retomarlo si se cierra la aplicación.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ackRows, bulkWrite, cancel, closeTab, copyJobSave, execute, listProfiles, run as stream, unlockProfile, type Profile } from './api'
import { BATCH_CHARS, MAX_QUEUE_CHARS, MAX_BATCH, fmtClock, bulkEligible, buildExtras, diffKeys, extrasSql, fkLevels, hashPageSql, lookupSql, rowsByKeySql, splitRows, updateBatches, verifyProblem, verifySql, type ExtraObj, MIN_BATCH, MAX_STMT_ROWS, PAGE, columnHint, copyCols, countSql, dropTableSql, emptyTableSql, ensureSchema, fmtSize, makeMasker, maskedColumns, maxKeySql, orderModules, pageBatches, pageKey, pageSize, pageSql, parseBatch, probeSql, resumeKey, rowChars, seededRand, sortTables, tableExistsSql, whereError, type SortKey } from './copydb'
import { IDLE_STREAM_MS, MAX_OUTAGE_MS, NetTimeout, RETRY_S, WATCHDOG_MS, fmtDuration, isNetworkError, newJobId, newSeed, tableComplete, type CopyJob, type TableState } from './copyjob'
import DbPicker from './DbPicker.vue'
import type { Target } from './multi'
import { buildSnapshot, diffSchemas, schemaSql, type Snapshot } from './schemacmp'
import { alterFromCreate, fullName, scriptCreateTableOnly, scriptTableExtras, type TableDdl } from './scriptgen'

// resume: trabajo guardado en disco (la app se cerró o se cortó la red a mitad de una copia): el diálogo abre minimizado y ofrece retomarlo
const props = defineProps<{ source: Target; resume?: CopyJob }>()
const emit = defineEmits<{ close: [] }>()

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")
const S = '_copy::src', D = '_copy::dst', M = '_copy::mst', ADJ = '_copy::adj'
const MAX_PAR = 8 // tablas a la vez: cada una usa su propio par de conexiones (origen y destino)
const tabsOf = (w: number) => (w ? { S: `${S}#${w}`, D: `${D}#${w}` } : { S, D })

// where: filtro (condición WHERE) de las filas a copiar; wcount: filas que lo cumplen, tras «Probar y contar» (null = sin contar); open: editor del filtro abierto
// st/copied/extras: avance de la copia (ver TableState); copied = filas ya cargadas; extras = índices, claves foráneas y CHECK ya creados
interface Row { key: string; ddl: TableDdl; count: number; mb: number; on: boolean; data: boolean; where: string; wcount: number | null; open: boolean; busy: boolean; werr: string; st: TableState; copied: number; extras: boolean }
interface Info { dataMb: number; logMb: number; collation: string; compat: string; recovery: string }
const info = ref<Info | null>(null)
const batch = ref(String(PAGE)) // filas por lote (lectura e INSERT); lo recomendado sirve para la mayoría de redes
// el último valor válido manda (se puede estar escribiendo «5» camino a «500» mientras corre la copia)
let lastBatch = PAGE
const batchN = computed(() => { const v = parseBatch(batch.value); if (v !== null) lastBatch = v; return lastBatch })
const mini = ref(!!props.resume) // segundo plano: el diálogo se reduce a una tarjeta y se puede seguir trabajando
const profiles = ref<Profile[]>([])
const dst = ref<Target | null>(props.resume?.dst ?? null)
const newDb = ref(props.resume?.newDb ?? '')
const replace = ref(props.resume?.replace ?? false)
const withModules = ref(props.resume?.withModules ?? true)
const syncMode = ref(props.resume?.sync ?? false) // destino existente: solo agrega las filas nuevas y actualiza las cambiadas (no borra nada)
const parallel = ref(props.resume?.parallel ?? '1')
const parallelValid = computed(() => (/^\d+$/.test(parallel.value.trim()) && Number(parallel.value) >= 1 && Number(parallel.value) <= MAX_PAR ? Number(parallel.value) : null))
let lastPar = 1
const parallelN = computed(() => { const v = parallelValid.value; if (v !== null) lastPar = v; return lastPar })
const bulkOn = ref(props.resume?.bulk ?? true) // carga masiva (INSERT BULK de TDS) en las tablas cuyos tipos lo admiten; el resto usa INSERT
const verifyOn = ref(true) // al terminar, comparar filas y contenido por tabla y el esquema contra el origen
const extras = ref<ExtraObj[]>([]) // tipos, secuencias y sinónimos del origen
const maskTerms = ref(props.resume?.maskTerms ?? 'tel, cel, movil, phone, mail, correo')
const maxRows = ref(props.resume?.maxRows ?? '')
const filter = ref('')
const rows = ref<Row[]>([])
const snap = ref<Snapshot | null>(null)
const loading = ref(true)
const loadErr = ref('')

const phase = ref<'setup' | 'running' | 'done' | 'pending'>(props.resume ? 'pending' : 'setup')
const status = ref('')
const paused = ref(false)
const netMsg = ref('') // «Sin conexión… reintentando en N s»: mientras hay un corte de red
const needPw = ref<Profile | null>(null) // conexión guardada sin contraseña en esta sesión (al retomar tras reabrir la app)
const pw = ref('')
const resumeErr = ref('')
const dbReady = ref(props.resume?.dbReady ?? false)
const modsDone = ref(props.resume?.modsDone ?? false)
const jobActive = ref(false) // hay un trabajo iniciado (se guarda en disco hasta que termine sin pendientes)
let jobId = props.resume?.id ?? '', startedAt = props.resume?.started ?? 0, maskSeed = props.resume?.maskSeed ?? 0

const limitN = computed(() => (maxRows.value && Number(maxRows.value) > 0 ? Number(maxRows.value) : Infinity))
// lo que de verdad se copiará de una tabla: nada si no está marcada o sin «datos» (solo estructura); con tope de filas, la parte proporcional del peso
// con filtro contado, las filas son las que lo cumplen y el peso se escala igual; sin contar, el filtro no se estima (queda el total como cota)
const baseRows = (r: Row) => (r.where.trim() && r.wcount !== null ? r.wcount : r.count)
const effRows = (r: Row) => (r.on && r.data ? Math.min(baseRows(r), limitN.value) : 0)
const effMb = (r: Row) => {
  if (!r.on || !r.data || !r.count) return r.on && r.data ? r.mb : 0
  return (r.mb * Math.min(baseRows(r), limitN.value)) / r.count
}
const rowsTotal = computed(() => rows.value.reduce((a, r) => a + effRows(r), 0))
const rowsDone = computed(() => rows.value.reduce((a, r) => a + (r.on ? r.copied : 0), 0))
const log = ref<{ ok: boolean; text: string }[]>(props.resume?.log ?? [])

const srcP = computed(() => profiles.value.find(p => p.id === props.source.profileId))
const dstP = computed(() => profiles.value.find(p => p.id === dst.value?.profileId))
const dstDb = computed(() => newDb.value.trim() || dst.value?.db || '')
// el orden de la lista es también el orden de copia: por defecto las más livianas primero (terminan pronto) y las pesadas al final
const sortKey = ref<SortKey>('mb')
const sortDir = ref<1 | -1>(1)
const sortBy = (k: SortKey) => { if (sortKey.value === k) sortDir.value = sortDir.value === 1 ? -1 : 1; else { sortKey.value = k; sortDir.value = k === 'name' ? 1 : -1 } } // filas y peso: primero las más grandes
const arrow = (k: SortKey) => (sortKey.value === k ? (sortDir.value === 1 ? ' ▲' : ' ▼') : '')
const shown = computed(() => sortTables(rows.value, sortKey.value, sortDir.value).filter(r => r.ddl.name.toLowerCase().includes(filter.value.toLowerCase()) || r.ddl.schema.toLowerCase().includes(filter.value.toLowerCase())))
const chosen = computed(() => rows.value.filter(r => r.on))
const masked = computed(() => chosen.value.filter(r => r.data).flatMap(r => maskedColumns(r.ddl, maskTerms.value).map(i => `${r.ddl.name}.${copyCols(r.ddl)[i].name}`)))
const label = (r: Row) => `${r.ddl.schema}.${r.ddl.name}`
const totalRows = computed(() => rows.value.reduce((a, r) => a + r.count, 0))
const totalMb = computed(() => rows.value.reduce((a, r) => a + r.mb, 0))
const biggest = computed(() => [...rows.value].sort((a, b) => b.mb - a.mb).slice(0, 5).filter(r => r.mb > 0))
const copyMb = computed(() => rows.value.reduce((a, r) => a + effMb(r), 0))
// avance en GB: el peso de cada tabla (datos e índices en el origen) por la fracción de sus filas ya revisadas; es una estimación, no los bytes del cable
const doneMb = computed(() => rows.value.reduce((a, r) => { const n = effRows(r); return a + (n ? effMb(r) * (r.st === 'done' ? 1 : Math.min(1, r.copied / n)) : 0) }, 0))
// tiempo que lleva corriendo (sin contar pausas ni el tiempo con la aplicación cerrada); se guarda en el trabajo para seguir contando al retomar
const activeMs = ref(props.resume?.elapsedMs ?? 0)
let lastTick = Date.now()
const ticker = setInterval(() => { const now = Date.now(); if (phase.value === 'running' && !paused.value) activeMs.value += now - lastTick; lastTick = now }, 1000)
const dataTables = computed(() => chosen.value.filter(r => r.data).length)
const copyRows = computed(() => rowsTotal.value)

const blocked = computed(() => {
  if (!dst.value || !dstDb.value) return 'Elige la conexión y la base destino.'
  if (/[\]'"]/.test(dstDb.value)) return 'Nombre de base inválido.'
  if (dstP.value?.prod) return 'El destino es PRODUCCIÓN: no se copia hacia ahí.'
  if (dstP.value?.read_only) return 'El destino es de solo lectura.'
  if (dst.value.profileId === props.source.profileId && dstDb.value.toLowerCase() === props.source.db.toLowerCase()) return 'El origen y el destino son la misma base.'
  if (maxRows.value && !(Number(maxRows.value) > 0)) return 'El tope de filas debe ser un número positivo (o vacío para todas).'
  for (const r of chosen.value) { const e = r.data && whereError(r.where); if (e) return `Filtro de ${label(r)}: ${e}` }
  if (syncMode.value && newDb.value.trim()) return 'Sincronizar necesita un destino que ya exista: quita el nombre de la base nueva.'
  if (parallelValid.value === null) return `Las tablas en paralelo deben ser un entero entre 1 y ${MAX_PAR}.`
  if (parseBatch(batch.value) === null) return `El tamaño de lote debe ser un entero entre ${MIN_BATCH} y ${MAX_BATCH.toLocaleString()}.`
  if (!chosen.value.length && !withModules.value) return 'No hay nada que copiar.'
  return ''
})

/** Lee del origen el esquema, el tamaño y la información de la base; si hay un trabajo pendiente, le aplica su avance. */
async function loadSource() {
  loading.value = true; loadErr.value = ''
  try {
    const db = props.source.db, id = props.source.profileId
    const D_ = q(db), T_ = `${D_}.sys.tables t JOIN ${D_}.sys.schemas s ON s.schema_id = t.schema_id`
    const [sets, counts, files, meta, xsets] = await Promise.all([
      execute(S, schemaSql(db), db, undefined, id),
      // filas y tamaño por tabla; sin VIEW DATABASE STATE se cae a las filas de sys.partitions (sin tamaño)
      execute(S, `SELECT s.name, t.name, SUM(CASE WHEN ps.index_id IN (0, 1) THEN ps.row_count END), SUM(ps.reserved_page_count) * 8.0 / 1024 FROM ${T_} JOIN ${D_}.sys.dm_db_partition_stats ps ON ps.object_id = t.object_id WHERE t.is_ms_shipped = 0 GROUP BY s.name, t.name`, db, undefined, id)
        .catch(() => execute(S, `SELECT s.name, t.name, SUM(p.rows), 0 FROM ${T_} JOIN ${D_}.sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) WHERE t.is_ms_shipped = 0 GROUP BY s.name, t.name`, db, undefined, id)).catch(() => []),
      execute(S, `SELECT SUM(CASE WHEN type = 0 THEN size END) * 8.0 / 1024, SUM(CASE WHEN type = 1 THEN size END) * 8.0 / 1024 FROM ${D_}.sys.database_files`, db, undefined, id).catch(() => []),
      execute(S, `SELECT collation_name, compatibility_level, recovery_model_desc FROM sys.databases WHERE name = N'${lit(db)}'`, db, undefined, id).catch(() => []),
      execute(S, extrasSql(db), db, undefined, id).catch(() => []), // sin permisos o versión vieja: se copia sin ellos
    ])
    extras.value = buildExtras(xsets)
    snap.value = buildSnapshot(db, sets)
    const n = new Map((counts[0]?.rows ?? []).map(r => [`${r[0]}.${r[1]}`.toLowerCase(), { rows: Number(r[2]), mb: Number(r[3] ?? 0) }]))
    rows.value = [...snap.value.tables].sort(([a], [b]) => a.localeCompare(b)).map(([key, ddl]) => ({ key, ddl, count: n.get(key)?.rows ?? 0, mb: n.get(key)?.mb ?? 0, on: true, data: true, where: '', wcount: null, open: false, busy: false, werr: '', st: 'pending' as TableState, copied: 0, extras: false }))
    const f = files[0]?.rows[0], m = meta[0]?.rows[0]
    if (f || m) info.value = { dataMb: Number(f?.[0] ?? 0), logMb: Number(f?.[1] ?? 0), collation: String(m?.[0] ?? ''), compat: String(m?.[1] ?? ''), recovery: String(m?.[2] ?? '') }
    if (props.resume) applyJobRows(props.resume)
  } catch (e) {
    loadErr.value = String(e)
    if (loadErr.value === 'PASSWORD_REQUIRED') needPw.value = srcP.value ?? null
  } finally { loading.value = false }
}

/** Devuelve a cada tabla lo que tenía el trabajo guardado: marcas, filtros y avance. Las tablas que ya no existen en el origen se ignoran. */
function applyJobRows(job: CopyJob) {
  const by = new Map(job.tables.map(t => [t.key, t]))
  for (const r of rows.value) {
    const t = by.get(r.key)
    if (!t) { r.on = false; continue }
    Object.assign(r, { on: t.on, data: t.data, where: t.where, wcount: t.wcount, count: t.count || r.count, mb: t.mb || r.mb, st: t.st, copied: t.copied, extras: t.extras })
  }
}

onMounted(async () => {
  try { profiles.value = (await listProfiles()).profiles } catch { /* se verá al intentar conectar */ }
  await loadSource()
})
onUnmounted(() => { clearInterval(ticker); for (let w = 0; w < MAX_PAR; w++) { void closeTab(tabsOf(w).S); void closeTab(tabsOf(w).D) } void closeTab(M); void closeTab(ADJ) })

// ---------- ajustar la copia en marcha ----------

const adjFilter = ref('')
const adjust = computed(() => rows.value.filter(r => r.st !== 'done' && r.st !== 'skipped' && (r.ddl.name + '.' + r.ddl.schema).toLowerCase().includes(adjFilter.value.toLowerCase())))
const stText = (r: Row) => (!r.on ? 'omitida' : { pending: 'pendiente', creating: 'creando', created: 'sin empezar', copying: 'copiando', failed: 'con error', done: 'lista', skipped: 'omitida' }[r.st])
/** Se puede omitir lo que aún no empezó (o falló); con la copia corriendo no se vuelve a incluir una omitida (ya pasó su turno): eso se hace al reanudar. */
const canToggle = (r: Row) => (r.on ? r.st === 'pending' || r.st === 'created' || r.st === 'failed' : phase.value !== 'running')
const adjusting = ref(false)
async function toggleTable(r: Row, on: boolean) {
  if (!canToggle(r)) return
  r.on = on
  if (!on) {
    say(true, `${label(r)}: omitida por el usuario.`)
    // la tabla vacía que ya se creó en el destino se quita (solo las creadas por esta copia, nunca al sincronizar con un destino existente)
    if (r.st === 'created' && !syncMode.value && dst.value) {
      adjusting.value = true
      try { await execute(ADJ, dropTableSql(r.ddl), dstDb.value, true, dst.value.profileId); r.st = 'pending' } catch (e) { say(false, `${label(r)}: no se pudo quitar del destino (queda vacía). ${e}`) } finally { adjusting.value = false }
    }
  }
  persist(true)
}
watch([batch, parallel], () => persist()) // el cambio queda en el trabajo guardado

const setAll = (on: boolean) => { for (const r of shown.value) r.on = on }

/** «Probar y contar»: valida el filtro en el origen y cuenta las filas que lo cumplen (una consulta; en tablas grandes puede tardar). */
async function testFilter(r: Row) {
  r.werr = ''; r.wcount = null
  const w = r.where.trim()
  if (!w) return
  r.werr = whereError(w) ?? ''
  if (r.werr) return
  r.busy = true
  try {
    const [rs] = await execute(S, countSql(r.ddl, w), props.source.db, undefined, props.source.profileId)
    r.wcount = Number(rs.rows[0][0])
  } catch (e) {
    const msg = String(e)
    // «nombre de columna no válido»: se muestra qué columnas tiene realmente esa tabla en el origen (y si es cuestión de mayúsculas)
    if (!/Msg 207\b|nombre de columna|Invalid column/i.test(msg)) r.werr = msg
    else {
      const cur = await execute(S, 'SELECT DB_NAME()', props.source.db, undefined, props.source.profileId).then(x => String(x[0]?.rows[0]?.[0] ?? '?'), () => '?') // base en la que corrió de verdad
      r.werr = `${msg}\nTabla consultada: ${fullName(r.ddl.schema, r.ddl.name)} · la conexión estaba en la base «${cur}»${cur.toLowerCase() === props.source.db.toLowerCase() ? '' : ` (¡no es «${props.source.db}»!)`}. ${columnHint(w, r.ddl.columns.map(c => c.name), /_CS_/i.test(info.value?.collation ?? ''))}`
    }
  } finally { r.busy = false }
}
const editFilter = (r: Row) => { r.wcount = null; r.werr = '' } // al editar, el conteo anterior ya no vale
const addColumn = (r: Row, name: string) => { r.where = `${r.where.trim() ? r.where.trimEnd() + ' ' : ''}${/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : q(name)}`; editFilter(r) }
const filtered = computed(() => chosen.value.filter(r => r.data && r.where.trim()).length)
const say = (ok: boolean, text: string) => log.value.push({ ok, text })

// ---------- persistencia del trabajo ----------

function snapshotJob(): CopyJob {
  return {
    v: 1, id: jobId, started: startedAt, updated: Date.now(), source: { ...props.source }, dst: { ...dst.value! }, dstDb: dstDb.value, newDb: newDb.value, replace: replace.value, withModules: withModules.value,
    maskTerms: maskTerms.value, maxRows: maxRows.value, batch: batch.value, sync: syncMode.value, parallel: parallel.value, bulk: bulkOn.value, elapsedMs: activeMs.value, maskSeed, dbReady: dbReady.value, modsDone: modsDone.value,
    tables: rows.value.map(r => ({ key: r.key, on: r.on, data: r.data, where: r.where, wcount: r.wcount, count: r.count, mb: r.mb, st: r.st, copied: r.copied, extras: r.extras, ...(running.has(r.key) ? { active: true } : {}) })),
    log: log.value.slice(-300),
  }
}
const running = new Set<string>() // tablas que un trabajador está copiando ahora: se guardan para saber cuáles estaban en curso si la app se cae
let persistAt = 0
// los guardados van en cola: dos invocaciones concurrentes podrían llegar desordenadas y dejar en disco un avance viejo (o un trabajo ya terminado)
let saving: Promise<unknown> = Promise.resolve()
const save = (json: string) => { saving = saving.then(() => copyJobSave(json)).catch(() => {}) }
/** Guarda el avance en disco (como mucho cada 2 s, salvo `force`): si se cierra la aplicación o se corta la red, el trabajo se retoma desde aquí. */
function persist(force = false) {
  if (!jobActive.value) return
  const now = Date.now()
  if (!force && now - persistAt < 2000) return
  persistAt = now
  save(JSON.stringify(snapshotJob()))
}
const clearJob = () => { jobActive.value = false; save('') }

// ---------- ejecución con reintentos ----------

const CANCELLED = new Error('cancelado')
/** El corte de red duró más que MAX_OUTAGE_MS: se detiene (el avance queda guardado y se puede reanudar). */
class Outage extends Error {}
let cancelled = false
let aborting = false // un trabajador falló con un error que corta la copia entera: los demás se detienen en su siguiente petición
const halted = () => cancelled || aborting
let skipWait = false
let failSince = 0 // desde cuándo falla la red sin que haya avance (0 = no falla)
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/\s+/g, ' ').slice(0, 200)
const stops = (e: unknown) => e === CANCELLED || e instanceof Outage // errores que cortan la copia entera

/** Punto de pausa y de cancelación: se pasa antes de cada petición. */
async function gate() {
  while (paused.value && !halted()) await sleep(250)
  if (halted()) throw CANCELLED
}
/** Si la petición no responde en `ms` (VPN caída sin error), la cancela y falla como corte de red para que se reconecte. */
function guard<T>(tab: string, p: Promise<T>, ms = WATCHDOG_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => { void cancel(tab); reject(new NetTimeout()) }, ms)
    p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}
const progressed = () => { failSince = 0; netMsg.value = '' }
/** Espera RETRY_S s mostrando la cuenta regresiva; «Reintentar ahora» la salta. */
async function backoff(what: string, e: unknown, attempt: number) {
  if (!failSince) failSince = Date.now()
  if (Date.now() - failSince > MAX_OUTAGE_MS) throw new Outage(`Sin conexión desde hace más de ${fmtDuration(MAX_OUTAGE_MS)}: ${errText(e)}`)
  persist(true)
  // el primer reintento es rápido (una conexión inactiva cortada se recupera casi al instante); después, cada RETRY_S
  for (let s = attempt === 1 ? 3 : attempt === 2 ? 10 : RETRY_S; s > 0 && !skipWait && !halted(); s--) {
    netMsg.value = `Sin conexión (${what}): reintentando en ${s} s · intento ${attempt} · caída hace ${fmtDuration(Date.now() - failSince)} — ${errText(e)}`
    await sleep(1000)
  }
  skipWait = false
}
/** Ejecuta `fn` y, ante un corte de red, espera y la repite. `fn` debe poder repetirse: vuelve a leer el estado real del destino. */
async function retrying<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await gate()
    try { return await fn() } catch (e) {
      if (halted()) throw CANCELLED
      if (!isNetworkError(e)) throw e
      await backoff(what, e, attempt)
    }
  }
}

/** ¿Están al alcance las dos conexiones? Si falta la contraseña de alguna (app reabierta), la pide; un corte de red no impide intentar: se reintenta solo. */
async function accessOk(): Promise<boolean> {
  for (const id of new Set([props.source.profileId, dst.value!.profileId])) {
    try { await execute(M, 'SELECT 1', undefined, undefined, id) } catch (e) {
      if (String(e) === 'PASSWORD_REQUIRED') { needPw.value = profiles.value.find(p => p.id === id) ?? null; return false }
    }
  }
  return true
}
async function unlock() {
  if (!needPw.value) return
  resumeErr.value = ''
  try {
    await unlockProfile(needPw.value.id, pw.value)
    pw.value = ''; needPw.value = null
    if (!snap.value) await loadSource()
    if (snap.value) await resumeNow()
  } catch (e) { resumeErr.value = String(e) }
}
async function resumeNow() {
  resumeErr.value = ''
  if (!snap.value) { await loadSource(); if (!snap.value) return }
  if (!(await accessOk())) return
  await start(true)
}

// ---------- la copia ----------

async function start(resuming = false) {
  if (!snap.value) return
  if (!resuming && blocked.value) return
  const sId = props.source.profileId, dId = dst.value!.profileId, sDb = props.source.db, tDb = dstDb.value
  const limit = limitN.value
  phase.value = 'running'; cancelled = false; aborting = false; paused.value = false; netMsg.value = ''; failSince = 0; skipWait = false
  if (!resuming) {
    activeMs.value = 0; jobId = newJobId(); startedAt = Date.now(); maskSeed = newSeed(); dbReady.value = false; modsDone.value = false; log.value = []
    for (const r of rows.value) { r.st = 'pending'; r.copied = 0; r.extras = false }
  } else {
    log.value = log.value.filter(l => l.ok) // los fallos anteriores se vuelven a intentar: si persisten, reaparecen
    say(true, 'Reanudando la copia…')
  }
  jobActive.value = true
  persist(true)
  const mask = makeMasker(seededRand(maskSeed)) // misma permutación que lo ya copiado
  // `tab` = la conexión del trabajador (ver tabsOf); sin él, la principal
  const runS = (sql: string, tab = S) => guard(tab, execute(tab, sql, sDb, undefined, sId))
  // al destino (escrituras): sin el reintento silencioso del backend, que podría repetir una página ya confirmada; el reintento lo hace `retrying` leyendo el estado real
  const runD = (sql: string, tab = D) => guard(tab, execute(tab, sql, tDb, true, dId))
  const runM = (sql: string) => guard(M, execute(M, sql, undefined, true, dId))

  /**
   * Escribe filas en el destino: con carga masiva si la tabla lo admite (UNA transacción por llamada, mucho más rápida y liviana que el INSERT), y si no, con INSERT agrupados en
   * transacciones. Si la carga masiva no sabe convertir algo (falla ANTES de enviar nada) se anota y esa tabla sigue con INSERT.
   */
  const bulkTables = new Set<string>(), noBulk = new Set<string>()
  async function writeRows(r: Row, m: TableDdl, rows: unknown[][], types: string[], perStmt: number, tD: string) {
    if (bulkOn.value && !noBulk.has(r.key) && bulkEligible(m)) {
      try {
        await gate()
        await guard(tD, bulkWrite(tD, fullName(m.schema, m.name), copyCols(m).map(c => c.name), rows as never, tDb, dId))
        bulkTables.add(r.key)
        return
      } catch (e) {
        if (!String(e).includes('BULK_UNSUPPORTED')) throw e
        noBulk.add(r.key); say(true, `${label(r)}: la carga masiva no aplica (${String(e).replace(/^.*BULK_UNSUPPORTED: /s, '')}); se usa INSERT`)
      }
    }
    for (const sql of pageBatches(m, rows as never, types, perStmt)) { await gate(); await runD(sql, tD) }
  }
  const how = (r: Row) => (bulkTables.has(r.key) ? ' · carga masiva' : '')

  /** Copia los datos de una tabla; un corte de red repite desde el avance real del destino. */
  async function copyTable(r: Row, n: number, total: number, w = 0) {
    const { S: tS, D: tD } = tabsOf(w) // las conexiones de este trabajador
    const m = r.ddl, cols = copyCols(m)
    const page = () => pageSize(m, batchN.value), perStmt = () => Math.min(batchN.value, MAX_STMT_ROWS) // se leen en cada página: el lote se puede cambiar con la copia en marcha
    const maskIdx = new Set(maskedColumns(m, maskTerms.value))
    const pageK = pageKey(m) // llave para paginar la lectura del origen
    const resumeK = resumeKey(m, new Set([...maskIdx].map(i => cols[i].name))) // llave para retomar leyendo el destino; null = se vacía y se copia desde cero
    const keyIdx = pageK?.map(k => cols.findIndex(c => c.name === k))
    let dirty = r.st !== 'created' // ¿puede haber ya filas en el destino?
    r.st = 'copying'; persist(true)
    const head = `Copiando ${label(r)} (${n + 1} de ${total})`
    const progress = (extra = '') => { status.value = `${head} · ${r.copied.toLocaleString()}${r.count ? ` de ${r.count.toLocaleString()}` : ''} filas${extra}` }
    const writePage = async (rs: unknown[][], types: string[]) => {
      const out = maskIdx.size ? rs.map(x => x.map((v, i) => (maskIdx.has(i) ? mask(v as never) : v))) : rs
      dirty = true
      await writeRows(r, m, out, types, perStmt(), tD)
      r.copied += rs.length; progressed(); persist(); progress()
    }
    const once = async () => {
      let last: { values: never[]; types: string[] } | null = null
      if (dirty) {
        if (resumeK) {
          // retomar: el destino manda (una página confirmada a medias o con el acuse perdido no se duplica)
          const [mk] = await runD(maxKeySql(m, resumeK), tD)
          if (mk?.rows.length) {
            last = { values: mk.rows[0] as never[], types: mk.types }
            if (Number.isFinite(limit)) { const [c] = await runD(`SELECT COUNT_BIG(*) FROM ${fullName(m.schema, m.name)}`, tD); r.copied = Number(c.rows[0][0]) } // con tope de filas hace falta el conteo exacto
          } else r.copied = 0
        } else { await runD(emptyTableSql(m), tD); r.copied = 0 } // sin llave utilizable: desde cero
      }
      if (pageK) {
        while (r.copied < limit) {
          await gate(); progress()
          const top = Math.min(page(), limit - r.copied)
          const [rs] = await runS(pageSql(m, pageK, last, top, r.where), tS)
          if (!rs?.rows.length) break
          const lr = rs.rows[rs.rows.length - 1]
          last = { values: keyIdx!.map(i => lr[i]) as never[], types: keyIdx!.map(i => rs.types[i]) }
          await writePage(rs.rows, rs.types)
          if (rs.rows.length < top) break
        }
      } else {
        // sin llave única no se puede paginar: se lee en streaming y se escribe a medida que llegan las filas (la lectura no se frena si el destino es más lento)
        let types: string[] = [], buf: unknown[][] = [], chars = 0, read = 0, chain = Promise.resolve(), failure: unknown = null, lastRow = Date.now(), queued = 0
        const push = (rs: unknown[][], ch: number) => {
          const t = types
          queued += ch
          chain = chain.then(async () => {
            try {
              if (failure || halted()) return
              await writePage(rs, t)
            } catch (e) { failure = e; void cancel(tS) } finally { queued -= ch; ackRows(tS, rs.length) }
          })
          // la lectura no se puede frenar: si el destino no da abasto, las páginas en cola agotan la memoria de la ventana. Mejor fallar esta tabla con un aviso claro.
          if (queued > MAX_QUEUE_CHARS && !failure) { failure = new Error(`${label(r)}: el destino escribe más lento que el origen y la lectura (sin llave única, no se puede frenar ni retomar) llenaría la memoria. Se detuvo esta tabla; da de alta una llave única en el origen o reintenta cuando el destino esté libre.`); void cancel(tS) }
        }
        const idle = setInterval(() => { if (Date.now() - lastRow > IDLE_STREAM_MS && !paused.value) { failure ??= new NetTimeout(); void cancel(tS) } }, 15_000)
        progress(' · leyendo (sin llave única)…')
        try {
          await stream(tS, pageSql(m, null, null, Number.isFinite(limit) ? limit : undefined, r.where), e => {
            lastRow = Date.now()
            if (e.kind === 'columns') types = e.types
            else if (e.kind === 'rows') {
              for (const row of e.rows) {
                buf.push(row); chars += rowChars(row); read++
                if (buf.length >= page() || chars >= BATCH_CHARS) { push(buf, chars); buf = []; chars = 0 }
              }
              progress(` · leídas ${read.toLocaleString()}`)
            }
          }, { db: sDb, profile: sId, maxUnacked: Math.max(page() * 4, 20_000) }) // freno: el origen espera si el destino no da abasto (si no, las filas se acumulan en memoria)
        } catch (e) { failure ??= e } finally { clearInterval(idle) }
        if (buf.length && !failure) push(buf, chars)
        await chain
        if (failure) throw failure
      }
    }
    await retrying(`copiando ${label(r)}`, once)
    r.st = 'done'
    say(true, `${label(r)}: ${r.copied.toLocaleString()} filas${r.where.trim() ? ' · con filtro' : ''}${maskIdx.size ? ` · ${maskIdx.size} columna(s) enmascarada(s)` : ''}${how(r)}`)
    persist(true)
  }

  /**
   * Sincroniza una tabla con llave: por páginas de llave, compara el hash (BINARY_CHECKSUM) de cada fila del origen con el del destino y escribe solo las nuevas
   * (INSERT) y las cambiadas (UPDATE); no borra nada. Cada página es idempotente (se vuelve a comparar), así que un corte de red repite solo esa página.
   * Sin llave única no se puede comparar fila a fila: si el destino está vacío se copia completa, si no se omite.
   */
  async function syncTable(r: Row, n: number, total: number, w = 0) {
    const { S: tS, D: tD } = tabsOf(w)
    const m = r.ddl, cols = copyCols(m)
    const page = () => pageSize(m, batchN.value), perStmt = () => Math.min(batchN.value, MAX_STMT_ROWS) // se leen en cada página: el lote se puede cambiar con la copia en marcha
    const maskIdx = new Set(maskedColumns(m, maskTerms.value))
    const maskedNames = new Set([...maskIdx].map(i => cols[i].name))
    const keys = pageKey(m)
    if (!keys || keys.some(k => maskedNames.has(k))) {
      const [c] = await retrying(`contando ${label(r)}`, () => runD(`SELECT COUNT_BIG(*) FROM ${fullName(m.schema, m.name)}`, tD))
      if (r.st === 'copying' || Number(c.rows[0][0]) === 0) return copyTable(r, n, total, w) // vacía (o a medio copiar por nosotros): copia normal
      r.st = 'skipped'; persist(true)
      say(false, `${label(r)}: sin llave única en el origen, no se puede comparar fila a fila; se omitió (si el destino estuviera vacío se copiaría completa).`)
      return
    }
    const keyIdx = keys.map(k => cols.findIndex(c => c.name === k))
    r.st = 'copying'; r.copied = 0; persist(true)
    let last: { values: never[]; types: string[] } | null = null, ins = 0, upd = 0
    const progress = () => { status.value = `Sincronizando ${label(r)} (${n + 1} de ${total}) · revisadas ${r.copied.toLocaleString()}${r.count ? ` de ${r.count.toLocaleString()}` : ''} · ${ins.toLocaleString()} nuevas · ${upd.toLocaleString()} cambiadas` }
    const masked = (rows: unknown[][]) => (maskIdx.size ? rows.map(x => x.map((v, i) => (maskIdx.has(i) ? mask(v as never) : v))) : rows)
    while (r.copied < limit) {
      await gate(); progress()
      const top = Math.min(page(), limit - r.copied)
      const lastKey = last
      const got = await retrying(`sincronizando ${label(r)}`, async () => {
        const [hs] = await runS(hashPageSql(m, keys, lastKey, top, r.where, maskedNames), tS)
        if (!hs?.rows.length) return null
        const kt = keys.map((_, i) => hs.types[i])
        const [ds] = await runD(lookupSql(m, keys, hs.rows.map(x => x.slice(0, keys.length)), kt, maskedNames), tD)
        const { missing, changed } = diffKeys(hs.rows, ds?.rows ?? [], keys.length)
        let a = 0, b = 0
        if (missing.length || changed.length) {
          const [fs] = await runS(rowsByKeySql(m, keys, [...missing, ...changed], kt), tS)
          const { inserts, updates } = splitRows(fs.rows, keyIdx, missing)
          await writeRows(r, m, masked(inserts), fs.types, perStmt(), tD)
          for (const sql of updateBatches(m, keys, masked(updates) as never, fs.types)) { await gate(); await runD(sql, tD) }
          a = inserts.length; b = updates.length
        }
        return { rows: hs.rows, kt, a, b }
      })
      if (!got) break
      const lr = got.rows[got.rows.length - 1]
      last = { values: lr.slice(0, keys.length) as never[], types: got.kt }
      r.copied += got.rows.length; ins += got.a; upd += got.b; progressed(); persist(); progress()
      if (got.rows.length < top) break
    }
    r.st = 'done'
    say(true, `${label(r)}: ${r.copied.toLocaleString()} filas revisadas · ${ins.toLocaleString()} nuevas · ${upd.toLocaleString()} actualizadas${r.where.trim() ? ' · con filtro' : ''}${how(r)}`)
    persist(true)
  }

  /** Compara por tabla las filas (y una suma de comprobación) y luego el esquema completo; las diferencias se anotan en el registro. */
  async function verifyCopy() {
    const masks = (r: Row) => new Set(maskedColumns(r.ddl, maskTerms.value).map(i => copyCols(r.ddl)[i].name))
    // la suma depende de la colación y, con tope de filas, el origen no tiene un subconjunto fijo: en esos casos solo se comparan las filas
    const [dc] = await retrying('verificando', () => runM(`SELECT collation_name FROM sys.databases WHERE name = N'${lit(tDb)}'`))
    // al sincronizar el destino puede tener filas de más (no se borra), así que tampoco hay suma ni igualdad de filas
    const sync = syncMode.value
    const sum = !Number.isFinite(limit) && !sync && !!info.value?.collation && dc?.rows[0]?.[0] === info.value.collation
    const list = rows.value.filter(r => r.on && r.data && r.st === 'done')
    let bad = 0
    for (const [n, r] of list.entries()) {
      status.value = `Verificando ${label(r)} (${n + 1} de ${list.length})…`
      try {
        const ms = masks(r)
        const [a] = await retrying(`verificando ${label(r)}`, () => runS(verifySql(r.ddl, r.where, sum, ms)))
        const [b] = await retrying(`verificando ${label(r)}`, () => runD(verifySql(r.ddl, '', sum, ms)))
        const p = verifyProblem(a.rows[0], b.rows[0], limit, sum, sync)
        if (p) { bad++; say(false, `Verificación de ${label(r)}: ${p}`) }
      } catch (e) {
        if (stops(e) || isNetworkError(e)) throw e
        bad++; say(false, `Verificación de ${label(r)}: no se pudo comprobar. ${e}`)
      }
    }
    status.value = 'Verificando el esquema…'
    const done = new Set(rows.value.filter(r => r.on && r.st === 'done').map(r => r.key))
    const dsets = await retrying('verificando el esquema', () => runD(schemaSql(tDb)))
    const diffs = diffSchemas(snap.value!, buildSnapshot(tDb, dsets)).filter(d => d.change !== 'drop' && (d.group === 'table' ? done.has(d.name.toLowerCase()) : withModules.value && modsDone.value))
    for (const d of diffs.slice(0, 40)) say(false, `Esquema, ${d.group} ${d.name}: ${d.detail.slice(0, 3).join('; ')}`)
    if (diffs.length > 40) say(false, `…y ${diffs.length - 40} diferencias de esquema más.`)
    const rowsNote = sum ? 'filas y contenido' : 'filas'
    if (bad || diffs.length) say(false, `Verificación: ${bad} tabla(s) con datos distintos y ${diffs.length} diferencia(s) de esquema. Si el origen estaba en uso durante la copia, es normal que el conteo difiera.`)
    else say(true, `Verificación correcta: ${list.length} tabla(s) con ${rowsNote} iguales y esquema sin diferencias.`)
  }

  try {
    // ---- filtros: se compilan en el origen antes de tocar el destino (una columna mal escrita no debe dejar la copia a medias)
    for (const r of rows.value.filter(r => r.on && r.data && r.where.trim() && r.st !== 'done')) {
      status.value = `Validando el filtro de ${label(r)}…`
      try { await retrying(`validando el filtro de ${label(r)}`, () => runS(probeSql(r.ddl, r.where))) } catch (e) { if (stops(e)) throw e; throw new Error(`Filtro de ${label(r)}: ${e}`) }
    }

    // ---- base destino
    if (!dbReady.value) {
      status.value = 'Preparando la base destino…'
      await retrying('preparando la base destino', async () => {
        const [ex] = await runM(`SELECT COUNT(*) FROM sys.databases WHERE name = N'${lit(tDb)}'`)
        if (Number(ex.rows[0][0]) === 0) {
          if (!newDb.value.trim()) throw new Error(`La base «${tDb}» no existe en el destino.`)
          const [c] = await runS(`SELECT collation_name FROM sys.databases WHERE name = N'${lit(sDb)}'`)
          await runM(`CREATE DATABASE ${q(tDb)}${c?.rows[0]?.[0] ? ` COLLATE ${c.rows[0][0]}` : ''}`)
          say(true, `Base «${tDb}» creada.`)
        }
      })
      dbReady.value = true; persist(true)
    }

    // ---- tipos y secuencias (las tablas los usan); cada sentencia se omite si el objeto ya existe, así que repetirlas al retomar es inocuo
    const pre = extras.value.filter(e => e.kind !== 'synonym')
    if (pre.length) {
      status.value = 'Tipos y secuencias…'
      let ok = 0
      for (const e of pre) {
        try {
          await retrying(`${e.kind} ${e.name}`, async () => { const sch = ensureSchema(e.schema); if (sch) await runD(sch); await runD(e.sql) })
          ok++
        } catch (err) { if (stops(err) || isNetworkError(err)) throw err; say(false, `${e.kind === 'type' ? 'Tipo' : 'Secuencia'} ${e.schema}.${e.name}: ${err}`) }
      }
      if (!resuming) say(true, `${ok} de ${pre.length} tipos y secuencias procesados.`)
    }

    // ---- tablas (una tabla que quedó «creating» a medias la creamos nosotros: si ya existe se acepta)
    for (const r of rows.value.filter(r => r.on && (r.st === 'pending' || r.st === 'creating'))) {
      await gate()
      status.value = `Creando ${label(r)}…`
      const wasCreating = r.st === 'creating'
      r.st = 'creating'; persist(true)
      let attempted = false
      try {
        const res = await retrying(`creando ${label(r)}`, async () => {
          const [e] = await runD(tableExistsSql(r.ddl))
          if (e.rows[0][0] !== null) {
            if (wasCreating || attempted || syncMode.value) return 'ok' // sincronizar: la tabla existente se conserva y se completa
            if (!replace.value) return 'skip'
            await runD(dropTableSql(r.ddl))
          }
          attempted = true
          const sch = ensureSchema(r.ddl.schema)
          if (sch) await runD(sch)
          await runD(scriptCreateTableOnly(r.ddl))
          return 'ok'
        })
        if (res === 'skip') { r.st = 'skipped'; say(false, `${label(r)}: ya existe en el destino, se omitió (marca «Reemplazar» para recrearla).`) } else r.st = r.data ? 'created' : 'done'
      } catch (e) {
        if (stops(e)) throw e
        r.st = 'pending'; say(false, `${label(r)}: no se pudo crear. ${e}`)
      }
      persist(true)
    }

    // ---- datos
    const todo = sortTables(rows.value, sortKey.value, sortDir.value).filter(r => r.on && r.data && (r.st === 'created' || r.st === 'copying' || r.st === 'failed'))
    // varias tablas a la vez, cada trabajador con sus propias conexiones; un error que corta todo (red caída por mucho tiempo, cancelación) detiene a los demás
    // al sincronizar el destino ya tiene sus claves foráneas: los padres van antes que los hijos (un nivel entero antes del siguiente)
    // cuántas a la vez y cuáles se omiten se leen en vivo: se puede subir o bajar el número y omitir tablas que aún no empezaron con la copia en marcha
    let fatal: unknown = null
    for (const level of syncMode.value ? fkLevels(todo) : [todo]) {
      let next = 0
      const slots = new Set<number>() // trabajadores en curso (cada uno con sus propias conexiones)
      const start1 = (w: number, r: Row) => {
        slots.add(w); running.add(r.key); persist(true)
        const n = todo.indexOf(r)
        void (async () => {
          try { await (syncMode.value ? syncTable(r, n, todo.length, w) : copyTable(r, n, todo.length, w)) } catch (e) {
            if (stops(e) || isNetworkError(e)) { fatal ??= e; aborting = true } else { r.st = 'failed'; say(false, `${label(r)}: falló tras ${r.copied.toLocaleString()} filas. ${e}`); persist(true) }
          } finally { slots.delete(w); running.delete(r.key) }
        })()
      }
      while (!halted() && (next < level.length || slots.size)) {
        while (!halted() && next < level.length && slots.size < parallelN.value) {
          const r = level[next++]
          if (!r.on) continue // omitida por el usuario
          let w = 0
          while (slots.has(w)) w++
          start1(w, r)
        }
        await sleep(200)
      }
      while (slots.size) await sleep(100) // tras un corte, los que siguen en curso terminan antes de seguir
      if (fatal) throw fatal
    }

    // ---- índices, claves foráneas y CHECK (después de los datos: más rápido); FK y CHECK sin validar lo ya cargado.
    // Al repetir, lo que ya existe (errores 1913 y 2714) cuenta como hecho.
    for (const r of rows.value.filter(r => r.on && r.st === 'done' && !r.extras)) {
      status.value = `Índices y claves de ${label(r)}…`
      let bad = false
      for (const sql of scriptTableExtras(r.ddl, true)) {
        try { await retrying(`índices de ${label(r)}`, () => runD(sql)) } catch (e) {
          if (stops(e) || isNetworkError(e)) throw e
          if (/Msg (1913|2714)\b/.test(String(e))) continue
          bad = true; say(false, `${label(r)}: ${sql.slice(0, 90)}… falló. ${e}`)
        }
      }
      if (!bad) { r.extras = true; persist(true) }
    }

    // ---- vistas, funciones, procedimientos y triggers: varias pasadas porque dependen unos de otros
    if (withModules.value && !modsDone.value) {
      let pending = orderModules([...snap.value.modules.values()])
      const total = pending.length
      let failed: { m: (typeof pending)[0]; err: string }[] = []
      for (let pass = 1; pending.length && pass <= 4; pass++) {
        failed = []
        for (const m of pending) {
          status.value = `Módulos (pasada ${pass}): ${m.schema}.${m.name}`
          try {
            await retrying(`${m.schema}.${m.name}`, async () => {
              const sch = ensureSchema(m.schema)
              if (sch) await runD(sch)
              const [e] = await runD(`SELECT OBJECT_ID(N'${lit(fullName(m.schema, m.name))}')`)
              if (e.rows[0][0] !== null && !replace.value && !syncMode.value) return // ya existe: se conserva (al sincronizar se actualiza con ALTER)
              await runD(e.rows[0][0] !== null ? alterFromCreate(m.definition) : m.definition)
            })
          } catch (err) { if (stops(err) || isNetworkError(err)) throw err; failed.push({ m, err: String(err) }) }
        }
        if (failed.length === pending.length) break // una pasada sin avance: lo que queda depende de algo que falta
        pending = failed.map(f => f.m)
        if (!failed.length) break
      }
      for (const f of failed) say(false, `${f.m.group} ${f.m.schema}.${f.m.name}: ${f.err}`)
      modsDone.value = !failed.length; persist(true)
      say(true, `${total - failed.length} de ${total} módulos procesados.`)
    }

    // ---- sinónimos (pueden apuntar a vistas o tablas ya creadas)
    const syns = extras.value.filter(e => e.kind === 'synonym')
    if (withModules.value && syns.length) {
      status.value = 'Sinónimos…'
      let ok = 0
      for (const e of syns) {
        try {
          await retrying(`sinónimo ${e.name}`, async () => { const sch = ensureSchema(e.schema); if (sch) await runD(sch); await runD(e.sql) })
          ok++
        } catch (err) { if (stops(err) || isNetworkError(err)) throw err; say(false, `Sinónimo ${e.schema}.${e.name}: ${err}`) }
      }
      if (!resuming) say(true, `${ok} de ${syns.length} sinónimos procesados.`)
    }

    // ---- verificación: lo que quedó en el destino contra el origen
    if (verifyOn.value) await verifyCopy()
    status.value = complete() ? 'Listo.' : 'Terminó con tablas incompletas: revisa el registro y pulsa «Reanudar».'
  } catch (e) {
    if (e === CANCELLED) { status.value = 'Cancelado. Puedes reanudar desde donde quedó.'; say(true, 'Cancelado por el usuario.') } else {
      say(false, errText(e))
      status.value = e instanceof Outage ? 'Se detuvo por un corte de red muy largo. Puedes reanudar.' : 'Se detuvo por un error. Puedes reanudar.'
    }
  } finally {
    phase.value = 'done'; netMsg.value = ''
    if (!cancelled && complete()) clearJob(); else persist(true) // terminó sin pendientes: no queda nada que retomar
  }
}

const complete = () => rows.value.every(tableComplete) && (!withModules.value || modsDone.value)
const canResume = computed(() => phase.value === 'done' && jobActive.value)
function stop() { cancelled = true; paused.value = false; for (let w = 0; w < MAX_PAR; w++) { void cancel(tabsOf(w).S); void cancel(tabsOf(w).D) } }
function discard() { clearJob(); emit('close') }
const fails = computed(() => log.value.filter(l => !l.ok).length)
const statusLine = computed(() => (paused.value ? `En pausa · ${status.value}` : netMsg.value || status.value))
const pendingSummary = computed(() => {
  const j = props.resume
  if (!j) return ''
  const on = j.tables.filter(t => t.on)
  return `${on.filter(tableComplete).length} de ${on.length} tablas completas · ${on.reduce((a, t) => a + t.copied, 0).toLocaleString()} filas copiadas · guardado ${new Date(j.updated).toLocaleString()}`
})
const miniTitle = computed(() => {
  if (phase.value === 'setup') return `Copiar «${props.source.db}»${dstDb.value ? ` → «${dstDb.value}»` : ''} (sin iniciar)`
  if (phase.value === 'pending') return `Copia pendiente: «${props.source.db}» → «${dstDb.value}»`
  if (phase.value === 'running') return `${paused.value ? 'En pausa: copia' : 'Copiando'} a «${dstDb.value}»`
  return canResume.value ? `Copia a «${dstDb.value}» incompleta` : `Copia a «${dstDb.value}» terminada`
})
const setupSummary = computed(() => (loading.value ? 'Leyendo el esquema del origen…' : `${chosen.value.length} de ${rows.value.length} tablas${filtered.value ? ` · ${filtered.value} con filtro` : ''} — la configuración se conserva`))
// «1.2 GB de 3.4 GB» (estimado) y el tiempo, para la tarjeta y el diálogo
const sizeLine = computed(() => (copyMb.value > 0 ? ` · ≈ ${fmtSize(doneMb.value)} de ${fmtSize(copyMb.value)}` : ''))
const clock = computed(() => fmtClock(activeMs.value))
const pct = computed(() => (rowsTotal.value ? Math.min(100, (rowsDone.value / rowsTotal.value) * 100) : 0))
const miniLine = computed(() => (phase.value === 'setup' ? setupSummary.value : phase.value === 'pending' ? pendingSummary.value : statusLine.value))
defineExpose({ expand: () => { mini.value = false } })
</script>

<template>
  <div v-if="mini" :class="['mini', { bad: (phase === 'done' && fails) || netMsg, good: phase === 'done' && !fails && !canResume }]" role="status" aria-label="Copiar base a otra conexión">
    <div class="mt"><b :title="miniTitle">{{ miniTitle }}</b><button class="ghost" title="Ampliar" aria-label="Ampliar" @click="mini = false">⤢</button></div>
    <p :class="['status', { net: netMsg }]" :title="miniLine">{{ miniLine }}</p>
    <div v-if="phase === 'running' && rowsTotal" class="bar"><i :style="{ width: pct + '%' }" /></div>
    <p v-if="phase === 'running' && rowsTotal" class="note">⏱ {{ clock }} · {{ rowsDone.toLocaleString() }} de ~{{ rowsTotal.toLocaleString() }} filas ({{ Math.round(pct) }} %){{ sizeLine }}</p>
    <p v-if="phase === 'done'" :class="fails ? 'err' : 'okm'">{{ fails ? `${fails} aviso(s) o error(es)` : canResume ? 'Incompleta: se puede reanudar.' : 'Sin errores.' }}</p>
    <div class="mbtn">
      <template v-if="phase === 'setup'"><button title="Descarta lo configurado (destino, filtros, opciones)" @click="emit('close')">Descartar</button><button class="primary" @click="mini = false">Continuar</button></template>
      <template v-else-if="phase === 'pending'"><button title="Descarta la copia pendiente" @click="discard">Descartar</button><button class="primary" :disabled="loading && !snap" @click="mini = false">Ver</button></template>
      <template v-else-if="phase === 'running'">
        <button v-if="netMsg" @click="skipWait = true">Reintentar ahora</button>
        <button @click="paused = !paused">{{ paused ? 'Continuar' : 'Pausar' }}</button><button @click="mini = false">Ampliar</button><button @click="stop">Cancelar</button>
      </template>
      <template v-else>
        <button v-if="canResume" class="primary" @click="resumeNow">Reanudar</button><button @click="mini = false">Ver registro</button><button @click="emit('close')">Cerrar</button>
      </template>
    </div>
  </div>
  <!-- v-show y no v-if: al minimizar se conserva todo (filtros, scroll, destino elegido) -->
  <div v-show="!mini" class="overlay">
    <div class="dialog" role="dialog" aria-label="Copiar base a otra conexión">
      <div class="hd"><h2>Copiar base a otra conexión</h2><button class="ghost" title="Minimizar: sigue aquí abajo a la derecha y puedes seguir trabajando; vuelve con «Continuar»" aria-label="Minimizar" @click="mini = true">–</button></div>
      <div class="body">
      <template v-if="phase === 'pending'">
        <p class="note first">Hay una copia sin terminar de «{{ source.db }}» ({{ srcP?.name ?? source.profileId }}) a «{{ dstDb }}» ({{ dstP?.name ?? dst?.profileId }}). Se detuvo antes de terminar (se cerró la aplicación o se cortó la red).</p>
        <p class="status">{{ pendingSummary }}</p>
        <p v-if="loading" class="note">Leyendo el esquema del origen…</p>
        <div v-else-if="loadErr && !needPw" class="err">No se pudo leer el origen: {{ loadErr }} <button @click="loadSource">Reintentar</button></div>
        <div v-if="needPw" class="pwbox">
          <span>Contraseña de «{{ needPw.name }}»</span>
          <input v-model="pw" type="password" autocomplete="off" @keydown.enter="unlock" />
          <button class="primary" @click="unlock">Conectar y retomar</button>
        </div>
        <p v-if="resumeErr" class="err">{{ resumeErr }}</p>
        <div class="log">
          <div v-for="(l, i) in log.slice(-60)" :key="i" :class="l.ok ? 'okl' : 'badl'">{{ l.ok ? '✓' : '⚠' }} {{ l.text }}</div>
        </div>
      </template>
      <p v-else-if="loading" class="note">Leyendo el esquema del origen…</p>
      <p v-else-if="loadErr" class="err">{{ loadErr }}</p>

      <template v-else-if="phase === 'setup'">
        <div class="two">
          <div>
            <label class="cap">Origen (solo se lee)</label>
            <div class="box">{{ srcP?.name ?? source.profileId }} <b v-if="srcP?.prod" class="prodtag">PROD</b> / <b>{{ source.db }}</b></div>
          </div>
          <div>
            <DbPicker id="copy-dst" v-model="dst" label="Destino" :profiles="profiles.filter(p => !p.prod)" skip-system />
            <input v-model="newDb" type="text" class="newdb" placeholder="…o escribe un nombre para crear una base nueva" autocomplete="off" />
          </div>
        </div>

        <div v-if="info || rows.length" class="info">
          <div v-if="info"><b>Tamaño:</b> datos {{ fmtSize(info.dataMb) }} · log {{ fmtSize(info.logMb) }} (archivos)<template v-if="totalMb"> · ≈ {{ fmtSize(totalMb) }} en tablas e índices</template></div>
          <div><b>Contenido:</b> {{ rows.length }} tablas · {{ totalRows.toLocaleString() }} filas · {{ snap?.modules.size ?? 0 }} módulos (vistas, funciones, procedimientos, triggers)<template v-if="extras.length"> · {{ extras.filter(e => e.kind === 'type').length }} tipos · {{ extras.filter(e => e.kind === 'sequence').length }} secuencias · {{ extras.filter(e => e.kind === 'synonym').length }} sinónimos</template></div>
          <div v-if="info?.collation"><b>Colación:</b> {{ info.collation }} · compatibilidad {{ info.compat }} · recuperación {{ info.recovery }}</div>
          <div v-if="biggest.length"><b>Más grandes:</b> {{ biggest.map(r => `${r.ddl.name} (${fmtSize(r.mb)})`).join(', ') }}</div>
        </div>

        <div class="opts">
          <label class="check"><input v-model="replace" type="checkbox" :disabled="syncMode" /> Reemplazar tablas y módulos que ya existan en el destino (borra sus datos; las claves foráneas de otras tablas hacia ellas se eliminan)</label>
          <label class="check"><input v-model="withModules" type="checkbox" /> Copiar vistas, funciones, procedimientos, triggers ({{ snap?.modules.size ?? 0 }}) y sinónimos</label>
          <label class="check"><input v-model="syncMode" type="checkbox" @change="replace = false" /> Sincronizar con un destino existente: solo agrega las filas nuevas y actualiza las cambiadas (compara por llave y hash; no borra nada, y las vistas, procedimientos y demás módulos se actualizan). Las tablas sin llave única solo se copian si el destino las tiene vacías</label>
          <label class="check"><input v-model="verifyOn" type="checkbox" /> Verificar al terminar: compara filas, contenido (suma de comprobación) y esquema contra el origen; recorre las tablas de nuevo en ambos lados</label>
          <label class="check"><input v-model="bulkOn" type="checkbox" /> Carga masiva (INSERT BULK): varias veces más rápida y con mucho menos tráfico que los INSERT. Las tablas con tipos que no admite (money, xml, text, image, tipos de usuario) usan INSERT solas</label>
          <label>Enmascarar columnas de texto cuyo nombre contenga (separadas por comas; vacío = no enmascarar)</label>
          <input v-model="maskTerms" type="text" autocomplete="off" />
          <p class="note"><template v-if="masked.length">Se enmascararán {{ masked.length }} columnas: {{ masked.slice(0, 8).join(', ') }}{{ masked.length > 8 ? '…' : '' }}. Letras y dígitos se cambian por otros (mismo valor → mismo resultado) y los signos se conservan.</template><template v-else>Ninguna columna se enmascarará: los datos viajan tal cual.</template></p>
          <label>Máximo de filas por tabla (vacío = todas)</label>
          <input v-model="maxRows" type="text" inputmode="numeric" autocomplete="off" class="short" />
          <label>Filas por lote (recomendado {{ PAGE }}; de {{ MIN_BATCH }} a {{ MAX_BATCH.toLocaleString() }})</label>
          <input v-model="batch" type="text" inputmode="numeric" autocomplete="off" class="short" />
          <p class="note">Cada lote es una lectura en el origen y sus INSERT en el destino (máx. {{ MAX_STMT_ROWS }} filas por INSERT). Más grande = menos viajes de red pero más memoria; en redes lentas o tablas anchas, baja el valor. Las tablas con imágenes o texto largo usan la décima parte.</p>
          <label>Tablas a la vez (de 1 a {{ MAX_PAR }}; cada una usa sus propias conexiones al origen y al destino)</label>
          <input v-model="parallel" type="text" inputmode="numeric" autocomplete="off" class="short" />
          <p class="note">Con más de una, el tiempo baja si la red y los servidores aguantan, pero cada tabla en curso tiene su lote en memoria y la carga sobre el origen sube. Con 3 o 4 suele bastar.</p>
        </div>

        <div class="listbar">
          <b>Tablas ({{ chosen.length }} de {{ rows.length }})</b>
          <input v-model="filter" type="text" placeholder="Filtrar…" autocomplete="off" />
          <button @click="setAll(true)">Todas</button><button @click="setAll(false)">Ninguna</button>
        </div>
        <div class="tables">
          <div class="trow thead">
            <button class="th name" :title="'Ordenar por nombre'" @click="sortBy('name')">Tabla{{ arrow('name') }}</button>
            <button class="th num" title="Ordenar por filas" @click="sortBy('rows')">Filas{{ arrow('rows') }}</button>
            <button class="th num" title="Ordenar por peso (datos e índices)" @click="sortBy('mb')">Peso{{ arrow('mb') }}</button>
            <span class="dat">datos</span>
          </div>
          <template v-for="r in shown" :key="r.key">
            <div class="trow">
              <label class="check"><input v-model="r.on" type="checkbox" /> {{ label(r) }}</label>
              <button :class="['fbtn', { on: r.where.trim() }]" :disabled="!r.on || !r.data" title="Filtro: solo se copian las filas que cumplan una condición WHERE" @click="r.open = !r.open">filtro{{ r.where.trim() ? ' •' : '' }}</button>
              <span :class="['cnt', 'num', { filt: r.where.trim() && r.wcount !== null }]" :title="r.where.trim() ? (r.wcount !== null ? `Cumplen el filtro: ${r.wcount.toLocaleString()} de ${r.count.toLocaleString()}` : 'Con filtro sin contar: se muestra el total de la tabla') : ''">{{ (r.where.trim() && r.wcount !== null ? r.wcount : r.count).toLocaleString() }}</span>
              <span :class="['cnt', 'num', { off: !effMb(r) }]" :title="r.mb ? `Peso en el origen: ${fmtSize(r.mb)}` : ''">{{ !r.on ? '' : !r.data ? 'solo estructura' : r.mb ? fmtSize(effMb(r)) : '' }}</span>
              <label class="check small dat"><input v-model="r.data" type="checkbox" :disabled="!r.on" /></label>
            </div>
            <div v-if="r.open && r.on && r.data" class="wrow">
              <span class="kw">WHERE</span>
              <input v-model="r.where" type="text" autocomplete="off" spellcheck="false" placeholder="Alta >= '2026-01-01'   ·   ClienteId IN (SELECT Id FROM dbo.Cliente WHERE Activo = 1)" @input="editFilter(r)" @keydown.enter="testFilter(r)" />
              <button :disabled="r.busy || !r.where.trim()" @click="testFilter(r)">{{ r.busy ? 'Contando…' : 'Probar y contar' }}</button>
              <span v-if="r.wcount !== null && !r.werr" class="okm">{{ r.wcount.toLocaleString() }} de {{ r.count.toLocaleString() }} filas</span>
              <span v-if="r.werr" class="err">{{ r.werr }}</span>
              <div class="chips"><span class="kw">columnas</span><button v-for="c in r.ddl.columns" :key="c.name" class="chip" :title="c.type" @click="addColumn(r, c.name)">{{ c.name }}</button></div>
            </div>
          </template>
        </div>
        <div class="tsum"><b>A copiar:</b> {{ chosen.length }} tablas ({{ dataTables }} con datos{{ filtered ? `, ${filtered} con filtro` : '' }}) · {{ copyRows.toLocaleString() }} filas<template v-if="copyMb"> · ≈ {{ fmtSize(copyMb) }}</template> <span class="muted">— el tiempo depende de la red</span></div>
        <p class="note">No copia usuarios ni permisos. Cada lote se carga en una transacción, con el valor original de las columnas IDENTITY; las claves foráneas se crean sin validar. Si se corta la red, la copia reintenta sola (hasta {{ fmtDuration(MAX_OUTAGE_MS) }}) y retoma donde iba; se puede pausar, y si cierras la aplicación el avance queda guardado para retomarlo al abrirla. Una tabla sin clave única (o con llave de texto) se reinicia desde cero al retomarla; si el destino es más lento que el origen, sus filas pendientes se acumulan en memoria.</p>
        <p v-if="blocked" class="err">{{ blocked }}</p>
      </template>

      <template v-else>
        <p :class="['status', { net: netMsg }]">{{ statusLine }}</p>
        <div v-if="phase === 'running' && rowsTotal" class="bar" :title="`${rowsDone.toLocaleString()} de ~${rowsTotal.toLocaleString()} filas`"><i :style="{ width: pct + '%' }" /></div>
        <p v-if="phase === 'running' && rowsTotal" class="note" title="El tamaño es una estimación: el peso de cada tabla en el origen (datos e índices) según las filas ya revisadas">⏱ {{ clock }} · {{ rowsDone.toLocaleString() }} de ~{{ rowsTotal.toLocaleString() }} filas en total ({{ Math.round(pct) }} %){{ sizeLine }}</p>
        <div class="log">
          <div v-for="(l, i) in log" :key="i" :class="l.ok ? 'okl' : 'badl'">{{ l.ok ? '✓' : '⚠' }} {{ l.text }}</div>
        </div>
        <p v-if="phase === 'done' && activeMs" class="note">⏱ Tiempo de copia: {{ clock }}{{ copyMb > 0 ? ` · ≈ ${fmtSize(doneMb)} de ${fmtSize(copyMb)}` : '' }}</p>
        <p v-if="phase === 'done'" :class="fails ? 'err' : 'okm'">{{ fails ? `${fails} aviso(s) o error(es): revísalos arriba.` : canResume ? 'Quedan cosas por terminar: pulsa «Reanudar».' : 'Sin errores.' }}</p>
      </template>

      <details v-if="phase !== 'setup' && rows.length && !loading" class="adjust">
        <summary>Ajustar la copia: lote, tablas a la vez y tablas pendientes</summary>
        <div class="arow">
          <label>Filas por lote <input v-model="batch" type="text" inputmode="numeric" autocomplete="off" class="short" :class="{ bad: parseBatch(batch) === null }" /></label>
          <label>Tablas a la vez <input v-model="parallel" type="text" inputmode="numeric" autocomplete="off" class="short" :class="{ bad: parallelValid === null }" /></label>
        </div>
        <p class="note">Se aplican desde la siguiente página o tabla (lo que está en curso sigue como iba)<template v-if="parallelValid === null || parseBatch(batch) === null">; un valor no válido se ignora y sigue el anterior ({{ batchN }} filas, {{ parallelN }} a la vez)</template>. Omitir una tabla que aún no empezó la saca de la copia{{ syncMode ? '' : ' y borra la tabla vacía que ya se creó en el destino' }}.</p>
        <div class="listbar"><b>Tablas sin terminar ({{ adjust.length }})</b><input v-model="adjFilter" type="text" placeholder="Filtrar…" autocomplete="off" /></div>
        <div class="tables">
          <div v-for="r in adjust" :key="r.key" class="trow">
            <label class="check"><input type="checkbox" :checked="r.on" :disabled="adjusting || !canToggle(r)" @change="toggleTable(r, ($event.target as HTMLInputElement).checked)" /> {{ label(r) }}</label>
            <span class="cnt">{{ stText(r) }}</span>
            <span class="cnt num">{{ r.count.toLocaleString() }}</span>
            <span :class="['cnt', 'num']">{{ r.mb ? fmtSize(r.mb) : '' }}</span>
          </div>
          <p v-if="!adjust.length" class="note" style="padding: 6px 8px">No quedan tablas sin terminar.</p>
        </div>
      </details>

      <footer>
        <template v-if="phase === 'running'">
          <button v-if="netMsg" title="Salta la espera y reintenta ya" @click="skipWait = true">Reintentar ahora</button>
          <button :title="paused ? 'Sigue copiando' : 'Pausa antes de la siguiente petición; no corta lo que está en curso'" @click="paused = !paused">{{ paused ? 'Continuar' : 'Pausar' }}</button>
          <button title="Sigue copiando en una tarjeta abajo a la derecha y puedes seguir trabajando" @click="mini = true">Segundo plano</button>
          <button @click="stop">Cancelar</button>
        </template>
        <template v-else-if="phase === 'pending'">
          <button title="Borra el avance guardado" @click="discard">Descartar</button>
          <button class="primary" :disabled="loading && !snap" @click="resumeNow">Retomar</button>
        </template>
        <template v-else>
          <button v-if="canResume" title="Borra el avance guardado y cierra" @click="discard">Descartar copia</button>
          <button @click="emit('close')">{{ phase === 'done' ? 'Cerrar' : 'Cancelar' }}</button>
          <button v-if="canResume" class="primary" title="Retoma solo lo incompleto, sin recrear ni volver a copiar lo ya hecho" @click="resumeNow">Reanudar</button>
          <button v-if="phase === 'setup'" class="primary" :disabled="loading || !!blocked" @click="start()">Copiar</button>
        </template>
      </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; width: min(760px, 96vw); max-height: 92vh; overflow: hidden; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
/* el encabezado queda fijo (el botón de minimizar siempre a la mano) y scrollea solo el cuerpo */
.body { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; padding: 12px 20px 18px; overflow: auto; }
.body > * { flex: none; } /* si no, al crecer el contenido la lista de tablas se encoge hasta desaparecer */
.hd { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 8px; margin: 0; padding: 14px 20px 10px; border-bottom: 1px solid var(--border); }
.hd h2 { margin: 0; }
.hd button { padding: 0 10px; font-size: 16px; line-height: 1.3; }
h2 { margin: 0 0 12px; font-size: 16px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.cap { display: block; margin-bottom: 4px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
.box { padding: 5px 8px; border: 1px solid var(--border); border-radius: 5px; background: var(--panel2); }
.newdb { width: 100%; margin-top: 6px; }
.opts { margin-top: 12px; }
.opts > label { display: block; margin: 10px 0 4px; color: var(--muted); }
.opts input[type='text'] { display: block; width: 100%; }
.opts input.short { width: 140px; }
label.check { display: flex; gap: 6px; align-items: flex-start; margin: 8px 0 0; color: inherit; }
label.check.small { color: var(--muted); }
.listbar { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.listbar b { flex: 1; }
.listbar input { width: 160px; }
.tables { min-height: 120px; max-height: 260px; margin-top: 6px; overflow: auto; border: 1px solid var(--border); border-radius: 5px; }
.trow { display: flex; align-items: center; gap: 10px; padding: 2px 8px; }
.trow:hover { background: var(--hover); }
.trow > label:first-child { flex: 1; margin: 0; min-width: 0; }
.trow .small { margin: 0; }
.cnt { color: var(--muted); font-size: 12px; }
.num { width: 96px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-align: right; }
.num.off { font-size: 11px; opacity: 0.7; }
.num.filt { color: var(--accent); }
.fbtn { padding: 0 8px; border: 1px solid var(--border); border-radius: 10px; background: none; color: var(--muted); font-size: 11px; cursor: pointer; }
.fbtn.on { border-color: var(--accent); color: var(--accent); }
.fbtn:disabled { opacity: 0.4; cursor: default; }
.wrow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 4px 8px 6px 26px; background: var(--panel2); border-bottom: 1px solid var(--border); }
.wrow .kw { color: var(--muted); font: 600 11px Consolas, monospace; }
.wrow input { flex: 1; min-width: 200px; font: 12px Consolas, monospace; }
.wrow .okm { margin: 0; font-size: 12px; }
.wrow .err { flex-basis: 100%; margin: 0; font-size: 12px; }
.chips { display: flex; flex-basis: 100%; flex-wrap: wrap; gap: 4px; max-height: 58px; overflow: auto; }
.chips .kw { align-self: center; }
.chip { padding: 0 6px; border: 1px solid var(--border); border-radius: 8px; background: none; color: var(--muted); font: 11px Consolas, monospace; cursor: pointer; }
.chip:hover { border-color: var(--accent); color: inherit; }
.tsum { margin-top: 6px; font-size: 12.5px; }
.tsum .muted { color: var(--muted); }
.dat { width: 44px; margin: 0; justify-content: center; text-align: center; color: var(--muted); font-size: 12px; }
.thead { position: sticky; top: 0; z-index: 1; padding-top: 3px; padding-bottom: 3px; background: var(--panel2); border-bottom: 1px solid var(--border); }
.thead:hover { background: var(--panel2); }
.th { padding: 0; border: 0; background: none; color: var(--muted); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.th.name { flex: 1; text-align: left; }
.th:hover { color: inherit; }
.note { margin: 10px 0 0; color: var(--muted); line-height: 1.45; }
.note.first { margin-top: 0; }
.err { margin: 10px 0 0; color: var(--danger); white-space: pre-wrap; }
.okm { margin: 10px 0 0; color: var(--accent); }
.status { margin: 0 0 8px; }
.status.net { color: var(--danger); }
.pwbox { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
.pwbox input { flex: 1; min-width: 160px; }
.info { display: grid; gap: 3px; margin-top: 12px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 5px; background: var(--panel2); font-size: 12.5px; line-height: 1.45; }
.info b { color: var(--muted); font-weight: 600; }
.info .sel { margin-top: 3px; padding-top: 4px; border-top: 1px solid var(--border); }
.adjust { margin-top: 12px; }
.adjust summary { cursor: pointer; color: var(--muted); }
.arow { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 8px; }
.arow input.bad { border-color: var(--danger); }
.mini { position: fixed; right: 16px; bottom: 40px; z-index: 60; width: min(330px, 92vw); padding: 10px 12px; background: var(--panel); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 8px; box-shadow: 0 6px 24px #0008; font-size: 12.5px; }
.mini.bad { border-left-color: var(--danger); }
.mini.good { border-left-color: #16a34a; }
.mini .mt { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.mini .mt b { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.mini .status { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); }
.mini .status.net { color: var(--danger); }
.mini .note, .mini .err, .mini .okm { margin: 6px 0 0; }
.mbtn { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; margin-top: 8px; }
.bar { height: 6px; border-radius: 3px; background: var(--panel2); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--accent); transition: width 0.2s; }
.log { flex: 1; min-height: 80px; max-height: 50vh; margin-top: 10px; overflow: auto; font: 12px Consolas, monospace; }
.log div { padding: 1px 0; white-space: pre-wrap; }
.okl { color: var(--muted); }
.badl { color: var(--danger); }
.prodtag { margin-left: 6px; padding: 0 6px; border-radius: 3px; background: #b91c1c; color: #fff; font-size: 10px; }
footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
