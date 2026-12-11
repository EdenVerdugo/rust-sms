// Copiar una base a otra conexión (típico: producción → desarrollo) leyendo por una y escribiendo por la otra, sin acceso al disco de ningún servidor.
// Este módulo arma el T-SQL; puro y sin DOM: se prueba con Node. La orquestación (conexiones, progreso, errores) está en CopyDb.vue.
import type { Value } from './api.ts'
import { literal } from './gridedit.ts'
import { writeFindings } from './readonly.ts'
import type { Module } from './schemacmp.ts'
import { fullName, type ColDdl, type TableDdl } from './scriptgen.ts'

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")

export const PAGE = 1000 // lote recomendado: filas por lectura paginada y por INSERT
export const MAX_STMT_ROWS = 1000 // máximo de filas en un INSERT … VALUES
export const INSERT_ROWS = PAGE
export const MIN_BATCH = 10, MAX_BATCH = 20000
const MAX_CHARS = 1_000_000 // tamaño de un INSERT: con blobs grandes se parte antes
export const BATCH_CHARS = 2_000_000 // al leer en streaming: se escribe al juntar ~esto, aunque falten filas para una página

/** Columnas que se copian: no las calculadas ni rowversion (el servidor las genera). */
export const copyCols = (m: TableDdl): ColDdl[] => m.columns.filter(c => !c.computed && !/^(timestamp|rowversion)$/i.test(c.type))

const isLob = (t: string) => /\(max\)|^(image|text|ntext|xml)$/i.test(t)
/** Filas por página con el lote elegido: la décima parte si hay columnas grandes, para no traer cientos de MB de una vez. */
export const pageSize = (m: TableDdl, batch = PAGE) => (copyCols(m).some(c => isLob(c.type)) ? Math.max(MIN_BATCH, Math.round(batch / 10)) : batch)

/** Lote válido (entero entre MIN_BATCH y MAX_BATCH) o null. */
export const parseBatch = (s: string) => (/^\d+$/.test(s.trim()) && Number(s) >= MIN_BATCH && Number(s) <= MAX_BATCH ? Number(s) : null)

