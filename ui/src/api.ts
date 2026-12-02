import { Channel, invoke } from '@tauri-apps/api/core'

// Enteros fuera del rango seguro de JS (±2^53) y binarios ("0x…") llegan como texto
export type Value = null | boolean | number | string
export interface ResultSet { columns: string[]; rows: Value[][] }
/** Result set en pantalla: `rows` no es reactivo (puede tener millones de filas); `n` avisa cuántas hay. */
export interface DataSet { columns: string[]; types: string[]; rows: Value[][]; n: number }

export interface Profile {
  id: string; name: string; host: string; port: number; user: string
  database: string | null; trust_cert: boolean; encrypt: boolean; save_password: boolean
}
export interface Store { last: string | null; profiles: Profile[] }

export const listProfiles = () => invoke<Store>('list_profiles')
export const saveProfile = (profile: Profile, password: string | null) => invoke<void>('save_profile', { profile, password })
export const deleteProfile = (id: string) => invoke<void>('delete_profile', { id })
/** Rechaza con "PASSWORD_REQUIRED" si el perfil no tiene contraseña guardada y no se pasó una. */
export const connectProfile = (id: string, password: string | null) => invoke<void>('connect_profile', { id, password })
export const disconnect = () => invoke<void>('disconnect')

export type Ev =
  | { kind: 'columns'; set: number; columns: string[]; types: string[] }
  | { kind: 'rows'; set: number; rows: Value[][] }
  | { kind: 'message'; text: string; number: number; class: number; line: number }
  | { kind: 'affected'; count: number }
  | { kind: 'truncated'; max: number }
  | { kind: 'end' }

/** Ejecuta en streaming: `on` recibe columnas, lotes de filas, mensajes y conteos. Rechaza con el error del servidor (llega tras los eventos). */
export function run(tab: string, sql: string, on: (e: Ev) => void, opts: { maxRows?: number; db?: string } = {}) {
  return new Promise<void>((resolve, reject) => {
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
    invoke<void>('execute', { tab, sql, maxRows: opts.maxRows ?? 0, initDb: opts.db || null, onEvent: ch }).then(
      () => { result = {}; fin() },
      err => {
        result = { err }
        fin()
        setTimeout(() => { ended = true; fin() }, 1500) // si falló antes de enviar End (argumentos inválidos)
      },
    )
  })
}

/** Junta todo en memoria: para consultas internas pequeñas (explorador, USE, DB_NAME). */
export async function execute(tab: string, sql: string, db?: string) {
  const out: ResultSet[] = []
  await run(tab, sql, (e) => {
    if (e.kind === 'columns') out[e.set] = { columns: e.columns, rows: [] }
    else if (e.kind === 'rows') for (const r of e.rows) out[e.set].rows.push(r)
  }, { db })
  return out
}

export const cancel = (tab: string) => invoke<void>('cancel', { tab })
export const closeTab = (tab: string) => invoke<void>('close_tab', { tab })
