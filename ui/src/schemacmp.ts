// Comparar el esquema de dos bases (de la misma conexión o de distintos servidores): lee tablas, índices, claves foráneas, CHECK, vistas,
// procedimientos, funciones y triggers en pocas consultas, y calcula qué hay que ejecutar en el DESTINO para que quede igual que el ORIGEN.
// Puro y sin DOM: se prueba con Node.
import type { Value } from './api.ts'
import { buildTableDdl } from './ddlmap.ts'
import { alterFromCreate, fullName, scriptCreateTable, scriptDrop, type ColDdl, type FkDdl, type IndexDdl, type TableDdl } from './scriptgen.ts'

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")

export type Group = 'table' | 'view' | 'proc' | 'func' | 'trigger'
export type Change = 'create' | 'alter' | 'drop'
export interface Module { schema: string; name: string; group: Exclude<Group, 'table'>; parent: string | null; definition: string }
export interface Snapshot { tables: Map<string, TableDdl>; modules: Map<string, Module> }
export interface DiffItem {
  id: string
  group: Group
  name: string // esquema.objeto
  change: Change
  /** líneas legibles de lo que cambia (para la lista) */
  detail: string[]
  /** lo que hay que ejecutar en el destino (varias sentencias si hace falta) */
  script: string
  /** texto de cada lado para la vista lado a lado (null = no existe) */
  src: string | null
  dst: string | null
}

const key = (schema: string, name: string) => `${schema}.${name}`.toLowerCase()

/** Cinco result sets: columnas, índices, claves foráneas, CHECK y módulos (vistas, rutinas, triggers) de todas las tablas de la base. */
export function schemaSql(db: string): string {
  const D = q(db)
  const T = `${D}.sys.tables t JOIN ${D}.sys.schemas s ON s.schema_id = t.schema_id`
  return `
SELECT s.name, t.name, c.name, ty.name, c.max_length, c.precision, c.scale, c.is_nullable,
       CAST(ic.seed_value AS varchar(40)), CAST(ic.increment_value AS varchar(40)), cc.definition, dc.name, dc.definition,
       CASE WHEN c.collation_name COLLATE DATABASE_DEFAULT <> d.collation_name COLLATE DATABASE_DEFAULT THEN c.collation_name END
FROM ${T}
JOIN ${D}.sys.columns c ON c.object_id = t.object_id
JOIN ${D}.sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN ${D}.sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
LEFT JOIN ${D}.sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN ${D}.sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
CROSS JOIN (SELECT collation_name FROM sys.databases WHERE name = N'${lit(db)}') d
WHERE t.is_ms_shipped = 0
ORDER BY s.name, t.name, c.column_id;

SELECT s.name, t.name, i.name, i.type, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.filter_definition, c.name, ic.is_descending_key, ic.is_included_column
FROM ${T}
JOIN ${D}.sys.indexes i ON i.object_id = t.object_id
JOIN ${D}.sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN ${D}.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE t.is_ms_shipped = 0 AND i.type IN (1, 2)
ORDER BY s.name, t.name, i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id;

SELECT s.name, t.name, fk.name, rs.name, rt.name, pc.name, rc.name, fk.delete_referential_action, fk.update_referential_action
FROM ${T}
JOIN ${D}.sys.foreign_keys fk ON fk.parent_object_id = t.object_id
JOIN ${D}.sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
JOIN ${D}.sys.tables rt ON rt.object_id = fk.referenced_object_id
JOIN ${D}.sys.schemas rs ON rs.schema_id = rt.schema_id
JOIN ${D}.sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
JOIN ${D}.sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
WHERE t.is_ms_shipped = 0
ORDER BY s.name, t.name, fk.name, fkc.constraint_column_id;

SELECT s.name, t.name, ck.name, ck.definition
FROM ${T}
JOIN ${D}.sys.check_constraints ck ON ck.parent_object_id = t.object_id
WHERE t.is_ms_shipped = 0
ORDER BY s.name, t.name, ck.name;

SELECT s.name, o.name, o.type, p.name, m.definition
FROM ${D}.sys.objects o
JOIN ${D}.sys.schemas s ON s.schema_id = o.schema_id
JOIN ${D}.sys.sql_modules m ON m.object_id = o.object_id
LEFT JOIN ${D}.sys.objects p ON p.object_id = o.parent_object_id AND o.type = 'TR'
WHERE o.type IN ('V', 'P', 'FN', 'IF', 'TF', 'TR') AND o.is_ms_shipped = 0 AND m.definition IS NOT NULL
ORDER BY s.name, o.name;`
}

