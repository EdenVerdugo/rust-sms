// Estado persistente de una copia entre conexiones (pausar, reanudar tras un corte de red y retomar al reabrir la app) y utilidades puras.
// Sin DOM: se prueba con Node. La orquestación está en CopyDb.vue y el SQL en copydb.ts.
import type { Target } from './multi.ts'

/** Estado de una tabla en la copia. creating = se estaba creando (si ya existe en el destino, la creamos nosotros); copying y failed se retoman desde el avance real del destino. */
export type TableState = 'pending' | 'creating' | 'created' | 'copying' | 'done' | 'failed' | 'skipped'

export interface JobTable { key: string; on: boolean; data: boolean; where: string; wcount: number | null; count: number; mb: number; st: TableState; copied: number; extras: boolean; active?: boolean /* un trabajador la estaba copiando al guardar */ }
export interface JobLog { ok: boolean; text: string }

export interface CopyJob {
  v: 1
  id: string
  started: number
  updated: number
  source: Target
  dst: Target
  dstDb: string
  newDb: string // nombre tecleado para crear la base destino («» = se eligió una existente)
  replace: boolean
  withModules: boolean
  maskTerms: string
  maxRows: string
  batch: string
  sync?: boolean // solo agrega las filas nuevas y actualiza las cambiadas en un destino existente
  parallel?: string // tablas copiadas a la vez
  bulk?: boolean // carga masiva (INSERT BULK) donde los tipos lo admiten
  elapsedMs?: number // tiempo que lleva copiando (sin pausas), para seguir contando al retomar
  maskSeed: number // semilla de la permutación del enmascarado: retomar da el mismo resultado que lo ya copiado
  dbReady: boolean
  modsDone: boolean
  tables: JobTable[]
  log: JobLog[]
}

export const RETRY_S = 30 // espera entre reintentos tras un corte de red
export const MAX_OUTAGE_MS = 6 * 3600_000 // si el corte dura más que esto, se detiene (se puede reanudar)
export const WATCHDOG_MS = 10 * 60_000 // una petición sin respuesta tanto tiempo se da por colgada (VPN caída sin error) y se reconecta
export const IDLE_STREAM_MS = 5 * 60_000 // lectura en streaming sin recibir filas tanto tiempo: se da por colgada

/** Una petición que no respondió a tiempo: se trata como corte de red. */
export class NetTimeout extends Error {
  constructor(msg = 'sin respuesta del servidor (tiempo de espera agotado)') { super(msg); this.name = 'NetTimeout' }
}

/**
 * ¿Es un corte de red (reintentable)? Los errores del backend llegan como texto; los de JS (validaciones, bugs) son Error y no se reintentan.
 * De SQL Server solo cuentan los de transporte (64, 233, 10053, 10054, 10060, 10061) y los fatales (nivel 20 o más).
 */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof NetTimeout) return true
  if (typeof e !== 'string') return false
  const m = /^Msg (\d+), nivel (\d+)/.exec(e)
  if (m) return [64, 233, 10053, 10054, 10060, 10061].includes(Number(m[1])) || Number(m[2]) >= 20
  return !/^(PASSWORD_REQUIRED|cancelado|sin conexión)/i.test(e)
}

/** "45 s", "12 min", "1 h 05 min". */
export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}

/** Una tabla está completa cuando se omitió a propósito, o cuando tiene estructura, datos (si se pidieron) e índices y claves. */
export const tableComplete = (t: Pick<JobTable, 'on' | 'st' | 'extras'>) => !t.on || t.st === 'skipped' || (t.st === 'done' && t.extras)

/** El trabajo terminó del todo: todas las tablas elegidas completas y, si se pidieron, los módulos. */
export const jobComplete = (j: Pick<CopyJob, 'tables' | 'withModules' | 'modsDone'>) => j.tables.every(tableComplete) && (!j.withModules || j.modsDone)

/** JSON del archivo de trabajo pendiente → trabajo, o null si falta, está vacío o no tiene la forma esperada. */
export function parseJob(json: string | null | undefined): CopyJob | null {
  if (!json?.trim()) return null
  try {
    const j = JSON.parse(json)
    const ok = j && j.v === 1 && typeof j.id === 'string' && j.source?.profileId && j.source?.db && j.dst?.profileId && typeof j.dstDb === 'string' && Array.isArray(j.tables) && typeof j.maskSeed === 'number'
    return ok ? { ...j, log: Array.isArray(j.log) ? j.log : [] } : null
  } catch { return null }
}

export const newSeed = () => Math.floor(Math.random() * 2 ** 31)
export const newJobId = () => `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
