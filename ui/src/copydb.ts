// Copiar una base a otra conexión (típico: producción → desarrollo) leyendo por una y escribiendo por la otra, sin acceso al disco de ningún servidor.
// Este módulo arma el T-SQL; puro y sin DOM: se prueba con Node. La orquestación (conexiones, progreso, errores) está en CopyDb.vue.
import type { Value } from './api.ts'
import { literal } from './gridedit.ts'
import { writeFindings } from './readonly.ts'
import type { Module } from './schemacmp.ts'
import { formatType, fullName, type ColDdl, type TableDdl } from './scriptgen.ts'

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")

export const PAGE = 1000 // lote recomendado: filas por lectura paginada y por INSERT
export const MAX_STMT_ROWS = 1000 // máximo de filas en un INSERT … VALUES
export const INSERT_ROWS = PAGE
export const MIN_BATCH = 10, MAX_BATCH = 20000
const MAX_CHARS = 1_000_000 // tamaño de un INSERT: con blobs grandes se parte antes
export const MAX_QUEUE_CHARS = 100_000_000 // al leer en streaming: tope de caracteres leídos y aún sin escribir (la lectura no se frena; pasado esto se detiene la tabla antes de agotar la memoria)
export const BATCH_CHARS = 2_000_000 // al leer en streaming: se escribe al juntar ~esto, aunque falten filas para una página

/** Columnas que se copian: no las calculadas ni rowversion (el servidor las genera). */
export const copyCols = (m: TableDdl): ColDdl[] => m.columns.filter(c => !c.computed && !/^(timestamp|rowversion)$/i.test(c.type))

const isLob = (t: string) => /\(max\)|^(image|text|ntext|xml)$/i.test(t)
/** Filas por página con el lote elegido: la décima parte si hay columnas grandes, para no traer cientos de MB de una vez. */
export const pageSize = (m: TableDdl, batch = PAGE) => (copyCols(m).some(c => isLob(c.type)) ? Math.max(MIN_BATCH, Math.round(batch / 10)) : batch)

/** Lote válido (entero entre MIN_BATCH y MAX_BATCH) o null. */
export const parseBatch = (s: string) => (/^\d+$/.test(s.trim()) && Number(s) >= MIN_BATCH && Number(s) <= MAX_BATCH ? Number(s) : null)

/** Reloj de tiempo transcurrido: "45 s" pasa a "0:45", y "1:05:09" con horas. */
export const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`
}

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

/** Condición «la llave es mayor que `last`»: comparación lexicográfica de la llave compuesta, (a > x) OR (a = x AND b > y) … */
const afterKey = (keys: string[], last: { values: Value[]; types: string[] }) =>
  keys.map((k, i) => '(' + [...keys.slice(0, i).map((_, j) => `${q(keys[j])} = ${literal(last.values[j], last.types[j])}`), `${q(k)} > ${literal(last.values[i], last.types[i])}`].join(' AND ') + ')').join(' OR ')

/** SELECT de una página. `last` = valores y tipos (categorías) de la llave de la última fila leída; sin él, la primera página. */
export function pageSql(m: TableDdl, keys: string[] | null, last: { values: Value[]; types: string[] } | null, top?: number, filter?: string): string {
  const cols = copyCols(m).map(c => q(c.name)).join(', ')
  const from = `FROM ${fullName(m.schema, m.name)}`
  const t = top ? `TOP (${top}) ` : ''
  const user = filter?.trim() ? `(${filter.trim()})` : '' // el filtro del usuario, ya validado con whereError (paréntesis balanceados: no puede romper el AND de la llave)
  if (!keys) return `SELECT ${t}${cols} ${from}${user ? ` WHERE ${user}` : ''}`
  const after = last ? afterKey(keys, last) : ''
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

// ---------- tipos, secuencias y sinónimos ----------

export interface ExtraObj { kind: 'type' | 'sequence' | 'synonym'; schema: string; name: string; sql: string }
type Rows = { rows: Value[][] }
const yes = (v: Value) => v === true || v === 1 || v === '1'

/** Cuatro result sets: tipos de alias, columnas de tipos de tabla, secuencias y sinónimos (lo que no cubre la comparación de esquemas). */
export function extrasSql(db: string): string {
  const D = q(db)
  return `
SELECT s.name, t.name, bt.name, t.max_length, t.precision, t.scale, t.is_nullable
FROM ${D}.sys.types t JOIN ${D}.sys.schemas s ON s.schema_id = t.schema_id
JOIN ${D}.sys.types bt ON bt.user_type_id = t.system_type_id
WHERE t.is_user_defined = 1 AND t.is_table_type = 0 AND t.is_assembly_type = 0 ORDER BY t.user_type_id;