type Rows = { rows: Value[][] }

const groupRows = (rs: Rows | undefined) => {
  const m = new Map<string, { schema: string; name: string; rows: Value[][] }>()
  for (const r of rs?.rows ?? []) {
    const k = key(String(r[0]), String(r[1]))
    if (!m.has(k)) m.set(k, { schema: String(r[0]), name: String(r[1]), rows: [] })
    m.get(k)!.rows.push(r.slice(2))
  }
  return m
}

export function buildSnapshot(db: string, [cols, idx, fks, checks, mods]: Rows[]): Snapshot {
  const ci = groupRows(idx), cf = groupRows(fks), cc = groupRows(checks)
  const tables = new Map<string, TableDdl>()
  for (const [k, t] of groupRows(cols)) {
    tables.set(k, buildTableDdl(t.schema, t.name, db, [{ rows: t.rows }, ci.get(k) ?? { rows: [] }, cf.get(k) ?? { rows: [] }, cc.get(k) ?? { rows: [] }]))
  }
  const kinds: Record<string, Module['group']> = { V: 'view', P: 'proc', FN: 'func', IF: 'func', TF: 'func', TR: 'trigger' }
  const modules = new Map<string, Module>()
  for (const r of mods?.rows ?? []) {
    const group = kinds[String(r[2]).trim()]
    if (!group) continue
    modules.set(`${group}:${key(String(r[0]), String(r[1]))}`, { schema: String(r[0]), name: String(r[1]), group, parent: r[3] === null ? null : String(r[3]), definition: String(r[4]) })
  }
  return { tables, modules }
}

// ---------- comparar ----------

/** Texto de una definición sin diferencias que no importan: saltos de línea, espacios al final y líneas vacías al principio y al final. */
export const normalize = (def: string) => def.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim()

const byName = <T extends { name: string }>(list: T[]) => new Map(list.map(x => [x.name.toLowerCase(), x]))
// SQL Server le pone nombre propio a lo que se crea sin nombre (PK__t1__3213E83F…): en otra base sale distinto aunque sea lo mismo, así que
// esas restricciones se emparejan por su definición y no por el nombre. La llave primaria es una sola por tabla: se empareja siempre entre sí.
const autoName = (n: string) => /^(PK|UQ|FK|CK|DF)__.*[0-9A-Fa-f]{6,}$/.test(n)
const matchBy = <T extends { name: string }>(list: T[], sig: (x: T) => string, special?: (x: T) => string | null) =>
  new Map(list.map(x => [special?.(x) ?? (autoName(x.name) ? `sig:${sig(x)}` : `n:${x.name.toLowerCase()}`), x]))
const keysText = (i: IndexDdl) => i.keys.map(k => `${k.name}${k.desc ? ' DESC' : ''}`).join(', ')
const indexSig = (i: IndexDdl) => [i.clustered, i.unique, i.primaryKey, i.uniqueConstraint, keysText(i).toLowerCase(), i.included.join(',').toLowerCase(), (i.filter ?? '').toLowerCase()].join('|')
const fkSig = (f: FkDdl) => [f.refSchema, f.refTable, f.cols.join(','), f.refCols.join(','), f.onDelete, f.onUpdate].join('|').toLowerCase()
const colSig = (c: ColDdl) => [c.type, c.nullable, c.collation ?? '', c.computed ?? ''].join('|').toLowerCase()

