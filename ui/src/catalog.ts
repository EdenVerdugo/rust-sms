// Catálogo por base de datos para el autocompletado: tablas/vistas con columnas y rutinas con parámetros,
// leído de sys.* y cacheado 3 minutos (como SchemaCatalogCache de OrbitariumSQL).
import { execute, type Value } from './api'
import type { Catalog, Col, Param, Routine, Table } from './sql/intellisense.ts'

const TTL = 3 * 60_000
const FAIL_TTL = 10_000 // una base inaccesible no se reintenta en cada tecla ni en cada hover
const TAB = '_catalog' // conexión propia: no compite con el explorador ni con las pestañas (una por servidor)

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const yes = (v: Value) => v === true || v === 1 || v === '1'

// "varchar(50)", "nvarchar(max)", "decimal(10,2)"
const typeSql = (ty: string, x: string) => `${ty}.name + CASE
  WHEN ${ty}.name IN ('varchar','char','varbinary','binary') THEN '(' + CASE WHEN ${x}.max_length = -1 THEN 'max' ELSE CAST(${x}.max_length AS varchar(10)) END + ')'
  WHEN ${ty}.name IN ('nvarchar','nchar') THEN '(' + CASE WHEN ${x}.max_length = -1 THEN 'max' ELSE CAST(${x}.max_length / 2 AS varchar(10)) END + ')'
  WHEN ${ty}.name IN ('decimal','numeric') THEN '(' + CAST(${x}.precision AS varchar(10)) + ',' + CAST(${x}.scale AS varchar(10)) + ')'
  ELSE '' END`

const tablesSql = (db: string) => `
SELECT s.name, o.name, o.type, c.name, ${typeSql('ty', 'c')}, c.is_nullable, CASE WHEN pk.column_id IS NULL THEN 0 ELSE 1 END, c.is_identity, c.is_computed
FROM ${q(db)}.sys.objects o
JOIN ${q(db)}.sys.schemas s ON s.schema_id = o.schema_id
JOIN ${q(db)}.sys.columns c ON c.object_id = o.object_id
JOIN ${q(db)}.sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN (
  SELECT ic.object_id, ic.column_id FROM ${q(db)}.sys.indexes i
  JOIN ${q(db)}.sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
  WHERE i.is_primary_key = 1
) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id
WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
ORDER BY s.name, o.name, c.column_id`

const routinesSql = (db: string) => `
SELECT s.name, o.name, o.type, ISNULL(p.name, ''), ISNULL(${typeSql('ty', 'p')}, ''), ISNULL(p.is_output, 0)
FROM ${q(db)}.sys.objects o
JOIN ${q(db)}.sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN ${q(db)}.sys.parameters p ON p.object_id = o.object_id AND p.parameter_id > 0
LEFT JOIN ${q(db)}.sys.types ty ON ty.user_type_id = p.user_type_id
WHERE o.type IN ('P', 'FN', 'IF', 'TF') AND o.is_ms_shipped = 0
ORDER BY s.name, o.name, p.parameter_id`

const synonymsSql = (db: string) => `
SELECT s.name, sn.name, sn.base_object_name FROM ${q(db)}.sys.synonyms sn JOIN ${q(db)}.sys.schemas s ON s.schema_id = sn.schema_id`

/** «[base].[esquema].[objeto]» → partes sin corchetes (los nombres pueden llevar puntos dentro de corchetes). */
export const nameParts = (n: string) => [...n.matchAll(/\[((?:[^\]]|\]\])+)\]|([^.[\]]+)/g)].map(m => (m[1] ?? m[2]).replace(/\]\]/g, ']'))

