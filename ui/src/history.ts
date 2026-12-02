// Historial de consultas ejecutadas: lógica pura (se prueba con Node) y guardado en history.json de la carpeta de datos de la app.
export interface Entry {
  sql: string
  at: number // ms desde 1970
  server: string // nombre del perfil
  db: string
  ms: number
  /** filas devueltas; null si falló */
  rows: number | null
  error?: string
}

export const MAX_ENTRIES = 500
export const MAX_SQL = 50_000 // una consulta enorme (un script pegado) no debe inflar el archivo

/** La consulta pasa al principio; si es igual a la anterior (mismo texto, servidor y base) solo se actualiza esa entrada. */
export function addEntry(list: Entry[], e: Entry): Entry[] {
  const sql = e.sql.length > MAX_SQL ? e.sql.slice(0, MAX_SQL) : e.sql
  const entry = { ...e, sql }
  const [first, ...rest] = list
  const same = first && first.sql === sql && first.server === e.server && first.db === e.db
  return [entry, ...(same ? rest : list)].slice(0, MAX_ENTRIES)
}

/** Todas las palabras (sin importar mayúsculas) deben aparecer en la consulta, la base o el servidor. */
export function filterEntries(list: Entry[], q: string): Entry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter(e => {
    const hay = `${e.sql}\n${e.db}\n${e.server}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

/** Primera línea con texto, recortada, para la lista. */
export function preview(sql: string, max = 120): string {
  const line = sql.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? ''
  return line.length > max ? line.slice(0, max) + '…' : line
}

/** "hoy 14:05", "ayer 09:30" o "3 dic 2026 18:00". */
export function when(at: number, now = Date.now()): string {
  const d = new Date(at), n = new Date(now)
  const hm = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hour12: false })
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(n) - day(d)) / 86_400_000)
  if (diff === 0) return `hoy ${hm}`
  if (diff === 1) return `ayer ${hm}`
  return `${d.toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })} ${hm}`
}

export function parseHistory(raw: string | null): Entry[] {
  try {
    const v = raw ? JSON.parse(raw) : null
    return v && v.v === 1 && Array.isArray(v.entries) ? (v.entries as Entry[]).filter(e => e && typeof e.sql === 'string') : []
  } catch {
    return [] // un archivo dañado no impide arrancar
  }
}
export const serializeHistory = (entries: Entry[]) => JSON.stringify({ v: 1, entries })