/** "1.2 GB", "340 MB" o "12 KB" a partir de megabytes. */
export const fmtSize = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB` : mb >= 1 ? `${Math.round(mb)} MB` : `${Math.round(mb * 1024)} KB`)

/** Tamaño aproximado de una fila (caracteres de sus textos y binarios en hexadecimal). */
export const rowChars = (r: Value[]) => r.reduce<number>((a, v) => a + (typeof v === 'string' ? v.length : 8), 0)

/**
 * Llave para leer por páginas (WHERE llave > última): la PK o un índice único sin filtro cuyas columnas no admiten NULL y se copian.
 * null = sin llave: la tabla se lee de una vez (en streaming, pero sin tope de memoria si el destino es más lento).
 */
export function pageKey(m: TableDdl): string[] | null {
  const cols = new Map(copyCols(m).map(c => [c.name, c]))
  const ok = m.indexes.filter(i => (i.primaryKey || i.unique || i.uniqueConstraint) && !i.filter && i.keys.length && i.keys.every(k => cols.get(k.name) && !cols.get(k.name)!.nullable))
  const best = ok.find(i => i.primaryKey) ?? ok[0]
  return best ? best.keys.map(k => k.name) : null
}

/** SELECT de una página. `last` = valores y tipos (categorías) de la llave de la última fila leída; sin él, la primera página. */
export function pageSql(m: TableDdl, keys: string[] | null, last: { values: Value[]; types: string[] } | null, top?: number, filter?: string): string {
  const cols = copyCols(m).map(c => q(c.name)).join(', ')
  const from = `FROM ${fullName(m.schema, m.name)}`
  const t = top ? `TOP (${top}) ` : ''
  const user = filter?.trim() ? `(${filter.trim()})` : '' // el filtro del usuario, ya validado con whereError (paréntesis balanceados: no puede romper el AND de la llave)
  if (!keys) return `SELECT ${t}${cols} ${from}${user ? ` WHERE ${user}` : ''}`
  // comparación lexicográfica de la llave compuesta: (a > x) OR (a = x AND b > y) …
  const eq = (i: number) => `${q(keys[i])} = ${literal(last!.values[i], last!.types[i])}`
  const after = last ? keys.map((k, i) => '(' + [...keys.slice(0, i).map((_, j) => eq(j)), `${q(k)} > ${literal(last.values[i], last.types[i])}`].join(' AND ') + ')').join(' OR ') : ''
  const where = user && after ? ` WHERE ${user} AND (${after})` : user ? ` WHERE ${user}` : after ? ` WHERE ${after}` : ''
  return `SELECT ${t}${cols} ${from}${where} ORDER BY ${keys.map(q).join(', ')}`
}

/** Filas que cumplen el filtro (para estimar lo que se copiará). */
export const countSql = (m: TableDdl, filter: string) => `SELECT COUNT_BIG(*) FROM ${fullName(m.schema, m.name)} WHERE (${filter.trim()})`

/**
 * Pista cuando el servidor dice «nombre de columna no válido» (Msg 207): qué columnas tiene de verdad la tabla en el origen y, si el nombre escrito solo difiere
 * en mayúsculas de una columna real, cuál es (en una base con colación sensible a mayúsculas, _CS_, «fechafactura» no es «FechaFactura»).
 */
export function columnHint(filter: string, columns: string[], caseSensitive: boolean): string {
  const words = filter.replace(/'(?:[^']|'')*'/g, ' ').match(/[A-Za-zÀ-ÿ_][\wÀ-ÿ$#@]*/g) ?? []
  const byLower = new Map(columns.map(c => [c.toLowerCase(), c]))
  const wrongCase = [...new Set(words)].flatMap(w => { const c = byLower.get(w.toLowerCase()); return c && c !== w ? [[w, c]] : [] })
  const cols = `Columnas de esta tabla en el origen: ${columns.slice(0, 40).join(', ')}${columns.length > 40 ? `… (${columns.length})` : ''}.`
  if (!wrongCase.length) return cols
  const fix = wrongCase.map(([w, c]) => `«${w}» se llama «${c}»`).join('; ')
  return `${fix}${caseSensitive ? ': esta base distingue mayúsculas, escríbelo exacto.' : '.'} ${cols}`
}

/** Validación del servidor sin traer filas: falla si el filtro no compila (columna inexistente, tipos incompatibles…). */
export const probeSql = (m: TableDdl, filter: string) => `SELECT TOP (0) 1 AS x FROM ${fullName(m.schema, m.name)} WHERE (${filter.trim()})`

/**
 * Revisa un filtro WHERE escrito a mano antes de usarlo: una sola condición (sin ; ni comentarios), comillas y paréntesis balanceados (si no, rompería el
 * AND de la paginación y la copia no terminaría) y sin sentencias que escriban datos (reutiliza el detector del modo solo lectura). null = válido o vacío.
 */
export function whereError(filter: string): string | null {
  const t = filter.trim()
  if (!t) return null
  let depth = 0, i = 0
  const skip = (close: string) => { // salta un literal o identificador entre `close`; ese carácter duplicado es un escape
    for (i++; i < t.length; i++) { if (t[i] === close) { if (t[i + 1] === close) i++; else return true } }
    return false
  }
  while (i < t.length) {
    const c = t[i]
    if (c === "'" || c === '"' || c === '[') { if (!skip(c === '[' ? ']' : c)) return c === '[' ? 'Corchete sin cerrar.' : 'Comilla sin cerrar.'; i++; continue }
    if (c === ';') return 'Escribe una sola condición: sin «;».'
    if ((c === '-' && t[i + 1] === '-') || (c === '/' && t[i + 1] === '*')) return 'No uses comentarios (-- ni /* */).'
    if (c === '(') depth++
    else if (c === ')' && --depth < 0) return 'Hay un «)» sin su «(».'
    i++
  }
  if (depth) return 'Falta cerrar un «(».'
  const w = writeFindings(`SELECT 1 FROM t WHERE ${t}`)
  return w.length ? `Un filtro solo puede leer datos (${w[0].what}).` : null
}

/** INSERT de las filas leídas (columnas en el orden de `copyCols`), partidos por cantidad y tamaño. Van sin transacción: `pageBatches` los agrupa y envuelve. */
export function insertSql(m: TableDdl, rows: Value[][], types: string[], perStmt = INSERT_ROWS): string[] {
  perStmt = Math.min(MAX_STMT_ROWS, Math.max(1, perStmt))
  const head = `INSERT INTO ${fullName(m.schema, m.name)} (${copyCols(m).map(c => q(c.name)).join(', ')}) VALUES\n`
  const out: string[] = []
  let cur: string[] = [], size = 0
  const flush = () => {
    if (cur.length) out.push(head + cur.join(',\n') + ';')
    cur = []; size = 0
  }
  for (const r of rows) {
    const v = '(' + r.map((x, i) => literal(x, types[i])).join(', ') + ')'
    if (cur.length >= perStmt || (cur.length && size + v.length > MAX_CHARS)) flush()
    cur.push(v); size += v.length
  }
  flush()
  return out
}

export const BATCH_TX_CHARS = 8_000_000 // tamaño máximo (texto SQL) de una transacción de carga

/**
 * Envuelve INSERT en UNA transacción: o entran todos o ninguno (si la conexión muere a mitad, el servidor revierte). Así lo que hay en el destino es siempre
 * un prefijo ordenado de lo copiado y retomar parte de la llave máxima del destino. Con IDENTITY se inserta el valor original y se deja en OFF aunque falle.
 */
export function wrapPage(m: TableDdl, stmts: string[]): string {
  const tbl = fullName(m.schema, m.name)
  const identity = copyCols(m).some(c => c.identity)
  const id = (on: string) => (identity ? `SET IDENTITY_INSERT ${tbl} ${on};\n` : '')
  return `SET XACT_ABORT ON;\nBEGIN TRY\nBEGIN TRAN;\n${id('ON')}${stmts.join('\n')}\n${id('OFF')}COMMIT TRAN;\nEND TRY\nBEGIN CATCH\nIF @@TRANCOUNT > 0 ROLLBACK TRAN;\n${id('OFF')}DECLARE @e nvarchar(2048) = ERROR_MESSAGE(), @n int = ERROR_NUMBER();\nRAISERROR(N'Msg %d: %s', 16, 1, @n, @e);\nEND CATCH;\nSET XACT_ABORT OFF;`
}

/** Las filas de una página como transacciones de a lo sumo `maxChars` caracteres, en el orden de las filas. */
export function pageBatches(m: TableDdl, rows: Value[][], types: string[], perStmt = INSERT_ROWS, maxChars = BATCH_TX_CHARS): string[] {
  const out: string[] = []
  let cur: string[] = [], size = 0
  for (const st of insertSql(m, rows, types, perStmt)) {
    if (cur.length && size + st.length > maxChars) { out.push(wrapPage(m, cur)); cur = []; size = 0 }
    cur.push(st); size += st.length
  }
  if (cur.length) out.push(wrapPage(m, cur))
  return out
}

/** Valores de la llave más alta ya copiada al destino (en el orden de `keys`): desde ahí se retoma. */
export const maxKeySql = (m: TableDdl, keys: string[]) => `SELECT TOP (1) ${keys.map(q).join(', ')} FROM ${fullName(m.schema, m.name)} ORDER BY ${keys.map(k => `${q(k)} DESC`).join(', ')}`

/** Vacía la tabla del destino (TRUNCATE; si no se puede, DELETE) para volver a copiarla desde cero. */
export const emptyTableSql = (m: TableDdl) => {
  const t = fullName(m.schema, m.name)
  return `BEGIN TRY\nTRUNCATE TABLE ${t};\nEND TRY\nBEGIN CATCH\nDELETE FROM ${t};\nEND CATCH`
}

/**
 * Llave con la que se puede retomar una tabla a la mitad leyendo el destino (`pageKey` sin columnas de texto, cuyo orden depende de la colación del destino, ni
 * enmascaradas, cuyo valor en el destino ya no es el del origen). null = al retomar se vacía la tabla y se copia desde cero.
 */
export function resumeKey(m: TableDdl, masked: Set<string>): string[] | null {
  const keys = pageKey(m)
  const byName = new Map(m.columns.map(c => [c.name, c]))
  return keys && keys.every(k => !masked.has(k) && !/char|text|xml/i.test(byName.get(k)?.type ?? 'char')) ? keys : null
}

/** Generador pseudoaleatorio con semilla (mulberry32): la misma semilla da la misma secuencia. */
export function seededRand(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** CREATE SCHEMA si falta (dbo siempre existe). */
export const ensureSchema = (schema: string) => (schema.toLowerCase() === 'dbo' ? '' : `IF SCHEMA_ID(N'${lit(schema)}') IS NULL EXEC(N'CREATE SCHEMA ${lit(q(schema))}')`)

/** Borra la tabla del destino junto con las claves foráneas de otras tablas que la apuntan. */
export function dropTableSql(m: TableDdl): string {
  const n = lit(fullName(m.schema, m.name))
  return `IF OBJECT_ID(N'${n}', N'U') IS NOT NULL BEGIN