const colDef = (c: ColDdl) => {
  if (c.computed) return `${q(c.name)} AS ${c.computed}`
  return `${q(c.name)} ${c.type}${c.collation ? ` COLLATE ${c.collation}` : ''}${c.identity ? ` IDENTITY(${c.identity.seed}, ${c.identity.increment})` : ''} ${c.nullable ? 'NULL' : 'NOT NULL'}`
}
const keyList = (i: IndexDdl) => i.keys.map(k => `${q(k.name)} ${k.desc ? 'DESC' : 'ASC'}`).join(', ')
const createIndex = (tbl: string, i: IndexDdl) =>
  i.primaryKey || i.uniqueConstraint
    ? `ALTER TABLE ${tbl} ADD CONSTRAINT ${q(i.name)} ${i.primaryKey ? 'PRIMARY KEY' : 'UNIQUE'} ${i.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} (${keyList(i)});`
    : `CREATE ${i.unique ? 'UNIQUE ' : ''}${i.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} INDEX ${q(i.name)} ON ${tbl} (${keyList(i)})${i.included.length ? ` INCLUDE (${i.included.map(q).join(', ')})` : ''}${i.filter ? ` WHERE ${i.filter}` : ''};`
const dropIndex = (tbl: string, i: IndexDdl) => (i.primaryKey || i.uniqueConstraint ? `ALTER TABLE ${tbl} DROP CONSTRAINT ${q(i.name)};` : `DROP INDEX ${q(i.name)} ON ${tbl};`)
const addFk = (tbl: string, f: FkDdl) => `ALTER TABLE ${tbl} ADD CONSTRAINT ${q(f.name)} FOREIGN KEY (${f.cols.map(q).join(', ')}) REFERENCES ${fullName(f.refSchema, f.refTable)} (${f.refCols.map(q).join(', ')})${f.onDelete}${f.onUpdate};`