/** Sinónimos como tablas con las columnas del objeto al que apuntan (en esta base u otra del servidor). Si no se pueden resolver, quedan sin columnas. */
async function synonymTables(db: string, profile: string | undefined, own: Table[], rows: Value[][]): Promise<Table[]> {
  const out: Table[] = []
  for (const [schema, name, base] of rows) {
    const parts = nameParts(String(base))
    let cols: Col[] = []
    try {
      if (parts.length === 3 || parts.length === 2) { // 4 partes = servidor vinculado: no se lee
        const [tdb, ts, to] = parts.length === 3 ? parts : [db, ...parts]
        const src = tdb.toLowerCase() === db.toLowerCase() ? own : (await plain(tdb, profile)).tables
        cols = src.find(t => t.name.toLowerCase() === to.toLowerCase() && t.schema.toLowerCase() === ts.toLowerCase())?.cols ?? []
      }
    } catch { /* base inaccesible */ }
    out.push({ schema: String(schema), name: String(name), kind: 'Table', cols, synonym: parts.join('.') })
  }
  return out
}

// catálogo de otra base solo para resolver sinónimos: sin sus propios sinónimos (evita ciclos A → B → A que se esperarían entre sí)
const plainCache = new Map<string, { at: number; p: Promise<Catalog> }>()
function plain(db: string, profile?: string) {
  const key = keyOf(db, profile), hit = plainCache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.p
  const p = load(db, profile, false)
  plainCache.set(key, { at: Date.now(), p })
  p.catch(() => plainCache.delete(key))
  return p
}

async function load(db: string, profile?: string, withSynonyms = true): Promise<Catalog> {
  const tab = profile ? `${TAB}::${profile}` : TAB
  const [t] = await execute(tab, tablesSql(db), undefined, undefined, profile)
  const [r] = await execute(tab, routinesSql(db), undefined, undefined, profile)
  const [sy] = !withSynonyms ? [undefined] : await execute(tab, synonymsSql(db), undefined, undefined, profile).catch(() => [undefined]) // sin permiso sobre sys.synonyms: sin sinónimos

  const tables: Table[] = []
  let cur: Table | undefined
  for (const [schema, name, type, cn, ct, nullable, pk, ident, comp] of t?.rows ?? []) {
    if (!cur || cur.schema !== schema || cur.name !== name) {
      cur = { schema: String(schema), name: String(name), kind: String(type).trim() === 'V' ? 'View' : 'Table', cols: [] }
      tables.push(cur)
    }
    const col: Col = { name: String(cn), type: String(ct), nullable: yes(nullable), pk: yes(pk), identity: yes(ident), computed: yes(comp) }
    cur.cols.push(col)
  }

  const routines: Routine[] = []
  let rc: Routine | undefined
  for (const [schema, name, type, pn, pt, out] of r?.rows ?? []) {
    if (!rc || rc.schema !== schema || rc.name !== name) {
      rc = { schema: String(schema), name: String(name), kind: String(type).trim() === 'P' ? 'Procedure' : 'Function', params: [] }
      routines.push(rc)
    }
    if (pn) {
      const p: Param = { name: String(pn), type: String(pt), out: yes(out) }
      rc.params.push(p)
    }
  }
  tables.push(...(await synonymTables(db, profile, tables, sy?.rows ?? [])))
  return { tables, routines, databases: [] } // las bases las pone quien llama (ya las tiene el explorador)
}

const cache = new Map<string, { at: number; p: Promise<Catalog>; failed?: boolean }>()

const keyOf = (db: string, profile?: string) => `${profile ?? ''}|${db.toLowerCase()}`

/** `profile`: servidor guardado en el que leer (sin él, la conexión activa). */
export function getCatalog(db: string, profile?: string): Promise<Catalog> {
  const key = keyOf(db, profile)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < (hit.failed ? FAIL_TTL : TTL)) return hit.p
  const entry: { at: number; p: Promise<Catalog>; failed?: boolean } = { at: Date.now(), p: load(db, profile) }
  entry.p.catch(() => { entry.failed = true })
  cache.set(key, entry)
  return entry.p
}

/** Fuerza la relectura (tras DDL o al refrescar el explorador). Sin argumento: todas las bases. */
export function invalidate(db?: string, profile?: string) {
  if (db) { cache.delete(keyOf(db, profile)); plainCache.delete(keyOf(db, profile)) }
  else { cache.clear(); plainCache.clear() }
}
