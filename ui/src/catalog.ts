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

async function load(db: string, profile?: string): Promise<Catalog> {
  const tab = profile ? `${TAB}::${profile}` : TAB
  const [t] = await execute(tab, tablesSql(db), undefined, undefined, profile)
  const [r] = await execute(tab, routinesSql(db), undefined, undefined, profile)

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
  if (db) cache.delete(keyOf(db, profile))
  else cache.clear()
}