/** ALTER TABLE que deja `dst` como `src`, con el detalle legible. null si son iguales. */
export function diffTable(src: TableDdl, dst: TableDdl): { detail: string[]; script: string } | null {
  const tbl = fullName(dst.schema, dst.name)
  const detail: string[] = []
  const dropFk: string[] = [], dropIx: string[] = [], dropCol: string[] = [], cols: string[] = [], addIx: string[] = [], addFkS: string[] = [], checks: string[] = []

  // columnas
  const dc = byName(dst.columns), sc = byName(src.columns)
  for (const c of src.columns) {
    const d = dc.get(c.name.toLowerCase())
    if (!d) {
      detail.push(`+ columna ${c.name} ${c.computed ? 'AS ' + c.computed : c.type}${c.nullable ? '' : ' NOT NULL'}`)
      cols.push(`ALTER TABLE ${tbl} ADD ${colDef(c)};`)
      if (!c.nullable && !c.defaultDef && !c.computed && !c.identity) cols.push(`-- OJO: ${c.name} es NOT NULL y no tiene valor por defecto: fallará si la tabla destino tiene filas.`)
      if (c.defaultDef) cols.push(`ALTER TABLE ${tbl} ADD CONSTRAINT ${q(c.defaultName ?? `DF_${dst.name}_${c.name}`)} DEFAULT ${c.defaultDef} FOR ${q(c.name)};`)
      continue
    }
    if (colSig(c) !== colSig(d)) {
      detail.push(`~ columna ${c.name}: ${d.computed ? 'AS ' + d.computed : d.type}${d.nullable ? '' : ' NOT NULL'} → ${c.computed ? 'AS ' + c.computed : c.type}${c.nullable ? '' : ' NOT NULL'}`)
      if (c.computed || d.computed) {
        if (d.defaultName) cols.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(d.defaultName)};`)
        dropCol.push(`ALTER TABLE ${tbl} DROP COLUMN ${q(d.name)};`)
        cols.push(`ALTER TABLE ${tbl} ADD ${colDef(c)};`)
      } else {
        cols.push(`ALTER TABLE ${tbl} ALTER COLUMN ${q(c.name)} ${c.type}${c.collation ? ` COLLATE ${c.collation}` : ''} ${c.nullable ? 'NULL' : 'NOT NULL'};`)
      }
    }
    if (!c.computed && (c.defaultDef ?? '') !== (d.defaultDef ?? '')) {
      detail.push(`~ valor por defecto de ${c.name}: ${d.defaultDef ?? '(ninguno)'} → ${c.defaultDef ?? '(ninguno)'}`)
      if (d.defaultName) cols.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(d.defaultName)};`)
      if (c.defaultDef) cols.push(`ALTER TABLE ${tbl} ADD CONSTRAINT ${q(c.defaultName ?? `DF_${dst.name}_${c.name}`)} DEFAULT ${c.defaultDef} FOR ${q(c.name)};`)
    }
    if (!!c.identity !== !!d.identity) {
      detail.push(`! IDENTITY de ${c.name} difiere (no se puede cambiar con ALTER: hay que recrear la tabla)`)
      cols.push(`-- OJO: ${c.name} ${c.identity ? 'es IDENTITY en el origen' : 'no es IDENTITY en el origen'}; SQL Server no permite cambiarlo con ALTER COLUMN.`)
    }
  }
  for (const d of dst.columns) {
    if (sc.has(d.name.toLowerCase())) continue
    detail.push(`- columna ${d.name} ${d.type}`)
    if (d.defaultName) dropCol.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(d.defaultName)};`)
    dropCol.push(`ALTER TABLE ${tbl} DROP COLUMN ${q(d.name)};`)
  }

  // índices y restricciones únicas / llave primaria
  const pkOnly = (i: IndexDdl) => (i.primaryKey ? 'pk' : null)
  const keyOfIx = (i: IndexDdl) => pkOnly(i) ?? (autoName(i.name) ? `sig:${indexSig(i)}` : `n:${i.name.toLowerCase()}`)
  const di = matchBy(dst.indexes, indexSig, pkOnly), si = matchBy(src.indexes, indexSig, pkOnly)
  for (const i of src.indexes) {
    const d = di.get(keyOfIx(i))
    if (!d) { detail.push(`+ ${i.primaryKey ? 'llave primaria' : i.uniqueConstraint ? 'restricción única' : 'índice'} ${i.name} (${keysText(i)})`); addIx.push(createIndex(tbl, i)) }
    else if (indexSig(i) !== indexSig(d)) {
      detail.push(`~ ${i.primaryKey ? 'llave primaria' : 'índice'} ${i.name}: (${keysText(d)}) → (${keysText(i)})`)
      dropIx.push(dropIndex(tbl, d)); addIx.push(createIndex(tbl, i))
    }
  }
  for (const d of dst.indexes) if (!si.has(keyOfIx(d))) { detail.push(`- ${d.primaryKey ? 'llave primaria' : d.uniqueConstraint ? 'restricción única' : 'índice'} ${d.name}`); dropIx.push(dropIndex(tbl, d)) }

  // claves foráneas
  const keyOfFk = (f: FkDdl) => (autoName(f.name) ? `sig:${fkSig(f)}` : `n:${f.name.toLowerCase()}`)
  const df = matchBy(dst.fks, fkSig), sf = matchBy(src.fks, fkSig)
  for (const f of src.fks) {
    const d = df.get(keyOfFk(f))
    if (!d) { detail.push(`+ clave foránea ${f.name} → ${f.refSchema}.${f.refTable}`); addFkS.push(addFk(tbl, f)) }
    else if (fkSig(f) !== fkSig(d)) { detail.push(`~ clave foránea ${f.name}`); dropFk.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(d.name)};`); addFkS.push(addFk(tbl, f)) }
  }
  for (const d of dst.fks) if (!sf.has(keyOfFk(d))) { detail.push(`- clave foránea ${d.name}`); dropFk.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(d.name)};`) }

  // CHECK
  const ckSig = (c: { definition: string }) => c.definition.replace(/\s+/g, '')
  const keyOfCk = (c: { name: string; definition: string }) => (autoName(c.name) ? `sig:${ckSig(c)}` : `n:${c.name.toLowerCase()}`)
  const dk = matchBy(dst.checks, ckSig), sk = matchBy(src.checks, ckSig)
  for (const c of src.checks) {
    const d = dk.get(keyOfCk(c))
    if (!d) { detail.push(`+ CHECK ${c.name}`); checks.push(`ALTER TABLE ${tbl} ADD CONSTRAINT ${q(c.name)} CHECK ${c.definition};`) }
    else if (d.definition.replace(/\s+/g, '') !== c.definition.replace(/\s+/g, '')) {
      detail.push(`~ CHECK ${c.name}`)
      checks.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(c.name)};`, `ALTER TABLE ${tbl} ADD CONSTRAINT ${q(c.name)} CHECK ${c.definition};`)
    }
  }
  for (const d of dst.checks) if (!sk.has(keyOfCk(d))) { detail.push(`- CHECK ${d.name}`); checks.push(`ALTER TABLE ${tbl} DROP CONSTRAINT ${q(d.name)};`) }

  if (!detail.length) return null
  // orden seguro: primero lo que estorba (FK, índices, columnas sobrantes), luego columnas nuevas o cambiadas y por último lo que depende de ellas
  return { detail, script: [...dropFk, ...dropIx, ...dropCol, ...cols, ...addIx, ...addFkS, ...checks].join('\n') }
}

