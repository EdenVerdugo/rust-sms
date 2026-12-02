import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import type { DataSet, Value } from './api'

export type Format = 'csv' | 'json'
const CHUNK = 5000 // filas por escritura: memoria acotada y la UI sigue respondiendo

// CSV: comillas solo cuando hace falta; NULL = vacío; CRLF y BOM para que Excel lo abra bien en UTF-8
const csvCell = (v: Value) => {
  if (v === null) return ''
  const s = String(v)
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}
const csvRow = (r: Value[]) => r.map(csvCell).join(',') + '\r\n'

// JSON: nombres de columna únicos (SELECT 1 a, 2 a → a, a_1) y sin vacíos
function keys(cols: string[]) {
  const seen = new Map<string, number>()
  return cols.map((c, i) => {
    const base = c || `col${i + 1}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n ? `${base}_${n}` : base
  })
}

/** Pide dónde guardar y exporta el result set completo. Devuelve null si el usuario cancela. */
export async function exportSet(set: DataSet, fmt: Format, name: string) {
  const path = await save({ defaultPath: `${name}.${fmt}`, filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }] })
  if (!path) return null
  const write = (text: string, append: boolean) => invoke<void>('write_file', { path, text, append })
  const n = set.n // la consulta ya terminó; n no cambia durante la exportación

  if (fmt === 'csv') {
    await write('﻿' + csvRow(set.columns), false)
    for (let i = 0; i < n; i += CHUNK) await write(set.rows.slice(i, i + CHUNK).map(csvRow).join(''), true)
  } else {
    const k = keys(set.columns)
    await write('[', false)
    for (let i = 0; i < n; i += CHUNK) {
      const text = set.rows
        .slice(i, Math.min(n, i + CHUNK))
        .map((r, j) => (i + j ? ',\n' : '\n') + JSON.stringify(Object.fromEntries(k.map((c, x) => [c, r[x]]))))
        .join('')
      await write(text, true)
    }
    await write('\n]\n', true)
  }
  return { path, rows: n }
}

/** Guarda un valor binario "0x…" como archivo; el nombre sugerido lleva la extensión detectada. null si el usuario cancela. */
export async function saveBinary(hex: string, name: string, ext: string) {
  const path = await save({ defaultPath: `${name}.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'Todos los archivos', extensions: ['*'] }] })
  if (!path) return null
  await invoke<void>('save_hex', { path, hex })
  return path
}
