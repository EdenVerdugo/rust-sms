import { Channel, invoke } from '@tauri-apps/api/core'
import type { RowStore } from './rowstore'
import { readOnlyGuard } from './readonly'

// Enteros fuera del rango seguro de JS (±2^53) y binarios ("0x…") llegan como texto
export type Value = null | boolean | number | string
export interface ResultSet { columns: string[]; types: string[]; rows: Value[][] }
/** Result set en pantalla: `rows` no es reactivo (puede tener millones de filas); `n` avisa cuántas hay. */
export interface DataSet { columns: string[]; types: string[]; rows: RowStore; n: number }

export interface Profile {
  id: string; name: string; host: string; port: number; user: string
  database: string | null; trust_cert: boolean; encrypt: boolean; save_password: boolean
  color?: string | null; prod?: boolean
  /** solo lectura: la app rechaza sentencias que escriben (ver readonly.ts) */
  read_only?: boolean
  /** asistente (Claude): qué puede salir de la conexión — off: nada, schema: solo estructura (por defecto), data: estructura y filas de muestra */
  assistant?: 'off' | 'schema' | 'data'
  /** grupo de servidores (texto libre); vacío = sin grupo */
  group?: string | null
}
export interface Store { last: string | null; profiles: Profile[]; groups?: string[] }

/** Nombres de grupo: los creados más los que usan las conexiones, ordenados. */
export const groupNames = (st: Store) => [...new Set([...(st.groups ?? []), ...st.profiles.map(p => p.group?.trim() ?? '')].filter(Boolean))].sort((a, b) => a.localeCompare(b))
export const addGroup = (name: string) => invoke<void>('add_group', { name })
/** `to` null elimina el grupo (sus conexiones quedan sin grupo). */
export const renameGroup = (from: string, to: string | null) => invoke<void>('rename_group', { from, to })

export const listProfiles = () => invoke<Store>('list_profiles')
export const saveProfile = (profile: Profile, password: string | null) => invoke<void>('save_profile', { profile, password })
export const deleteProfile = (id: string) => invoke<void>('delete_profile', { id })
/** Rechaza con "PASSWORD_REQUIRED" si el perfil no tiene contraseña guardada y no se pasó una. */
export const connectProfile = (id: string, password: string | null) => invoke<void>('connect_profile', { id, password })
export const testConnection = (profile: Profile, password: string | null) => invoke<string>('test_connection', { profile, password })
export const unlockProfile = (id: string, password: string) => invoke<void>('unlock_profile', { id, password })
export const disconnect = () => invoke<void>('disconnect')

export type Ev =
  | { kind: 'columns'; set: number; columns: string[]; types: string[] }
  | { kind: 'rows'; set: number; rows: Value[][] }
  | { kind: 'message'; text: string; number: number; class: number; line: number }
  | { kind: 'affected'; count: number }
  | { kind: 'truncated'; max: number }
  | { kind: 'end' }

/** Ejecuta en streaming: `on` recibe columnas, lotes de filas, mensajes y conteos. Rechaza con el error del servidor (llega tras los eventos). */
export function run(tab: string, sql: string, on: (e: Ev) => void, opts: { maxRows?: number; db?: string; noRetry?: boolean; profile?: string; maxUnacked?: number } = {}) {
  return new Promise<void>((resolve, reject) => {
    // conexión de solo lectura: único punto por el que pasa todo lo que se envía al servidor (editor, explorador, edición de la grilla, comparadores…)
    const blocked = readOnlyGuard.check(tab, sql, opts.profile)
    if (blocked) { reject(new Error(blocked)); return }
    const ch = new Channel<Ev>()
    let result: { err?: unknown } | null = null
    let ended = false
    // el canal y la respuesta del comando viajan por separado: se termina cuando llegaron ambos
    const fin = () => {
      if (!ended || !result) return
      if (result.err !== undefined) reject(result.err)
      else resolve()
    }
    ch.onmessage = e => {
      if (e.kind === 'end') { ended = true; fin() } else on(e)
    }
    invoke<void>('execute', { tab, sql, maxRows: opts.maxRows ?? 0, initDb: opts.db || null, noRetry: opts.noRetry ?? null, profile: opts.profile ?? null, maxUnacked: opts.maxUnacked ?? null, onEvent: ch }).then(
      () => { result = {}; fin() },
      err => {
        result = { err }
        fin()
        setTimeout(() => { ended = true; fin() }, 1500) // si falló antes de enviar End (argumentos inválidos)
      },
    )
  })
}

