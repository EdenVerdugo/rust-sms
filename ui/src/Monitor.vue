<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { closeTab, execute } from './api'
import ConfirmDialog from './ConfirmDialog.vue'
import { DOCS, hint, openDoc, openWait, waitAdvice, waitTip } from './glossary'

// Monitor de actividad: sesiones de usuario del servidor (sys.dm_exec_sessions), qué ejecutan, quién bloquea a quién y transacciones abiertas.
// Pestaña Bloqueos: las mismas filas ordenadas como árbol (bloqueador raíz → bloqueados), sin consulta extra.
// Corre en una conexión propia. Sin el permiso VIEW SERVER STATE el servidor solo muestra la sesión propia.
const props = defineProps<{ profile?: string }>() // servidor a monitorear (vacío = el activo)
const emit = defineEmits<{ close: [] }>()
const TAB = '_monitor' + (props.profile ? '::' + props.profile : '')

const SQL = `
SELECT s.session_id, s.status, s.login_name, s.host_name, s.program_name, DB_NAME(sp.dbid),
  r.command, r.wait_type, r.wait_time, ISNULL(r.blocking_session_id, 0), s.cpu_time, s.logical_reads, r.total_elapsed_time,
  ISNULL(tx.n, 0), LEFT(t.text, 4000)
FROM sys.dm_exec_sessions s
LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id
LEFT JOIN sys.sysprocesses sp ON sp.spid = s.session_id AND sp.ecid = 0 -- la base: dm_exec_sessions.database_id no existe antes de SQL 2012
LEFT JOIN (SELECT session_id, COUNT(*) n FROM sys.dm_tran_session_transactions GROUP BY session_id) tx ON tx.session_id = s.session_id
OUTER APPLY sys.dm_exec_sql_text(ISNULL(r.sql_handle, c.most_recent_sql_handle)) t
WHERE s.is_user_process = 1 AND s.session_id <> @@SPID
ORDER BY s.session_id`

