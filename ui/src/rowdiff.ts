// Comparar dos conjuntos de filas: por columnas llave (qué filas cambiaron, faltan o sobran) o, sin llave, como conjuntos de filas completas.
// Sirve para comparar el resultado de una consulta entre servidores y los datos de una tabla entre bases. Puro y sin DOM: se prueba con Node.
import type { Value } from './api.ts'

export interface Source { columns: string[]; types?: string[]; length: number; get(r: number, c: number): Value }

// categorías del servidor cuyo valor es un número: solo ahí '1' y '1.0' son lo mismo (en un varchar '001' y '1' son distintos)
const NUMERIC = new Set(['bool', 'int', 'bigint', 'intn', 'float', 'money', 'decimal'])

export interface RowChange { a: number; b: number; cols: number[] } // cols = índices (en `cols` del resultado) de las celdas distintas
export interface RowDiff {
  /** columnas que están en los dos lados, con su posición en cada uno */
  cols: { name: string; a: number; b: number }[]
  onlyColsA: string[]
  onlyColsB: string[]
  keys: number[] // posición de las llaves dentro de `cols`
  onlyA: number[]
  onlyB: number[]
  changed: RowChange[]
  same: number
  /** filas con una llave repetida (solo se compara la primera de cada llave) */
  duplicateKeysA: number
  duplicateKeysB: number
}

/** Mismo valor aunque uno sea número y el otro texto (1, '1', '1.0'), y NULL solo con NULL. */
export function sameCell(a: Value | undefined, b: Value | undefined, loose = true): boolean {
  if (a === null || a === undefined) return b === null || b === undefined
  if (b === null || b === undefined) return false
  if (a === b) return true
  if (!loose) return String(a) === String(b)
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a) === String(b) || Number(a) === Number(b)
  const na = Number(a), nb = Number(b)
  if (a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb) && /^[+-]?\d/.test(String(a)) && /^[+-]?\d/.test(String(b))) {
    // números como texto (decimales, bigint): se comparan como texto normalizado si no caben en un double
    return Number.isSafeInteger(na) || !Number.isInteger(na) ? na === nb : String(a) === String(b)
  }
  return String(a) === String(b)
}

const SEP = '\u0001'
const norm = (v: Value, loose = true) => (v === null || v === undefined ? '\u0000NULL' : !loose ? String(v) : typeof v === 'number' || /^[+-]?\d+(\.\d+)?$/.test(String(v)) ? String(Number(v)) === 'NaN' ? String(v) : String(Number(v)) : String(v))

/**
 * keyNames vacío = sin llave: se compara como conjuntos de filas completas (las que sobran de un lado son "solo A" o "solo B").
 * Con llave: una fila de A y otra de B con la misma llave son la misma fila; si alguna celda difiere, está "cambiada".
 */
export function diffRows(A: Source, B: Source, keyNames: string[]): RowDiff {
  const lower = (s: string) => s.toLowerCase()
  const bIdx = new Map(B.columns.map((c, i) => [lower(c), i]))
  const cols: RowDiff['cols'] = []
  A.columns.forEach((name, a) => { const b = bIdx.get(lower(name)); if (b !== undefined) cols.push({ name, a, b }) })
  const inA = new Set(A.columns.map(lower))
  // comparación numérica flexible solo si las dos columnas son numéricas (sin tipos: como antes)
  const loose = cols.map(c => { const ta = A.types?.[c.a], tb = B.types?.[c.b]; return !ta || !tb || (NUMERIC.has(ta) && NUMERIC.has(tb)) })
  const out: RowDiff = {
    cols,
    onlyColsA: A.columns.filter(c => !bIdx.has(lower(c))),
    onlyColsB: B.columns.filter(c => !inA.has(lower(c))),
    keys: keyNames.map(k => cols.findIndex(c => lower(c.name) === lower(k))).filter(i => i >= 0),
    onlyA: [], onlyB: [], changed: [], same: 0, duplicateKeysA: 0, duplicateKeysB: 0,
  }

  if (!out.keys.length) {
    // sin llave: conjunto de filas completas con su cantidad (las repetidas cuentan)
    const rowKey = (S: Source, r: number, side: 'a' | 'b') => cols.map((c, i) => norm(S.get(r, c[side]), loose[i])).join(SEP)
    const pool = new Map<string, number[]>()
    for (let r = 0; r < B.length; r++) { const k = rowKey(B, r, 'b'); const l = pool.get(k); if (l) l.push(r); else pool.set(k, [r]) }
    for (let r = 0; r < A.length; r++) {
      const l = pool.get(rowKey(A, r, 'a'))
      if (l?.length) { l.shift(); out.same++ } else out.onlyA.push(r)
    }
    for (const l of pool.values()) out.onlyB.push(...l)
    out.onlyB.sort((x, y) => x - y)
    return out
  }

  const keyOf = (S: Source, r: number, side: 'a' | 'b') => out.keys.map(i => norm(S.get(r, cols[i][side]), loose[i])).join(SEP)
  const bRows = new Map<string, number>()
  for (let r = 0; r < B.length; r++) { const k = keyOf(B, r, 'b'); if (bRows.has(k)) out.duplicateKeysB++; else bRows.set(k, r) }
  const seen = new Set<string>()
  const compare = cols.map((_, i) => i).filter(i => !out.keys.includes(i))
  for (let r = 0; r < A.length; r++) {
    const k = keyOf(A, r, 'a')
    if (seen.has(k)) { out.duplicateKeysA++; continue }
    seen.add(k)
    const br = bRows.get(k)
    if (br === undefined) { out.onlyA.push(r); continue }
    const diff = compare.filter(i => !sameCell(A.get(r, cols[i].a), B.get(br, cols[i].b), loose[i]))
    if (diff.length) out.changed.push({ a: r, b: br, cols: diff })
    else out.same++
  }
  for (const [k, r] of bRows) if (!seen.has(k)) out.onlyB.push(r)
  out.onlyB.sort((x, y) => x - y)
  return out
}
