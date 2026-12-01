// Formato por columna (clic derecho en el encabezado): número con miles y decimales, o fecha con patrón.
// Es opt-in y solo afecta lo que se ve, se copia y se exporta; los INSERT/UPDATE/DELETE usan siempre el valor crudo.
import type { Value } from './api'

export type ColumnFormat = { kind: 'number'; thousands: boolean; decimals: number | null } | { kind: 'date'; pattern: string }

export const DEFAULT_DATE_PATTERN = 'YYYY-MM-DD HH:mm:ss'
const MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']
const NUMERIC_TYPES = new Set(['int', 'intn', 'bigint', 'decimal', 'money', 'float'])
const DATE_TYPES = new Set(['datetime', 'date'])

/** Qué formato sugerir al abrir el diálogo según el tipo de la columna. */
export const suggestKind = (type: string): 'number' | 'date' | null => (NUMERIC_TYPES.has(type) ? 'number' : DATE_TYPES.has(type) ? 'date' : null)

const pad = (n: number) => String(n).padStart(2, '0')

/** Aplica el patrón (YYYY YY MMMM MMM MM DD HH hh mm ss A) a un texto "YYYY-MM-DD[ HH:mm[:ss]]". Sin Date, para no correr el día por la zona horaria. */
export function formatDate(text: string, pattern: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const h24 = Number(h ?? 0)
  const tokens: Record<string, string> = {
    YYYY: y, YY: y.slice(2), MMMM: MONTHS[Number(mo) - 1], MMM: MONTHS[Number(mo) - 1], MM: mo, DD: d,
    HH: pad(h24), hh: pad(h24 % 12 || 12), mm: mi ?? '00', ss: s ?? '00', A: h24 < 12 ? 'AM' : 'PM',
  }
  return pattern.replace(/YYYY|YY|MMMM|MMM|MM|DD|HH|hh|mm|ss|A/g, t => tokens[t])
}

/** Separador de miles y/o cantidad fija de decimales (redondea solo si se pide una cantidad explícita). */
export function formatNumber(v: number | string, fmt: { thousands: boolean; decimals: number | null }): string | null {
  const n = Number(v)
  if (typeof v === 'string' && (v.trim() === '' || !Number.isFinite(n))) return null
  const text = fmt.decimals !== null ? n.toFixed(fmt.decimals) : String(v)
  if (!fmt.thousands) return text
  const [int, frac] = text.split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return frac === undefined ? grouped : `${grouped}.${frac}`
}

/** Valor a mostrar con el formato de la columna; si no aplica al valor, el de siempre. */
export function display(v: Value, fmt?: ColumnFormat): string {
  if (v === null) return 'NULL'
  if (fmt?.kind === 'number' && (typeof v === 'number' || typeof v === 'string')) return formatNumber(v, fmt) ?? String(v)
  if (fmt?.kind === 'date' && typeof v === 'string') return formatDate(v, fmt.pattern) ?? v
  return String(v)
}