const GROUP_ORDER: Record<Group, number> = { table: 0, view: 1, func: 2, proc: 3, trigger: 4 }
const KIND_DROP: Record<Exclude<Group, 'table' | 'trigger'>, 'view' | 'proc' | 'func'> = { view: 'view', proc: 'proc', func: 'func' }

/** Diferencias para dejar el destino igual que el origen, en el orden en que conviene ejecutarlas (crear y modificar primero, eliminar al final). */
export function diffSchemas(src: Snapshot, dst: Snapshot): DiffItem[] {
  const creates: DiffItem[] = [], drops: DiffItem[] = []
  const name = (schema: string, n: string) => `${schema}.${n}`

  for (const [k, t] of src.tables) {
    const d = dst.tables.get(k)
    if (!d) {
      const sql = scriptCreateTable(t)
      creates.push({ id: `table:${k}:create`, group: 'table', name: name(t.schema, t.name), change: 'create', detail: [`tabla nueva con ${t.columns.length} columnas`], script: sql, src: sql, dst: null })
      continue
    }
    const df = diffTable(t, d)
    if (df) creates.push({ id: `table:${k}:alter`, group: 'table', name: name(t.schema, t.name), change: 'alter', detail: df.detail, script: df.script, src: scriptCreateTable(t), dst: scriptCreateTable(d) })
  }
  for (const [k, d] of dst.tables) {
    if (src.tables.has(k)) continue
    drops.push({ id: `table:${k}:drop`, group: 'table', name: name(d.schema, d.name), change: 'drop', detail: ['la tabla no existe en el origen'], script: scriptDrop('table', d.schema, d.name), src: null, dst: scriptCreateTable(d) })
  }

  for (const [k, m] of src.modules) {
    const d = dst.modules.get(k)
    if (!d) {
      creates.push({ id: `${k}:create`, group: m.group, name: name(m.schema, m.name), change: 'create', detail: [`${m.group === 'view' ? 'vista' : m.group === 'proc' ? 'procedimiento' : m.group === 'func' ? 'función' : 'trigger'} nuevo`], script: m.definition, src: m.definition, dst: null })
    } else if (normalize(m.definition) !== normalize(d.definition)) {
      creates.push({ id: `${k}:alter`, group: m.group, name: name(m.schema, m.name), change: 'alter', detail: ['la definición es distinta'], script: alterFromCreate(m.definition), src: m.definition, dst: d.definition })
    }
  }
  for (const [k, d] of dst.modules) {
    if (src.modules.has(k)) continue
    const script = d.group === 'trigger' ? `DROP TRIGGER ${fullName(d.schema, d.name)};` : scriptDrop(KIND_DROP[d.group], d.schema, d.name)
    drops.push({ id: `${k}:drop`, group: d.group, name: name(d.schema, d.name), change: 'drop', detail: ['no existe en el origen'], script, src: null, dst: d.definition })
  }

  const by = (a: DiffItem, b: DiffItem) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || a.name.localeCompare(b.name)
  // los DROP en orden inverso: primero lo que depende de otros (triggers, procedimientos…), al final las tablas
  return [...creates.sort(by), ...drops.sort((a, b) => by(b, a))]
}
