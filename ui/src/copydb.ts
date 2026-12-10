// Copiar una base a otra conexión (típico: producción → desarrollo) leyendo por una y escribiendo por la otra, sin acceso al disco de ningún servidor.
// Este módulo arma el T-SQL; puro y sin DOM: se prueba con Node. La orquestación (conexiones, progreso, errores) está en CopyDb.vue.
import type { Value } from './api.ts'
import { literal } from './gridedit.ts'
import type { Module } from './schemacmp.ts'
import { fullName, type ColDdl, type TableDdl } from './scriptgen.ts'

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")

export const PAGE = 2000 // filas por lectura paginada
export const INSERT_ROWS = 500 // filas por INSERT (el máximo de VALUES es 1000)
const MAX_CHARS = 1_000_000 // tamaño de un INSERT: con blobs grandes se parte antes
export const LOB_PAGE = 100 // filas por página si la tabla tiene columnas grandes (imágenes, texto largo, xml)
export const BATCH_CHARS = 2_000_000 // al leer en streaming: se escribe al juntar ~esto, aunque falten filas para una página

/** Columnas que se copian: no las calculadas ni rowversion (el servidor las genera). */
export const copyCols = (m: TableDdl): ColDdl[] => m.columns.filter(c => !c.computed && !/^(timestamp|rowversion)$/i.test(c.type))

const isLob = (t: string) => /\(max\)|^(image|text|ntext|xml)$/i.test(t)
/** Filas por página: pocas si hay columnas grandes, para no traer cientos de MB de una vez. */
export const pageSize = (m: TableDdl) => (copyCols(m).some(c => isLob(c.type)) ? LOB_PAGE : PAGE)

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
export function pageSql(m: TableDdl, keys: string[] | null, last: { values: Value[]; types: string[] } | null, top?: number): string {
  const cols = copyCols(m).map(c => q(c.name)).join(', ')
  const from = `FROM ${fullName(m.schema, m.name)}`
  const t = top ? `TOP (${top}) ` : ''
  if (!keys) return `SELECT ${t}${cols} ${from}`
  // comparación lexicográfica de la llave compuesta: (a > x) OR (a = x AND b > y) …
  const eq = (i: number) => `${q(keys[i])} = ${literal(last!.values[i], last!.types[i])}`
  const where = last ? ' WHERE ' + keys.map((k, i) => '(' + [...keys.slice(0, i).map((_, j) => eq(j)), `${q(k)} > ${literal(last.values[i], last.types[i])}`].join(' AND ') + ')').join(' OR ') : ''
  return `SELECT ${t}${cols} ${from}${where} ORDER BY ${keys.map(q).join(', ')}`
}

/** INSERT de las filas leídas (columnas en el orden de `copyCols`), partidos por cantidad y tamaño. Con IDENTITY se inserta el valor original. */
export function insertSql(m: TableDdl, rows: Value[][], types: string[]): string[] {
  const cols = copyCols(m)
  const tbl = fullName(m.schema, m.name)
  const head = `INSERT INTO ${tbl} (${cols.map(c => q(c.name)).join(', ')}) VALUES\n`
  const identity = cols.some(c => c.identity)
  const out: string[] = []
  let cur: string[] = [], size = 0
  const flush = () => {
    if (!cur.length) return
    const ins = head + cur.join(',\n') + ';'
    // IDENTITY_INSERT es de la sesión: si el INSERT falla debe quedar en OFF o la tabla siguiente se rechaza
    out.push(identity ? `BEGIN TRY\nSET IDENTITY_INSERT ${tbl} ON;\n${ins}\nSET IDENTITY_INSERT ${tbl} OFF;\nEND TRY\nBEGIN CATCH\nDECLARE @e nvarchar(2048) = ERROR_MESSAGE();\nSET IDENTITY_INSERT ${tbl} OFF;\nRAISERROR(N'%s', 16, 1, @e);\nEND CATCH` : ins)
    cur = []; size = 0
  }
  for (const r of rows) {
    const v = '(' + r.map((x, i) => literal(x, types[i])).join(', ') + ')'
    if (cur.length >= INSERT_ROWS || (cur.length && size + v.length > MAX_CHARS)) flush()
    cur.push(v); size += v.length
  }
  flush()
  return out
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
