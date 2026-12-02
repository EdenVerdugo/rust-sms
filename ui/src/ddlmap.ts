// Consulta y mapeo de lo que hace falta para el CREATE TABLE de una tabla (columnas, índices, claves foráneas y CHECK). Puro: se prueba con Node.
import type { Value } from './api'
import { fkAction, formatType, type CheckDdl, type ColDdl, type FkDdl, type IndexDdl, type TableDdl } from './scriptgen.ts'

const q = (n: string) => `[${n.replace(/]/g, ']]')}]`
const lit = (s: string) => s.replace(/'/g, "''")
const yes = (v: Value) => v === true || v === 1 || v === '1'
const str = (v: Value) => (v === null ? null : String(v))
const num = (v: Value) => Number(v ?? 0)

/** SQL de una sola ronda con cuatro result sets: columnas, índices, claves foráneas y CHECK. */
export function ddlSql(db: string, schema: string, name: string): string {
  const D = q(db)
  const oid = `OBJECT_ID(N'${lit(`${D}.${q(schema)}.${q(name)}`)}')`
  return `
SELECT c.name, ty.name, c.max_length, c.precision, c.scale, c.is_nullable,
       CAST(ic.seed_value AS varchar(40)), CAST(ic.increment_value AS varchar(40)), cc.definition, dc.name, dc.definition,
       CASE WHEN c.collation_name COLLATE DATABASE_DEFAULT <> d.collation_name COLLATE DATABASE_DEFAULT THEN c.collation_name END
FROM ${D}.sys.columns c
JOIN ${D}.sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN ${D}.sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
LEFT JOIN ${D}.sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN ${D}.sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
CROSS JOIN (SELECT collation_name FROM sys.databases WHERE name = N'${lit(db)}') d
WHERE c.object_id = ${oid}
ORDER BY c.column_id;

SELECT i.name, i.type, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.filter_definition, c.name, ic.is_descending_key, ic.is_included_column
FROM ${D}.sys.indexes i
JOIN ${D}.sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN ${D}.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE i.object_id = ${oid} AND i.type IN (1, 2)
ORDER BY i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id;

SELECT fk.name, rs.name, rt.name, pc.name, rc.name, fk.delete_referential_action, fk.update_referential_action
FROM ${D}.sys.foreign_keys fk
JOIN ${D}.sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
JOIN ${D}.sys.tables rt ON rt.object_id = fk.referenced_object_id
JOIN ${D}.sys.schemas rs ON rs.schema_id = rt.schema_id
JOIN ${D}.sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
JOIN ${D}.sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
WHERE fk.parent_object_id = ${oid}
ORDER BY fk.name, fkc.constraint_column_id;

SELECT name, definition FROM ${D}.sys.check_constraints WHERE parent_object_id = ${oid} ORDER BY name;`
}

type Rows = { rows: Value[][] }

/** Arma el TableDdl a partir de los cuatro result sets de ddlSql. */
export function buildTableDdl(schema: string, name: string, db: string, [cols = { rows: [] }, idx = { rows: [] }, fks = { rows: [] }, checks = { rows: [] }]: Rows[]): TableDdl {
  if (!cols.rows.length) throw new Error(`No se encontró ${schema}.${name} en ${db}`)

  const columns: ColDdl[] = cols.rows.map(r => ({
    name: String(r[0]),
    type: formatType(String(r[1]), num(r[2]), num(r[3]), num(r[4])),
    nullable: yes(r[5]),
    identity: r[6] !== null ? { seed: String(r[6]), increment: String(r[7]) } : null,
    computed: str(r[8]),
    defaultName: str(r[9]),
    defaultDef: str(r[10]),
    collation: str(r[11]),
  }))

  // una fila por columna de índice: se agrupan por nombre conservando el orden
  const indexes: IndexDdl[] = []
  for (const r of idx.rows) {
    let i = indexes.find(x => x.name === r[0])
    if (!i) {
      i = { name: String(r[0]), clustered: num(r[1]) === 1, unique: yes(r[2]), primaryKey: yes(r[3]), uniqueConstraint: yes(r[4]), filter: str(r[5]), keys: [], included: [] }
      indexes.push(i)
    }
    if (yes(r[8])) i.included.push(String(r[6]))
    else i.keys.push({ name: String(r[6]), desc: yes(r[7]) })
  }

  const fkList: FkDdl[] = []
  for (const r of fks.rows) {
    let f = fkList.find(x => x.name === r[0])
    if (!f) {
      f = { name: String(r[0]), refSchema: String(r[1]), refTable: String(r[2]), cols: [], refCols: [], onDelete: fkAction(num(r[5]), 'DELETE'), onUpdate: fkAction(num(r[6]), 'UPDATE') }
      fkList.push(f)
    }
    f.cols.push(String(r[3]))
    f.refCols.push(String(r[4]))
  }

  const checkList: CheckDdl[] = checks.rows.map(r => ({ name: String(r[0]), definition: String(r[1]) }))
  return { schema, name, columns, indexes, fks: fkList, checks: checkList }
}
