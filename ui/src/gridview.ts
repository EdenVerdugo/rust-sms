// Orden y filtro de un result set ya cargado, sin volver a ejecutar la consulta: se calcula una lista de números de fila y la
// grilla lee a través de ella. Puro y sin DOM: se prueba con Node.
// ponytail: síncrono; con millones de filas tarda un par de segundos. Si molesta, partir en bloques con await entre ellos.
import type { Value } from './api.ts'
import type { RowStore } from './rowstore.ts'

export interface Sort { c: number; desc: boolean }

const NUMERIC = new Set(['int', 'intn', 'bigint', 'float', 'money', 'decimal', 'bool'])
const collator = new Intl.Collator(undefined, { sensitivity: 'base' })

/** «columna:texto» filtra solo esa columna (nombre exacto, sin distinguir mayúsculas; gana el nombre más largo); si no, busca en todas. */
export function parseFilter(filter: string, columns: string[]): { col: number | null; text: string } {
  const f = filter.trim().toLowerCase()
  let col: number | null = null, len = 0
  columns.forEach((name, i) => { const k = name.trim().toLowerCase(); if (k && f.startsWith(k + ':') && k.length > len) { col = i; len = k.length } })
  return col === null ? { col, text: f } : { col, text: f.slice(len + 1).trim() }
}

/** Filas (posiciones del almacén original) que pasan el filtro, en el orden pedido. null = sin filtro ni orden (se muestra el original). */
export function buildOrder(rows: RowStore, n: number, types: string[], columns: string[], sort: Sort | null, filter: string): Int32Array | null {
  const { col, text: f } = parseFilter(filter, columns)
  if (!f && !sort) return null
  let idx: number[] = []
  if (f) {
    const nC = types.length
    for (let r = 0; r < n; r++) {
      for (let c = col ?? 0, end = col ?? nC - 1; c <= end; c++) {
        const v = rows.get(r, c)
        if (v !== null && String(v).toLowerCase().includes(f)) { idx.push(r); break }
      }
    }
  } else idx = Array.from({ length: n }, (_, i) => i)

  if (sort) {
    const num = NUMERIC.has(types[sort.c])
    const key = idx.map(r => rows.get(r, sort.c))
    const val = (v: Value) => (num ? Number(v === true ? 1 : v === false ? 0 : v) : String(v))
    const perm = Array.from(key.keys()).sort((a, b) => {
      const x = key[a], y = key[b]
      // los NULL van primero al ascender y últimos al descender; el empate conserva el orden original
      const d = x === null || y === null ? (x === null ? (y === null ? 0 : -1) : 1) : num ? (val(x) as number) - (val(y) as number) || 0 : collator.compare(val(x) as string, val(y) as string)
      return (sort.desc ? -d : d) || a - b
    })
    idx = perm.map(p => idx[p])
  }
  return Int32Array.from(idx)
}

/** Almacén que lee las filas del original en el orden de `order`. */
export function viewRows(base: RowStore, order: Int32Array): RowStore {
  return {
    length: order.length,
    get: (r, c) => base.get(order[r], c),
    row: r => base.row(order[r]),
    slice: (a, b) => { const o: Value[][] = []; for (let i = Math.max(0, a); i < Math.min(b, order.length); i++) o.push(base.row(order[i])); return o },
  }
}