type Row = { id: number; status: string; login: string; host: string; app: string; db: string; cmd: string; wait: string; waitMs: number; blockedBy: number; cpu: number; reads: number; ms: number | null; tran: number; text: string }
const rows = ref<Row[]>([])
const err = ref('')
const busy = ref(false)
const at = ref('')
const auto = ref(true)
const onlyActive = ref(false)
const q = ref('')
const maxed = ref(false) // modal maximizado
const tab = ref<'ses' | 'blk' | 'top' | 'perf' | 'dl'>('ses')
// Top consultas: sys.dm_exec_query_stats (acumulado desde que el plan entró a caché; se vacía al reiniciar o con DBCC FREEPROCCACHE). Compatible con SQL 2008.
const SORTS: Record<string, string> = { cpu: 'qs.total_worker_time', cpuAvg: 'qs.total_worker_time / qs.execution_count', reads: 'qs.total_logical_reads', durAvg: 'qs.total_elapsed_time / qs.execution_count', runs: 'qs.execution_count' }
const SORT_LABEL: Record<string, string> = { cpu: 'CPU total', cpuAvg: 'CPU promedio', reads: 'Lecturas totales', durAvg: 'Duración promedio', runs: 'Ejecuciones' }
const sort = ref('cpu')
const topSql = () => `
SELECT TOP 50 DB_NAME(t.dbid), qs.execution_count, qs.total_worker_time / 1000, qs.total_worker_time / qs.execution_count / 1000,
  qs.total_elapsed_time / qs.execution_count / 1000, qs.total_logical_reads, qs.total_logical_reads / qs.execution_count, qs.last_execution_time,
  LEFT(SUBSTRING(t.text, qs.statement_start_offset / 2 + 1, (CASE WHEN qs.statement_end_offset = -1 THEN DATALENGTH(t.text) ELSE qs.statement_end_offset END - qs.statement_start_offset) / 2 + 1), 4000)
FROM sys.dm_exec_query_stats qs CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) t
ORDER BY ${SORTS[sort.value]} DESC` // sort.value sale de la lista fija SORTS
type Top = { db: string; runs: number; cpu: number; cpuAvg: number; durAvg: number; reads: number; readsAvg: number; last: string; text: string }
// Rendimiento: 4 consultas livianas en un solo lote (CPU, memoria, esperas, I/O). Compatible con SQL 2008. `bad` marca valores preocupantes (columna, valor).
const WAITS_OK = ['CLR_SEMAPHORE', 'LAZYWRITER_SLEEP', 'RESOURCE_QUEUE', 'SLEEP_TASK', 'SLEEP_SYSTEMTASK', 'SQLTRACE_BUFFER_FLUSH', 'WAITFOR', 'LOGMGR_QUEUE', 'CHECKPOINT_QUEUE', 'REQUEST_FOR_DEADLOCK_SEARCH', 'XE_TIMER_EVENT', 'BROKER_TO_FLUSH', 'BROKER_TASK_STOP', 'CLR_MANUAL_EVENT', 'CLR_AUTO_EVENT', 'DISPATCHER_QUEUE_SEMAPHORE', 'FT_IFTS_SCHEDULER_IDLE_WAIT', 'XE_DISPATCHER_WAIT', 'XE_DISPATCHER_JOIN', 'BROKER_EVENTHANDLER', 'TRACEWRITE', 'FT_IFTSHC_MUTEX', 'SQLTRACE_INCREMENTAL_FLUSH_SLEEP', 'DIRTY_PAGE_POLL', 'ONDEMAND_TASK_QUEUE', 'BROKER_TRANSMITTER', 'SQLTRACE_WAIT_ENTRIES', 'SLEEP_BPOOL_FLUSH', 'SP_SERVER_DIAGNOSTICS_SLEEP', 'HADR_FILESTREAM_IOMGR_IOCOMPLETION', 'BROKER_RECEIVE_WAITFOR', 'WAIT_FOR_RESULTS', 'XE_LIVE_TARGET_TVF', 'SLEEP_DBSTARTUP', 'SLEEP_MASTERDBREADY', 'SLEEP_TEMPDBSTARTUP', 'QDS_PERSIST_TASK_MAIN_LOOP_SLEEP', 'QDS_CLEANUP_STALE_QUERIES_TASK_MAIN_LOOP_SLEEP', 'QDS_SHUTDOWN_QUEUE', 'WAIT_XTP_HOST_WAIT', 'SOS_WORK_DISPATCHER', 'PWAIT_EXTENSIBILITY_CLEANUP_TASK', 'PWAIT_ALL_COMPONENTS_INITIALIZED']
const ctr = (name: string) => `(SELECT TOP 1 cntr_value FROM sys.dm_os_performance_counters WHERE counter_name LIKE '${name}%')`
const PERF: { id: 'cpu' | 'mem' | 'wait' | 'io'; doc: string; title: string; hint: string; cols: string[]; sql: string; bad?: (c: number, v: number) => boolean }[] = [
  { id: 'cpu', doc: DOCS.cpu, title: 'CPU (último minuto de cada muestra)', hint: 'SQL = proceso sqlservr; Otros = el resto de la máquina. >80% sostenido es preocupante.', cols: ['Hora', 'SQL %', 'Otros %', 'Libre %'], bad: (c, v) => c === 1 && v > 80,
    sql: `SELECT TOP 10 CONVERT(varchar(19), DATEADD(ms, rb.ts - si.ms_ticks, GETDATE()), 120), rb.rec.value('(//ProcessUtilization)[1]', 'int'), 100 - rb.rec.value('(//SystemIdle)[1]', 'int') - rb.rec.value('(//ProcessUtilization)[1]', 'int'), rb.rec.value('(//SystemIdle)[1]', 'int')
FROM (SELECT [timestamp] ts, CONVERT(xml, record) rec FROM sys.dm_os_ring_buffers WHERE ring_buffer_type = 'RING_BUFFER_SCHEDULER_MONITOR' AND record LIKE '%<SystemHealth>%') rb CROSS JOIN sys.dm_os_sys_info si ORDER BY rb.ts DESC` },
  { id: 'mem', doc: DOCS.mem, title: 'Memoria', hint: 'PLE (segundos que una página vive en caché) bajo 300 o grants pendientes > 0 indican presión de memoria.', cols: ['PLE s', 'Grants pend.', 'SQL usa MB', 'SQL objetivo MB', 'SO total MB', 'SO libre MB'], bad: (c, v) => (c === 0 && v < 300) || (c === 1 && v > 0),
    sql: `SELECT ${ctr('Page life expectancy')}, ${ctr('Memory Grants Pending')}, ${ctr('Total Server Memory (KB)')} / 1024, ${ctr('Target Server Memory (KB)')} / 1024, m.total_physical_memory_kb / 1024, m.available_physical_memory_kb / 1024 FROM sys.dm_os_sys_memory m` },
  { id: 'wait', doc: DOCS.wait, title: 'Esperas (acumuladas desde el inicio, sin las benignas)', hint: 'Qué espera más el servidor: PAGEIOLATCH = disco, LCK_M = bloqueos, CXPACKET = paralelismo, SOS_SCHEDULER_YIELD = CPU, WRITELOG = log.', cols: ['Espera', 'Tareas', 'Espera ms', 'Señal ms', '% del total'],
    sql: `SELECT TOP 15 wait_type, waiting_tasks_count, wait_time_ms, signal_wait_time_ms, CAST(100.0 * wait_time_ms / SUM(wait_time_ms) OVER () AS decimal(5, 1))
FROM sys.dm_os_wait_stats WHERE wait_time_ms > 0 AND wait_type NOT IN (${WAITS_OK.map(w => `'${w}'`).join(', ')}) ORDER BY wait_time_ms DESC` },
  { id: 'io', doc: DOCS.io, title: 'I/O por archivo (latencia promedio desde el inicio)', hint: 'Más de 20 ms de lectura o escritura es lento; en el log conviene bajo 5 ms.', cols: ['Base', 'Archivo', 'Tipo', 'Lecturas', 'Lat. lect. ms', 'Escrituras', 'Lat. escr. ms'], bad: (c, v) => (c === 4 || c === 6) && v > 20,
    sql: `SELECT TOP 15 DB_NAME(v.database_id), f.name, f.type_desc, v.num_of_reads, v.io_stall_read_ms / NULLIF(v.num_of_reads, 0), v.num_of_writes, v.io_stall_write_ms / NULLIF(v.num_of_writes, 0)
FROM sys.dm_io_virtual_file_stats(NULL, NULL) v JOIN sys.master_files f ON f.database_id = v.database_id AND f.file_id = v.file_id ORDER BY v.io_stall DESC` },
]
// Deadlocks: reportes xml_deadlock_report de la sesión system_health (ring_buffer: SQL 2008+, se pierde al reiniciar y guarda solo los recientes).
const DL_SQL = `SELECT TOP 20 DATEADD(mi, DATEDIFF(mi, GETUTCDATE(), GETDATE()), x.e.value('@timestamp', 'datetime')), CONVERT(nvarchar(max), x.e.query('(data/value/*)[1]'))
FROM (SELECT CAST(t.target_data AS xml) td FROM sys.dm_xe_session_targets t JOIN sys.dm_xe_sessions x ON x.address = t.event_session_address WHERE x.name = 'system_health' AND t.target_name = 'ring_buffer') r
CROSS APPLY r.td.nodes('RingBufferTarget/event[@name="xml_deadlock_report"]') x(e) ORDER BY 1 DESC`
type Dl = { time: string; db: string; n: number; victim: string; text: string }
function parseDl(time: unknown, xml: string): Dl {
  const d = new DOMParser().parseFromString(xml, 'text/xml')
  const at = (e: Element, a: string) => e.getAttribute(a) ?? ''
  const procs = [...d.getElementsByTagName('process')]
  const spid = new Map(procs.map(p => [at(p, 'id'), at(p, 'spid') || at(p, 'id')]))
  const vic = [...d.getElementsByTagName('victimProcess')].map(v => at(v, 'id'))
  const who = (p: Element) => `${at(p, 'loginname')} @ ${at(p, 'hostname')} (${at(p, 'clientapp') || 'sin programa'})`
  const lines: string[] = []
  for (const p of procs) {
    const sql = (p.getElementsByTagName('inputbuf')[0]?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 600)
    lines.push(`${vic.includes(at(p, 'id')) ? '✗ VÍCTIMA' : '✓ sobrevive'} · sesión ${spid.get(at(p, 'id'))} · ${who(p)} · base ${at(p, 'currentdbname')} · ${at(p, 'isolationlevel')}`,
      `  espera ${at(p, 'waitresource')} (${at(p, 'lockMode')}) ${at(p, 'waittime')} ms`, '  ' + sql, '')
  }
  for (const r of [...(d.getElementsByTagName('resource-list')[0]?.children ?? [])]) {
    const ids = (tag: string) => [...r.getElementsByTagName(tag)].map(o => `${spid.get(at(o, 'id')) ?? at(o, 'id')} (${at(o, 'mode')})`).join(', ')
    lines.push(`${r.tagName} ${at(r, 'objectname') || at(r, 'dbid')} ${at(r, 'indexname')}: dueña de ${ids('owner')} → espera ${ids('waiter')}`)
  }
  const v = procs.find(p => vic.includes(at(p, 'id')))
  return { time: cell(time).slice(0, 19), db: procs[0] ? at(procs[0], 'currentdbname') : '', n: procs.length, victim: v ? `${spid.get(at(v, 'id'))} · ${at(v, 'loginname')}` : '', text: procs.length ? lines.join('\n') : xml }
}
const dl = ref<Dl[]>([])
const selDl = ref<number | null>(null)
const manual = computed(() => tab.value === 'top' || tab.value === 'dl') // sin refresco automático: acumulados / consultas más caras
const perf = ref<unknown[][][]>([])
const cell = (v: unknown) => typeof v === 'number' ? v.toLocaleString() : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? v.replace('T', ' ').slice(0, 19) : s(v)
const top = ref<Top[]>([])
const selTop = ref<number | null>(null)
const TOP_COLS = ['Base', 'Ejec.', 'CPU total ms', 'CPU prom. ms', 'Dur. prom. ms', 'Lecturas', 'Lect. prom.', 'Última', 'Consulta']
const topShown = computed(() => {
  const f = q.value.trim().toLowerCase()
  return topSort.sort(top.value.filter(r => !f || r.db.toLowerCase().includes(f) || r.text.toLowerCase().includes(f)), (r, i) => r[TOP_KEYS[i]])
})
const detailText = computed(() => tab.value === 'dl' ? (selDl.value == null ? null : dl.value[selDl.value]?.text ?? null) : tab.value === 'top' ? (selTop.value == null ? null : top.value[selTop.value]?.text ?? null) : cur.value ? cur.value.text : null)
const sel = ref<number | null>(null)
const ask = ref<Row | null>(null)