/** Lectura con freno (`maxUnacked` de `run`): avisa que se consumieron `n` filas y la lectura puede seguir. */
export const ackRows = (tab: string, n: number) => { void invoke('ack_rows', { tab, n }).catch(() => {}) }

/** Junta todo en memoria: para consultas internas pequeñas (explorador, USE, DB_NAME). */
export async function execute(tab: string, sql: string, db?: string, noRetry?: boolean, profile?: string) {
  const out: ResultSet[] = []
  await run(tab, sql, (e) => {
    if (e.kind === 'columns') out[e.set] = { columns: e.columns, types: e.types, rows: [] }
    else if (e.kind === 'rows') for (const r of e.rows) out[e.set].rows.push(r)
  }, { db, noRetry, profile })
  return out
}

/**
 * Carga masiva (INSERT BULK de TDS) de `rows` en `table`, en UNA transacción (entran todas o ninguna), conservando los valores IDENTITY. Es varias veces más
 * rápida que armar INSERT. Rechaza con «BULK_UNSUPPORTED» ANTES de enviar nada si algún tipo o valor no se sabe convertir: quien llama usa INSERT.
 */
export function bulkWrite(tab: string, table: string, columns: string[], rows: Value[][], db?: string, profile?: string): Promise<number> {
  const blocked = readOnlyGuard.check(tab, `INSERT INTO ${table} VALUES (1)`, profile) // misma regla de solo lectura que el resto de lo que se envía
  if (blocked) return Promise.reject(new Error(blocked))
  return invoke<number>('bulk_write', { tab, table, columns, rows, initDb: db || null, profile: profile ?? null })
}

export const cancel = (tab: string) => invoke<void>('cancel', { tab })
export const closeTab = (tab: string) => { readOnlyGuard.forgetTab(tab); return invoke<void>('close_tab', { tab }) }
/** Cambia el servidor de una pestaña: sus consultas siguientes van a ese perfil (null = la conexión activa) con una conexión nueva. */
export const setTabProfile = (tab: string, profile: string | null) => { readOnlyGuard.setTab(tab, profile); return invoke<void>('set_tab_profile', { tab, profile }) }

export type ExportEv = { kind: 'progress'; rows: number } | { kind: 'done'; rows: number } | { kind: 'error'; message: string } | { kind: 'cancelled' }

/**
 * Ejecuta la consulta en una conexión propia y la escribe directo en `path` (sin tope de filas, sin pasar por la UI).
 * `on` recibe el avance; la promesa se resuelve con el evento final: done, error o cancelled.
 */
export function exportToFile(sql: string, path: string, format: 'csv' | 'json', db: string, on: (e: ExportEv) => void, profile?: string) {
  return new Promise<ExportEv>(resolve => {
    const ch = new Channel<ExportEv>()
    ch.onmessage = e => (e.kind === 'progress' ? on(e) : resolve(e))
    const blocked = readOnlyGuard.check('__export', sql, profile)
    if (blocked) { resolve({ kind: 'error', message: blocked }); return }
    invoke<void>('export_to_file', { sql, path, format, initDb: db || null, profile: profile ?? null, onEvent: ch }).catch(e => resolve({ kind: 'error', message: String(e) }))
  })
}

/** Cancela la exportación en curso. */
export const cancelExport = () => invoke<void>('cancel', { tab: '__export' })

/** Avisa al backend que la ventana ya es usable (editor creado y sesión restaurada). Solo deja rastro con SMS_PERF_LOG, para medir el arranque. */
export const appReady = () => invoke<void>('app_ready')
/** Copia entre conexiones pendiente (JSON); vacío o null = ninguna. */
export const copyJobLoad = () => invoke<string | null>('copyjob_load')
export const copyJobSave = (json: string) => invoke<void>('copyjob_save', { json })
