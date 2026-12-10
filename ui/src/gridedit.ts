// Edición de datos en la grilla: validar lo escrito según el tipo de la columna y armar el script que aplica los cambios.
// Puro y sin DOM: se prueba con Node.
import type { Value } from './api.ts'
import { sqlLiteral } from './codegen.ts'

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'

/** Categorías de tipo (las que manda el servidor) que se pueden editar como texto en una celda. */
const EDITABLE = new Set(['bool', 'int', 'intn', 'bigint', 'float', 'money', 'decimal', 'datetime', 'date', 'time', 'datetimeoffset', 'guid', 'string'])
export const isEditableType = (category: string) => EDITABLE.has(category)

export type Parsed = { ok: true; value: Value } | { ok: false; error: string }
const bad = (error: string): Parsed => ({ ok: false, error })

const TRUE = new Set(['1', 'true', 'verdadero', 'sí', 'si', 'yes'])
const FALSE = new Set(['0', 'false', 'falso', 'no'])

/** Convierte lo escrito en el valor de la celda según la categoría de tipo; un texto vacío es NULL salvo en columnas de texto. */
export function parseInput(text: string, category: string): Parsed {
  const t = text.trim()
  if (category === 'string') return { ok: true, value: text }
  if (t === '') return { ok: true, value: null }
  switch (category) {
    case 'int':
    case 'intn':
    case 'bigint': {
      if (!/^[+-]?\d+$/.test(t)) return bad('Escribe un número entero.')
      const s = t.replace(/^\+/, '')
      const n = Number(s)
      return { ok: true, value: Number.isSafeInteger(n) ? n : s } // fuera del rango seguro de JS viaja como texto, como lo manda el servidor
    }
    case 'float': {
      if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return bad('Escribe un número.')
      return { ok: true, value: Number(t) }
    }
    case 'money':
    case 'decimal':
      return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? { ok: true, value: t.replace(/^\+/, '') } : bad('Escribe un número decimal (con punto).')
    case 'bool': {
      const l = t.toLowerCase()
      return TRUE.has(l) ? { ok: true, value: true } : FALSE.has(l) ? { ok: true, value: false } : bad('Escribe 1 o 0 (también true/false, sí/no).')
    }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(t) ? { ok: true, value: t } : bad('Fecha como AAAA-MM-DD.')
    case 'time':
      return /^\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?$/.test(t) ? { ok: true, value: t } : bad('Hora como HH:MM:SS.')
    case 'datetime':
      return /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?)?$/.test(t) ? { ok: true, value: t.replace('T', ' ') } : bad('Fecha y hora como AAAA-MM-DD HH:MM:SS.')
    case 'datetimeoffset':
      return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?\s*(Z|[+-]\d{2}:\d{2})?$/.test(t) ? { ok: true, value: t } : bad('Fecha y hora con zona: AAAA-MM-DD HH:MM:SS +00:00.')
    case 'guid':
      return /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/.test(t) ? { ok: true, value: t } : bad('GUID con el formato xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.')
    default:
      return bad('Este tipo de columna no se puede editar aquí.')
  }
}

/** Mismo valor aunque uno venga como número y el otro como texto. */
export const sameValue = (a: Value | undefined, b: Value | undefined) => (a === null || a === undefined ? b === null || b === undefined : b !== null && b !== undefined && String(a) === String(b))

/** Literal T-SQL; las fechas con espacio se escriben con T (ISO 8601), que no depende del idioma de la sesión. */
export function literal(v: Value, category: string): string {
  if (typeof v === 'string' && (category === 'datetime' || category === 'datetimeoffset') && /^\d{4}-\d{2}-\d{2} \d/.test(v)) return `'${v.replace(' ', 'T').replace(/ ([+-]\d\d:\d\d)$/, '$1')}'` // datetimeoffset: con T no admite el espacio antes de la zona
  if (typeof v === 'string' && category === 'string') return `N'${v.replace(/'/g, "''")}'` // siempre N: no se pierden acentos en columnas nvarchar
  return sqlLiteral(v, category)
}

export interface Col { name: string; type: string; identity?: boolean } // type = categoría; identity: columna IDENTITY (solo al insertar con valor explícito)
export interface RowUpdate { key: Value[]; set: { col: Col; value: Value }[] }
/** Fila nueva: solo las columnas con valor; sin ninguna va con DEFAULT VALUES (el servidor pone los valores por defecto). */
export interface RowInsert { cols: { col: Col; value: Value }[] }

const where = (keys: Col[], key: Value[]) => keys.map((k, i) => `${q(k.name)} = ${literal(key[i], k.type)}`).join(' AND ')
const keyText = (keys: Col[], key: Value[]) => keys.map((k, i) => `${k.name} = ${key[i]}`).join(', ')
const esc = (t: string) => t.replace(/'/g, "''").replace(/%/g, '%%') // dentro de RAISERROR: comillas y % (formato) escapados

/**
 * Script que aplica los cambios en una sola transacción: cada UPDATE o DELETE debe afectar exactamente una fila; si no,
 * ROLLBACK y error, sin dejar nada a medias. Cada sentencia lleva su propia llave en el WHERE.
 */
export function buildScript(table: string, keys: Col[], updates: RowUpdate[], deletes: Value[][], inserts: RowInsert[] = []): string {
  const out: string[] = ['SET XACT_ABORT ON;', 'DECLARE @n int;', 'BEGIN TRAN;']
  // RAISERROR (y no THROW) para que funcione también en SQL Server 2008; %d recibe las filas afectadas
  const check = (what: string, key: Value[]) =>
    `IF @n <> 1 BEGIN ROLLBACK TRAN; RAISERROR(N'${esc(`${what} (${keyText(keys, key)}) afectó`)} %d filas en vez de 1: se revirtió todo.', 16, 1, @n); RETURN; END`
  for (const u of updates) {
    out.push(`UPDATE ${table} SET ${u.set.map(s => `${q(s.col.name)} = ${literal(s.value, s.col.type)}`).join(', ')} WHERE ${where(keys, u.key)}; SET @n = @@ROWCOUNT;`)
    out.push(check('El UPDATE', u.key))
  }
  for (const k of deletes) {
    out.push(`DELETE FROM ${table} WHERE ${where(keys, k)}; SET @n = @@ROWCOUNT;`)
    out.push(check('El DELETE', k))
  }
  for (const ins of inserts) {
    // un valor explícito en una columna IDENTITY pide IDENTITY_INSERT, que se apaga justo después
    const ident = ins.cols.some(c => c.col.identity)
    out.push(ins.cols.length
      ? `${ident ? `SET IDENTITY_INSERT ${table} ON; ` : ''}INSERT INTO ${table} (${ins.cols.map(c => q(c.col.name)).join(', ')}) VALUES (${ins.cols.map(c => literal(c.value, c.col.type)).join(', ')}); SET @n = @@ROWCOUNT;${ident ? ` SET IDENTITY_INSERT ${table} OFF;` : ''}`
      : `INSERT INTO ${table} DEFAULT VALUES; SET @n = @@ROWCOUNT;`)
    out.push(`IF @n <> 1 BEGIN ROLLBACK TRAN; RAISERROR(N'El INSERT afectó %d filas en vez de 1: se revirtió todo.', 16, 1, @n); RETURN; END`)
  }
  out.push('COMMIT TRAN;')
  return out.join('\n')
}