// columnas redimensionables: se arrastra el borde derecho del encabezado; el ancho de la tabla es la suma (con scroll horizontal si no cabe)
const COLS = ['Ses.', 'Estado', 'Login', 'Equipo', 'Programa', 'Base', 'Comando', 'Espera', 'Bloq. por', 'Tran.', 'CPU ms', 'Lecturas', 'Tiempo']
// anchos recordados entre sesiones (localStorage puede no estar disponible); el ancho de la tabla es la suma de las columnas
function useCols(key: string, def: number[]) {
  let init = [...def]
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(v) && v.length === def.length && v.every(x => Number.isFinite(x) && x >= 40)) init = v
  } catch { /* sin almacenamiento o dañado: valores por defecto */ }
  const w = ref(init)
  const total = computed(() => w.value.reduce((a, b) => a + b, 0))
  function start(i: number, e: PointerEvent) {
    const x0 = e.clientX, w0 = w.value[i]
    const move = (m: PointerEvent) => { w.value[i] = Math.max(40, w0 + m.clientX - x0) }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      try { localStorage.setItem(key, JSON.stringify(w.value)) } catch { /* sin almacenamiento: no se recuerda */ }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return { w, total, start }
}
const { w: widths, total, start: startResize } = useCols('sms.monitor.cols', [85, 90, 120, 120, 150, 110, 100, 130, 75, 55, 80, 90, 80])
const { w: topW, total: topTotal, start: topResize } = useCols('sms.monitor.top', [100, 65, 100, 100, 105, 110, 100, 150, 500])
const { w: dlW, total: dlTotal, start: dlResize } = useCols('sms.monitor.dl', [170, 130, 90, 230])