SELECT s.name, tt.name, c.name, ty.name, c.max_length, c.precision, c.scale, c.is_nullable
FROM ${D}.sys.table_types tt JOIN ${D}.sys.schemas s ON s.schema_id = tt.schema_id
JOIN ${D}.sys.columns c ON c.object_id = tt.type_table_object_id
JOIN ${D}.sys.types ty ON ty.user_type_id = c.user_type_id
WHERE tt.is_user_defined = 1 ORDER BY tt.user_type_id, c.column_id;

SELECT s.name, sq.name, ty.name, sq.precision, sq.scale, CAST(sq.current_value AS varchar(40)), CAST(sq.increment AS varchar(40)),
       CAST(sq.minimum_value AS varchar(40)), CAST(sq.maximum_value AS varchar(40)), sq.is_cycling, sq.is_cached, sq.cache_size
FROM ${D}.sys.sequences sq JOIN ${D}.sys.schemas s ON s.schema_id = sq.schema_id
JOIN ${D}.sys.types ty ON ty.user_type_id = sq.user_type_id ORDER BY sq.object_id;

SELECT s.name, sy.name, sy.base_object_name
FROM ${D}.sys.synonyms sy JOIN ${D}.sys.schemas s ON s.schema_id = sy.schema_id ORDER BY sy.object_id;`
}

/**
 * Sentencias para crear en el destino los tipos (alias primero, luego de tabla), secuencias (continúan desde su valor actual) y sinónimos.
 * Cada una se omite si el objeto ya existe, así que repetirlas al retomar es inocuo. Los tipos de tabla copian solo columnas (sin PK, IDENTITY ni calculadas).
 */
export function buildExtras([alias, ttCols, seqs, syns]: Rows[]): ExtraObj[] {
  const out: ExtraObj[] = []
  const typeSql = (schema: string, name: string, body: string) => `IF TYPE_ID(N'${lit(fullName(schema, name))}') IS NULL CREATE TYPE ${fullName(schema, name)} ${body};`
  for (const r of alias?.rows ?? []) {
    const [s, n] = [String(r[0]), String(r[1])]
    out.push({ kind: 'type', schema: s, name: n, sql: typeSql(s, n, `FROM ${formatType(String(r[2]), Number(r[3]), Number(r[4]), Number(r[5]))} ${yes(r[6]) ? 'NULL' : 'NOT NULL'}`) })
  }
  const tables = new Map<string, { schema: string; name: string; cols: string[] }>()
  for (const r of ttCols?.rows ?? []) {
    const k = `${r[0]}.${r[1]}`
    if (!tables.has(k)) tables.set(k, { schema: String(r[0]), name: String(r[1]), cols: [] })
    tables.get(k)!.cols.push(`${q(String(r[2]))} ${formatType(String(r[3]), Number(r[4]), Number(r[5]), Number(r[6]))} ${yes(r[7]) ? 'NULL' : 'NOT NULL'}`)
  }
  for (const t of tables.values()) out.push({ kind: 'type', schema: t.schema, name: t.name, sql: typeSql(t.schema, t.name, `AS TABLE (${t.cols.join(', ')})`) })
  for (const r of seqs?.rows ?? []) {
    const [s, n] = [String(r[0]), String(r[1])]
    const cache = yes(r[10]) ? (r[11] ? `CACHE ${r[11]}` : 'CACHE') : 'NO CACHE'
    // sigue DESPUÉS del último valor entregado (current_value ya se usó: empezar en él lo duplicaría); si no cabe, se queda en él
    const cur = BigInt(String(r[5])), inc = BigInt(String(r[6])), next = cur + inc
    const start = next > BigInt(String(r[8])) || next < BigInt(String(r[7])) ? cur : next
    out.push({ kind: 'sequence', schema: s, name: n, sql: `IF OBJECT_ID(N'${lit(fullName(s, n))}', N'SO') IS NULL CREATE SEQUENCE ${fullName(s, n)} AS ${formatType(String(r[2]), 0, Number(r[3]), Number(r[4]))} START WITH ${start} INCREMENT BY ${r[6]} MINVALUE ${r[7]} MAXVALUE ${r[8]} ${yes(r[9]) ? 'CYCLE' : 'NO CYCLE'} ${cache};` })
  }
  for (const r of syns?.rows ?? []) {
    const [s, n] = [String(r[0]), String(r[1])]
    out.push({ kind: 'synonym', schema: s, name: n, sql: `IF OBJECT_ID(N'${lit(fullName(s, n))}', N'SN') IS NULL CREATE SYNONYM ${fullName(s, n)} FOR ${r[2]};` })
  }
  return out
}

// ---------- verificación ----------

const NO_SUM = /^(text|ntext|image|xml|sql_variant|geography|geometry|hierarchyid)\b/i
const MAX_SUM_COLS = 100

/** Filas (y, con `withSum`, suma de comprobación CHECKSUM_AGG) de una tabla; las columnas enmascaradas y las que CHECKSUM no admite no entran en la suma. */
export function verifySql(m: TableDdl, filter: string, withSum: boolean, masked: Set<string> = new Set()): string {
  const cols = copyCols(m).filter(c => !NO_SUM.test(c.type) && !masked.has(c.name)).slice(0, MAX_SUM_COLS)
  const sum = withSum && cols.length ? `CHECKSUM_AGG(CHECKSUM(${cols.map(c => q(c.name)).join(', ')}))` : 'NULL'
  return `SELECT COUNT_BIG(*), ${sum} FROM ${fullName(m.schema, m.name)}${filter.trim() ? ` WHERE (${filter.trim()})` : ''}`
}

/** Diferencia entre lo leído del origen y del destino (fila [filas, suma]); `limit` = tope de filas copiadas; `sum` = ¿se compara la suma? null = coincide. */
export function verifyProblem(src: Value[], dst: Value[], limit: number, sum: boolean, atLeast = false): string | null {
  const sn = Number(src[0]), dn = Number(dst[0]), want = Math.min(sn, limit)
  if (atLeast ? dn < want : dn !== want) return `filas: se esperaban ${atLeast ? 'al menos ' : ''}${want.toLocaleString()} y el destino tiene ${dn.toLocaleString()}`
  if (sum && String(src[1]) !== String(dst[1])) return 'mismas filas pero el contenido difiere (suma de comprobación distinta)'
  return null
}

// ---------- sincronizar (solo filas nuevas o cambiadas) ----------

/**
 * Tablas agrupadas por niveles de claves foráneas: cada nivel solo depende de los anteriores, así que se carga un nivel entero (en paralelo) antes del siguiente.
 * Al sincronizar el destino ya tiene sus claves foráneas, y un hijo no puede entrar antes que su padre. Autorreferencias y ciclos no se ordenan: lo que queda va junto.
 */
export function fkLevels<T extends { ddl: TableDdl }>(items: T[]): T[][] {
  const key = (s: string, n: string) => `${s}.${n}`.toLowerCase()
  const by = new Map(items.map(i => [key(i.ddl.schema, i.ddl.name), i]))
  const deps = new Map(items.map(i => [i, i.ddl.fks.map(f => by.get(key(f.refSchema, f.refTable))).filter((p): p is T => !!p && p !== i)]))
  const levels: T[][] = []
  const rest = new Set(items)
  while (rest.size) {
    const ready = [...rest].filter(i => deps.get(i)!.every(p => !rest.has(p)))
    const take = ready.length ? ready : [...rest]
    levels.push(take)
    for (const i of take) rest.delete(i)
  }
  return levels
}

/** Columnas cuyo cambio se detecta: todas menos las llaves, IDENTITY, enmascaradas y los tipos que BINARY_CHECKSUM no admite. */
export const hashCols = (m: TableDdl, keys: string[], masked: Set<string>) =>
  copyCols(m).filter(c => !keys.includes(c.name) && !c.identity && !NO_SUM.test(c.type) && !masked.has(c.name)).slice(0, MAX_SUM_COLS)
const hashExpr = (m: TableDdl, keys: string[], masked: Set<string>) => {
  const cols = hashCols(m, keys, masked)
  return cols.length ? `BINARY_CHECKSUM(${cols.map(c => q(c.name)).join(', ')})` : '0'
}
const keyIn = (keys: string[], rows: Value[][], types: string[]) =>
  keys.length === 1 ? `${q(keys[0])} IN (${rows.map(r => literal(r[0], types[0])).join(', ')})` : rows.map(r => '(' + keys.map((k, i) => `${q(k)} = ${literal(r[i], types[i])}`).join(' AND ') + ')').join(' OR ')

/** Origen: una página de [llave…, hash] ordenada por llave (BINARY_CHECKSUM distingue mayúsculas, al contrario de CHECKSUM). */
export function hashPageSql(m: TableDdl, keys: string[], last: { values: Value[]; types: string[] } | null, top: number, filter: string, masked: Set<string>): string {
  const user = filter.trim() ? `(${filter.trim()})` : ''
  const after = last ? afterKey(keys, last) : ''
  const where = user && after ? ` WHERE ${user} AND (${after})` : user ? ` WHERE ${user}` : after ? ` WHERE ${after}` : ''
  return `SELECT TOP (${top}) ${keys.map(q).join(', ')}, ${hashExpr(m, keys, masked)} FROM ${fullName(m.schema, m.name)}${where} ORDER BY ${keys.map(q).join(', ')}`
}
/** Destino: [llave…, hash] de las filas con esas llaves (se busca por llave y no por rango: el orden del texto depende de la colación de cada servidor). */
export const lookupSql = (m: TableDdl, keys: string[], keyRows: Value[][], types: string[], masked: Set<string>) =>
  `SELECT ${keys.map(q).join(', ')}, ${hashExpr(m, keys, masked)} FROM ${fullName(m.schema, m.name)} WHERE ${keyIn(keys, keyRows, types)}`
/** Origen: las filas completas (columnas de `copyCols`) con esas llaves. */
export const rowsByKeySql = (m: TableDdl, keys: string[], keyRows: Value[][], types: string[]) =>
  `SELECT ${copyCols(m).map(c => q(c.name)).join(', ')} FROM ${fullName(m.schema, m.name)} WHERE ${keyIn(keys, keyRows, types)}`

/** Identidad de una llave para emparejar filas de los dos servidores: texto sin distinguir mayúsculas ni espacios finales (como una colación normal). */
export const tupleKey = (vals: Value[]) => vals.map(v => (typeof v === 'string' ? v.trimEnd().toLowerCase() : String(v))).join('\u0001')

/** Compara [llave…, hash] del origen con los del destino: llaves que faltan allá y llaves cuyo hash cambió. `n` = columnas de la llave. */
export function diffKeys(src: Value[][], dst: Value[][], n: number): { missing: Value[][]; changed: Value[][] } {
  const there = new Map(dst.map(r => [tupleKey(r.slice(0, n)), String(r[n])]))
  const missing: Value[][] = [], changed: Value[][] = []
  for (const r of src) {
    const h = there.get(tupleKey(r.slice(0, n)))
    if (h === undefined) missing.push(r.slice(0, n))
    else if (h !== String(r[n])) changed.push(r.slice(0, n))
  }
  return { missing, changed }
}

/** Separa las filas completas leídas del origen en las que hay que insertar (su llave faltaba) y las que hay que actualizar. */
export function splitRows(full: Value[][], keyIdx: number[], missing: Value[][]): { inserts: Value[][]; updates: Value[][] } {
  const miss = new Set(missing.map(tupleKey))
  const inserts: Value[][] = [], updates: Value[][] = []
  for (const r of full) (miss.has(tupleKey(keyIdx.map(i => r[i]))) ? inserts : updates).push(r)
  return { inserts, updates }
}

/** UPDATE de una fila (columnas de `copyCols`): sin llave ni IDENTITY en el SET. null = no hay nada que actualizar. */
export function updateSql(m: TableDdl, keys: string[], row: Value[], types: string[]): string | null {
  const cols = copyCols(m)
  const set = cols.flatMap((c, i) => (keys.includes(c.name) || c.identity ? [] : [`${q(c.name)} = ${literal(row[i], types[i])}`]))
  if (!set.length) return null
  const where = keys.map(k => { const i = cols.findIndex(c => c.name === k); return `${q(k)} = ${literal(row[i], types[i])}` }).join(' AND ')
  return `UPDATE ${fullName(m.schema, m.name)} SET ${set.join(', ')} WHERE ${where};`
}

/** Los UPDATE de varias filas agrupados en transacciones (de a lo sumo `maxStmts` sentencias y `maxChars` caracteres). */
export function updateBatches(m: TableDdl, keys: string[], rows: Value[][], types: string[], maxStmts = 200, maxChars = BATCH_TX_CHARS): string[] {
  const out: string[] = []
  let cur: string[] = [], size = 0
  for (const r of rows) {
    const st = updateSql(m, keys, r, types)
    if (!st) continue
    if (cur.length && (cur.length >= maxStmts || size + st.length > maxChars)) { out.push(wrapPage(m, cur)); cur = []; size = 0 }
    cur.push(st); size += st.length
  }
  if (cur.length) out.push(wrapPage(m, cur))
  return out
}

// ---------- carga masiva ----------

// tipos que sabe escribir crates/core/src/bulk.rs; con otros (money, xml, text/image, tipos de usuario…) la tabla usa INSERT. Si aun así algo no se puede convertir, el backend avisa y se cae a INSERT.
const BULK_TYPE = /^(bit|tinyint|smallint|int|bigint|real|float|decimal|numeric|n?(var)?char|(var)?binary|uniqueidentifier|date|time|datetime|datetime2|smalldatetime|datetimeoffset)(\(|$)/i
export const bulkEligible = (m: TableDdl) => copyCols(m).every(c => BULK_TYPE.test(c.type))