DECLARE @s nvarchar(max) = N'';
SELECT @s += N'ALTER TABLE ' + QUOTENAME(OBJECT_SCHEMA_NAME(parent_object_id)) + N'.' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' FROM sys.foreign_keys WHERE referenced_object_id = OBJECT_ID(N'${n}');
EXEC(@s);
DROP TABLE ${fullName(m.schema, m.name)};
END`
}

export const tableExistsSql = (m: TableDdl) => `SELECT OBJECT_ID(N'${lit(fullName(m.schema, m.name))}', N'U')`

/** Orden para crear módulos: las vistas y funciones suelen ser base de los procedimientos y los triggers van al final (ya con los datos cargados). */
export const orderModules = (mods: Module[]): Module[] => (['view', 'func', 'proc', 'trigger'] as const).flatMap(g => mods.filter(m => m.group === g))

// ---------- enmascarar columnas de texto ----------

const isText = (t: string) => /^(n?(var)?char|n?text)\b/i.test(t)

/** Índices (dentro de `copyCols`) de las columnas de texto cuyo nombre contiene alguno de los términos (separados por comas, sin distinguir mayúsculas). */
export function maskedColumns(m: TableDdl, terms: string): number[] {
  const ts = terms.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  return copyCols(m).flatMap((c, i) => (isText(c.type) && ts.some(t => c.name.toLowerCase().includes(t)) ? [i] : []))
}

/**
 * Enmascarador: cada dígito y cada letra se cambia por otro con una permutación aleatoria de esta corrida (los demás signos se conservan: @, ., -, espacios).
 * El mismo valor da el mismo resultado en todas las tablas, así que los cruces y las columnas únicas siguen funcionando; sin la permutación no se puede deshacer.
 */
export function makeMasker(rand: () => number = Math.random): (v: Value) => Value {
  const perm = (s: string) => { const a = [...s]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
  const D = '0123456789', L = 'abcdefghijklmnopqrstuvwxyz'
  const map = new Map<string, string>()
  perm(D).forEach((c, i) => map.set(D[i], c))
  perm(L).forEach((c, i) => { map.set(L[i], c); map.set(L[i].toUpperCase(), c.toUpperCase()) })
  return v => (typeof v === 'string' ? v.replace(/\p{L}|\d/gu, c => map.get(c) ?? 'x') : v)
}

// ---------- orden de la lista de tablas ----------

export type SortKey = 'name' | 'rows' | 'mb'
/** Copia ordenada por nombre (esquema.tabla, sin distinguir mayúsculas), filas o peso. `dir`: 1 ascendente, -1 descendente; con filas o peso, el empate se resuelve por nombre ascendente. */
export function sortTables<T extends { ddl: { schema: string; name: string }; count: number; mb: number }>(list: T[], key: SortKey, dir: 1 | -1): T[] {
  const name = (r: T) => `${r.ddl.schema}.${r.ddl.name}`.toLowerCase()
  const byName = (a: T, b: T) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0)
  const num = (r: T) => (key === 'rows' ? r.count : r.mb)
  return [...list].sort((a, b) => (key === 'name' ? dir * byName(a, b) : dir * (num(a) - num(b)) || byName(a, b)))
}