// orden por columna: clic en el encabezado alterna ascendente → descendente → sin orden (el original); números como números, textos con orden natural
function useSort() {
  const col = ref(-1), asc = ref(true)
  const click = (i: number) => { if (col.value !== i) { col.value = i; asc.value = true } else if (asc.value) asc.value = false; else col.value = -1 }
  const mark = (i: number) => (col.value === i ? (asc.value ? ' ▲' : ' ▼') : '')
  function sort<T>(rows: T[], get: (r: T, i: number) => unknown): T[] {
    if (col.value < 0) return rows
    const k = col.value, d = asc.value ? 1 : -1
    return [...rows].sort((a, b) => {
      const x = get(a, k) ?? -1, y = get(b, k) ?? -1
      return d * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }))
    })
  }
  return { click, mark, sort }
}
const sesSort = useSort(), topSort = useSort(), dlSort = useSort()
// Diagnóstico: reglas simples sobre los datos ya cargados de Rendimiento (umbrales orientativos, no un veredicto).
const diag = computed(() => {
  const [cpu = [], mem = [], waits = [], io = []] = perf.value
  if (!cpu.length && !mem.length && !waits.length && !io.length) return []
  const out: { warn: boolean; text: string }[] = []
  const num = (v: unknown) => Number(v) || 0
  if (cpu.length && cpu.some(r => num(r[1]) + num(r[3]) > 0)) { // sin datos (SQL y libre en 0, p. ej. en Linux) no se opina
    const avg = (c: number) => Math.round(cpu.reduce((a, r) => a + num(r[c]), 0) / cpu.length)
    if (avg(1) >= 80) out.push({ warn: true, text: `CPU de SQL Server alta: ${avg(1)}% de promedio en las últimas ${cpu.length} muestras. Revisa Top consultas ordenado por CPU.` })
    if (avg(2) >= 30) out.push({ warn: true, text: `Otros procesos usan ${avg(2)}% de CPU en promedio: algo más compite con SQL Server en esa máquina.` })
  }
  const m = mem[0]
  if (m) {
    if (num(m[0]) < 300) out.push({ warn: true, text: `PLE bajo (${num(m[0]).toLocaleString()} s): presión de memoria o consultas que leen demasiado. Revisa la memoria máxima de SQL Server y Top consultas por lecturas.` })
    if (num(m[1]) > 0) out.push({ warn: true, text: `${num(m[1])} consulta(s) esperando una concesión de memoria (grants pendientes). Busca ordenamientos / hash enormes en Top consultas.` })
    if (num(m[4]) && num(m[5]) / num(m[4]) < 0.05) out.push({ warn: true, text: `Al sistema operativo le queda poca memoria libre (${num(m[5]).toLocaleString()} MB de ${num(m[4]).toLocaleString()} MB): revisa max server memory.` })
  }
  for (const r of waits.slice(0, 5)) {
    const pct = num(r[4]), a = waitAdvice(s(r[0]))
    if (pct >= 10 && a) out.push({ warn: false, text: `${s(r[0])} es el ${pct}% de las esperas. ${a}` })
  }
  const slow = io.filter(r => num(r[4]) > 20 || num(r[6]) > (s(r[2]) === 'LOG' ? 5 : 20)).slice(0, 3)
  for (const r of slow) out.push({ warn: true, text: `I/O lento en ${s(r[0])} / ${s(r[1])}: lectura ${r[4] ?? '-'} ms, escritura ${r[6] ?? '-'} ms (umbral 20 ms; escritura del log 5 ms).` })
  if (!out.length) out.push({ warn: false, text: 'Sin hallazgos con los umbrales actuales. Esperas e I/O son acumulados: un problema puntual de hoy puede quedar diluido.' })
  return out
})
const perfSort = [useSort(), useSort(), useSort(), useSort()] // uno por bloque de Rendimiento
const SES_KEYS = ['id', 'status', 'login', 'host', 'app', 'db', 'cmd', 'wait', 'blockedBy', 'tran', 'cpu', 'reads', 'ms'] as const
const TOP_KEYS = ['db', 'runs', 'cpu', 'cpuAvg', 'durAvg', 'reads', 'readsAvg', 'last', 'text'] as const
const DL_KEYS = ['time', 'db', 'n', 'victim'] as const

const s = (v: unknown) => (v == null ? '' : String(v))
const n = (v: unknown) => Number(v) || 0

async function load() {
  if (busy.value) return
  busy.value = true
  try {
    if (tab.value === 'perf') {
      const rss = await execute(TAB, PERF.map(b => b.sql).join(';'), undefined, undefined, props.profile)
      perf.value = PERF.map((_, i) => rss[i]?.rows ?? [])
    } else if (tab.value === 'dl') {
      const [rs] = await execute(TAB, DL_SQL, undefined, undefined, props.profile)
      dl.value = (rs?.rows ?? []).map(r => parseDl(r[0], s(r[1])))
      selDl.value = null
    } else if (tab.value === 'top') {
      const [rs] = await execute(TAB, topSql(), undefined, undefined, props.profile)
      top.value = (rs?.rows ?? []).map(r => ({ db: s(r[0]), runs: n(r[1]), cpu: n(r[2]), cpuAvg: n(r[3]), durAvg: n(r[4]), reads: n(r[5]), readsAvg: n(r[6]), last: s(r[7]), text: s(r[8]).trim() }))
      selTop.value = null
    } else {
    const [rs] = await execute(TAB, SQL, undefined, undefined, props.profile)
    rows.value = (rs?.rows ?? []).map(r => ({ id: n(r[0]), status: s(r[1]).trim(), login: s(r[2]), host: s(r[3]), app: s(r[4]), db: s(r[5]), cmd: s(r[6]), wait: s(r[7]), waitMs: n(r[8]), blockedBy: n(r[9]), cpu: n(r[10]), reads: n(r[11]), ms: r[12] == null ? null : n(r[12]), tran: n(r[13]), text: s(r[14]) }))
    }
    err.value = ''
    at.value = new Date().toLocaleTimeString()
  } catch (e) { err.value = String(e) } finally { busy.value = false }
}

const blockers = computed(() => new Set(rows.value.filter(r => r.blockedBy).map(r => r.blockedBy)))
// cadenas de bloqueo: raíz = bloquea a otras sin estar bloqueada (o su bloqueador no está en la lista); `seen` evita ciclos (deadlock)
const chains = computed(() => {
  const byId = new Map(rows.value.map(r => [r.id, r]))
  const kids = new Map<number, Row[]>()
  for (const r of rows.value) if (r.blockedBy) kids.set(r.blockedBy, [...(kids.get(r.blockedBy) ?? []), r])
  const out: { r: Row; d: number }[] = [], seen = new Set<number>()
  const walk = (r: Row, d: number) => { if (seen.has(r.id)) return; seen.add(r.id); out.push({ r, d }); (kids.get(r.id) ?? []).forEach(k => walk(k, d + 1)) }
  rows.value.filter(r => (!r.blockedBy || !byId.has(r.blockedBy)) && (kids.has(r.id) || r.blockedBy)).forEach(r => walk(r, 0))
  return out
})
const depth = computed(() => new Map(chains.value.map(c => [c.r.id, c.d])))
const roots = computed(() => chains.value.filter(c => !c.d && !c.r.blockedBy).length)
const shown = computed(() => {
  const f = q.value.trim().toLowerCase()
  const base = tab.value === 'blk' ? chains.value.map(c => c.r) : rows.value
  const out = base.filter(r =>
    (tab.value === 'blk' || !onlyActive.value || r.cmd || r.tran || r.blockedBy || blockers.value.has(r.id)) &&
    (!f || [r.id, r.login, r.host, r.app, r.db, r.cmd, r.wait, r.text].some(x => String(x).toLowerCase().includes(f))))
  return tab.value === 'ses' ? sesSort.sort(out, (r, i) => r[SES_KEYS[i]]) : out // en Bloqueos el orden es el del árbol
})
const dlShown = computed(() => dlSort.sort(dl.value, (r, i) => r[DL_KEYS[i]]))
const cur = computed(() => rows.value.find(r => r.id === sel.value) ?? null)
const dur = (ms: number | null) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`)

async function kill(r: Row, v: string) {
  ask.value = null
  if (v !== 'kill') return
  try {
    await execute(TAB, `KILL ${Math.trunc(r.id)}`, undefined, undefined, props.profile) // id numérico: no hay texto del usuario en el comando
    err.value = ''
  } catch (e) { err.value = `No se pudo terminar la sesión ${r.id}: ${e}` }
  await load()
}

let timer: ReturnType<typeof setInterval> | undefined
const esc = (e: KeyboardEvent) => e.key === 'Escape' && !ask.value && emit('close')
watch([tab, sort], () => void load())
onMounted(() => {
  window.addEventListener('keydown', esc)
  void load()
  timer = setInterval(() => auto.value && !manual.value && !ask.value && void load(), 5000)
})
onUnmounted(() => { window.removeEventListener('keydown', esc); clearInterval(timer); void closeTab(TAB) })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="mon" role="dialog" aria-label="Monitor de actividad" :style="maxed ? { width: '98vw', height: '96vh' } : undefined">
      <header>
        <h2>Monitor de actividad</h2>
        <input v-model="q" placeholder="Filtrar por sesión, login, equipo, base, texto…" />
        <select v-if="tab === 'top'" v-model="sort" title="Ordenar por"><option v-for="(l, k) in SORT_LABEL" :key="k" :value="k">{{ l }}</option></select>
        <label v-if="tab === 'ses'" class="chk"><input v-model="onlyActive" type="checkbox" /> Solo con actividad</label>
        <label v-if="!manual" class="chk"><input v-model="auto" type="checkbox" /> Cada 5 s</label>
        <button class="ghost" :disabled="busy" title="Actualizar" @click="load">⟳</button>
        <button class="ghost" :title="maxed ? 'Restaurar tamaño' : 'Maximizar'" @click="maxed = !maxed">{{ maxed ? '❐' : '□' }}</button>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <nav class="tabs">
        <button :class="{ on: tab === 'ses' }" @click="tab = 'ses'">Sesiones</button>
        <button :class="{ on: tab === 'blk' }" @click="tab = 'blk'">Bloqueos<span v-if="roots" class="badge">{{ roots }}</span></button>
        <button :class="{ on: tab === 'top' }" @click="tab = 'top'">Top consultas</button>
        <button :class="{ on: tab === 'perf' }" @click="tab = 'perf'">Rendimiento</button>
        <button :class="{ on: tab === 'dl' }" @click="tab = 'dl'">Deadlocks</button>
      </nav>
      <div v-if="err" class="bad err">{{ err }}</div>
      <div v-if="tab === 'top'" class="grid">
        <table :style="{ width: topTotal + 'px' }">
          <colgroup><col v-for="(w, i) in topW" :key="i" :style="{ width: w + 'px' }" /></colgroup>
          <thead><tr><th v-for="(c, i) in TOP_COLS" :key="c" class="sortable" :title="hint('top', c)" @click="topSort.click(i)">{{ c }}{{ topSort.mark(i) }}<span class="rz" @pointerdown.prevent="topResize(i, $event)" @click.stop /></th></tr></thead>
          <tbody>
            <tr v-for="(r, i) in topShown" :key="i" :class="{ on: top.indexOf(r) === selTop }" @click="selTop = top.indexOf(r)">
              <td>{{ r.db }}</td><td class="num">{{ r.runs.toLocaleString() }}</td><td class="num">{{ r.cpu.toLocaleString() }}</td><td class="num">{{ r.cpuAvg.toLocaleString() }}</td>
              <td class="num">{{ r.durAvg.toLocaleString() }}</td><td class="num">{{ r.reads.toLocaleString() }}</td><td class="num">{{ r.readsAvg.toLocaleString() }}</td><td>{{ r.last.replace('T', ' ').slice(0, 19) }}</td><td :title="r.text">{{ r.text }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!topShown.length" class="empty">{{ busy ? 'Cargando…' : 'Sin datos (caché de planes vacía o falta VIEW SERVER STATE)' }}</div>
      </div>
      <div v-else-if="tab === 'dl'" class="grid">
        <table :style="{ width: dlTotal + 'px' }">
          <colgroup><col v-for="(w, i) in dlW" :key="i" :style="{ width: w + 'px' }" /></colgroup>
          <thead><tr><th v-for="(c, i) in ['Hora', 'Base', 'Procesos', 'Víctima']" :key="c" class="sortable" :title="hint('dl', c)" @click="dlSort.click(i)">{{ c }}{{ dlSort.mark(i) }}<span class="rz" @pointerdown.prevent="dlResize(i, $event)" @click.stop /></th></tr></thead>
          <tbody>
            <tr v-for="(r, i) in dlShown" :key="i" :class="{ on: dl.indexOf(r) === selDl }" @click="selDl = dl.indexOf(r)"><td>{{ r.time }}</td><td>{{ r.db }}</td><td class="num">{{ r.n }}</td><td>{{ r.victim }}</td></tr>
          </tbody>
        </table>
        <div v-if="!dl.length" class="empty">{{ busy ? 'Cargando…' : 'Sin deadlocks registrados (system_health guarda solo los recientes y se vacía al reiniciar; requiere VIEW SERVER STATE)' }}</div>
      </div>
      <div v-else-if="tab === 'perf'" class="grid perf">
        <section v-if="diag.length" class="diag">
          <h3>Diagnóstico <small>(orientativo, según umbrales fijos)</small></h3>
          <ul><li v-for="(d, i) in diag" :key="i" :class="{ warn: d.warn }">{{ d.warn ? '⚠' : 'ℹ' }} {{ d.text }}</li></ul>
        </section>
        <section v-for="(b, i) in PERF" :key="b.title">
          <h3>{{ b.title }} <a class="lnk" title="Abrir la documentación de Microsoft" @click="openDoc(b.doc)">documentación ↗</a></h3><small>{{ b.hint }}</small>
          <table>
            <thead><tr><th v-for="(c, ci) in b.cols" :key="c" class="sortable" :title="hint(b.id, c)" @click="perfSort[i].click(ci)">{{ c }}{{ perfSort[i].mark(ci) }}</th></tr></thead>
            <tbody>
              <tr v-for="(r, j) in perfSort[i].sort(perf[i] ?? [], (x, c) => x[c])" :key="j"><td v-for="(v, c) in r" :key="c" :class="{ num: typeof v === 'number', warn: typeof v === 'number' && b.bad?.(c, v) }">
                <a v-if="b.id === 'wait' && c === 0" class="lnk" :title="waitTip(String(v))" @click="openWait(String(v))">{{ cell(v) }}</a><template v-else>{{ cell(v) }}</template>
              </td></tr>
              <tr v-if="!(perf[i] ?? []).length"><td :colspan="b.cols.length"><small>{{ busy ? 'Cargando…' : 'Sin datos (o falta VIEW SERVER STATE)' }}</small></td></tr>
            </tbody>
          </table>
        </section>
      </div>
      <div v-else class="grid">
        <table :style="{ width: total + 'px' }">
          <colgroup><col v-for="(w, i) in widths" :key="i" :style="{ width: w + 'px' }" /></colgroup>
          <thead>
            <tr><th v-for="(c, i) in COLS" :key="c" :class="{ sortable: tab === 'ses' }" :title="hint('ses', c)" @click="tab === 'ses' && sesSort.click(i)">{{ c }}{{ tab === 'ses' ? sesSort.mark(i) : '' }}<span class="rz" @pointerdown.prevent="startResize(i, $event)" @click.stop /></th></tr>
          </thead>
          <tbody>
            <tr v-for="r in shown" :key="r.id" :class="{ on: r.id === sel, blocked: r.blockedBy, blocker: blockers.has(r.id) && !r.blockedBy }" @click="sel = r.id">
              <td :style="tab === 'blk' ? { paddingLeft: 8 + (depth.get(r.id) ?? 0) * 12 + 'px' } : undefined">{{ tab === 'blk' && depth.get(r.id) ? '↳ ' : '' }}{{ r.id }}</td><td>{{ r.status }}</td><td>{{ r.login }}</td><td>{{ r.host }}</td><td class="app" :title="r.app">{{ r.app }}</td><td>{{ r.db }}</td>
              <td>{{ r.cmd }}</td><td :title="r.wait ? waitTip(r.wait) : ''"><a v-if="r.wait" class="lnk" @click.stop="openWait(r.wait)">{{ r.wait }}</a><small v-if="r.waitMs"> {{ r.waitMs }} ms</small></td>
              <td>{{ r.blockedBy || '' }}</td><td :class="{ warn: r.tran && !r.cmd }" :title="r.tran && !r.cmd ? 'Transacción abierta sin ejecutar nada: puede estar bloqueando' : ''">{{ r.tran || '' }}</td>
              <td class="num">{{ r.cpu.toLocaleString() }}</td><td class="num">{{ r.reads.toLocaleString() }}</td><td class="num">{{ dur(r.ms) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!shown.length" class="empty">{{ busy ? 'Cargando…' : rows.length ? (tab === 'blk' && !q ? 'Sin bloqueos' : 'Sin coincidencias') : 'No hay otras sesiones de usuario (o falta el permiso VIEW SERVER STATE)' }}</div>
      </div>
      <div v-if="tab !== 'perf'" class="detail">
        <pre v-if="detailText != null">{{ detailText || '(sin texto de consulta)' }}</pre>
        <small v-else>Selecciona una fila para ver su consulta.</small>
      </div>
      <footer>
        <small v-if="tab === 'perf'">Esperas e I/O son acumulados desde el último reinicio del servicio{{ at ? ' · ' + at : '' }}</small>
        <small v-else-if="tab === 'dl'">{{ dl.length }} deadlocks recientes de system_health{{ at ? ' · ' + at : '' }}</small>
        <small v-else-if="tab === 'top'">{{ topShown.length }} consultas · acumulado desde que el plan entró a caché{{ at ? ' · ' + at : '' }}</small>
        <small v-else>{{ shown.length }} de {{ rows.length }} sesiones{{ at ? ' · ' + at : '' }} · <span class="blocked-k">■</span> bloqueada <span class="blocker-k">■</span> bloquea a otras</small>
        <span class="sp" />
        <button v-if="tab === 'ses' || tab === 'blk'" class="danger" :disabled="!cur" title="KILL: termina la sesión y revierte su transacción" @click="ask = cur">Terminar sesión…</button>
      </footer>
    </div>
    <ConfirmDialog
      v-if="ask"
      :title="`Terminar la sesión ${ask.id}`"
      :message="`${ask.login} @ ${ask.host} (${ask.app || 'sin programa'}). Se cierra su conexión y se revierte lo que tenga sin confirmar${ask.tran ? ` (${ask.tran} transacción abierta)` : ''}.`"
      :choices="[{ label: 'Cancelar', value: 'cancel', focus: true }, { label: 'Terminar sesión', value: 'kill', danger: true }]"
      @choose="v => kill(ask!, v)"
    />
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.mon { display: flex; flex-direction: column; width: min(1200px, 96vw); height: min(680px, 90vh); min-width: 700px; min-height: 400px; max-width: 98vw; max-height: 96vh; resize: both; overflow: hidden; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; white-space: nowrap; }
header input[type='text'], header input:not([type]) { flex: 1; min-width: 0; }
.chk { display: flex; align-items: center; gap: 6px; white-space: nowrap; font-size: 13px; }
.err { padding: 6px 16px; white-space: pre-wrap; }
.bad { color: var(--bad-fg); }
.grid { position: relative; flex: 1 1 60%; min-height: 0; overflow: auto; }
table { table-layout: fixed; min-width: 100%; border-collapse: collapse; font-size: 12.5px; }
th { position: sticky; top: 0; padding: 5px 8px; text-align: left; background: var(--panel); border-bottom: 1px solid var(--border); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rz { position: absolute; right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
.rz:hover { background: var(--accent); }
td { padding: 4px 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-bottom: 1px solid var(--border); }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
td.warn { color: var(--warn-fg); font-weight: 700; }
tr { cursor: pointer; }
tr.blocked td:first-child, .blocked-k { color: #fb923c; box-shadow: inset 3px 0 #fb923c; }
tr.blocker td:first-child, .blocker-k { color: var(--bad-fg); box-shadow: inset 3px 0 var(--bad-fg); }
.blocked-k, .blocker-k { box-shadow: none; }
tr.on { background: var(--accent-bg); }
small { color: var(--muted); }
.diag ul { margin: 4px 0 0; padding: 0; list-style: none; font-size: 12.5px; }
.diag li { padding: 3px 0; }
.diag li.warn { color: var(--warn-fg); }
.sortable { cursor: pointer; user-select: none; }
.sortable:hover { color: var(--accent); }
.lnk { color: var(--accent); cursor: pointer; font-weight: 400; font-size: 12px; }
.lnk:hover { text-decoration: underline; }
.perf { padding: 4px 16px 12px; }
.perf h3 { margin: 12px 0 2px; font-size: 13px; }
.perf table { table-layout: auto; width: max-content; min-width: 0; margin-top: 4px; }
.perf td, .perf th { padding-right: 24px; }
.perf tr { cursor: default; }
.tabs { display: flex; gap: 4px; padding: 6px 16px 0; border-bottom: 1px solid var(--border); }
.tabs button { background: none; border: 0; border-bottom: 2px solid transparent; border-radius: 0; padding: 4px 12px; color: var(--muted); }
.tabs button.on { color: inherit; border-bottom-color: var(--accent); }
.badge { margin-left: 6px; padding: 0 6px; border-radius: 8px; background: var(--bad-fg); color: #fff; font-size: 11px; }
.empty { position: absolute; inset: 40px 0 0; display: grid; place-items: center; color: var(--muted); }
.detail { flex: 1 1 28%; min-height: 0; overflow: auto; padding: 8px 16px; border-top: 1px solid var(--border); background: var(--bg); }
pre { margin: 0; font: 13px Consolas, monospace; white-space: pre-wrap; word-break: break-word; user-select: text; }
footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
.sp { flex: 1; }
</style>
