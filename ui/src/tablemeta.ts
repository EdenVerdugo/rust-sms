// Metadatos de una tabla para optimizar y entender el modelo: índices (llaves, incluidas, filtro, uso), claves foráneas (las que salen y las que llegan),
// restricciones CHECK y DEFAULT, triggers y filas estimadas. Lo usa la herramienta describir_objeto del asistente. Puro y sin DOM: se prueba con Node.
//
// Dos lotes: el estructural (sys.indexes, sys.foreign_keys… lo puede leer cualquiera que vea la tabla) y el de estadísticas (DMV: filas y uso de índices),
// que puede fallar por permisos (VIEW DATABASE STATE / VIEW SERVER STATE) y entonces solo se omite.

type Cell = string | number | boolean | null
type Sets = ({ rows: Cell[][] } | undefined)[]

export interface IndexMeta { name: string; type: string; unique: boolean; pk: boolean; uq: boolean; disabled: boolean; filter: string; keys: string; include: string; usage?: { seeks: number; scans: number; lookups: number; updates: number } }
export interface FkMeta { name: string; refTable: string; cols: string; refCols: string; onDelete: string; onUpdate: string; disabled: boolean; untrusted: boolean }
export interface InRef { name: string; table: string; cols: string; refCols: string }
export interface TableMeta {
  rows?: number
  indexes: IndexMeta[]
  fks: FkMeta[]
  referencedBy: InRef[]
  checks: { name: string; def: string }[]
  defaults: { name: string; col: string; def: string }[]
  triggers: { name: string; disabled: boolean; insteadOf: boolean }[]
}

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")
const yes = (v: Cell) => v === true || v === 1 || v === '1' || v === 'true'
const s = (v: Cell) => (v === null || v === undefined ? '' : String(v))
const n = (v: Cell) => Number(v) || 0

export function tableMetaSql(db: string, schema: string, name: string): string {
  const d = q(db)
  const id = `OBJECT_ID(N'${lit(`${q(db)}.${q(schema)}.${q(name)}`)}')`
  const idxCols = (included: number) => `ISNULL(STUFF((SELECT N', ' + c.name + CASE WHEN ic.is_descending_key = 1 AND ic.is_included_column = 0 THEN N' DESC' ELSE N'' END
    FROM ${d}.sys.index_columns ic JOIN ${d}.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = ${included} ${included ? '' : 'AND ic.key_ordinal > 0'}
    ORDER BY ${included ? 'c.column_id' : 'ic.key_ordinal'} FOR XML PATH(N'')), 1, 2, N''), N'')`
  const fkCols = (side: 'parent' | 'referenced') => `ISNULL(STUFF((SELECT N', ' + c.name FROM ${d}.sys.foreign_key_columns fc
    JOIN ${d}.sys.columns c ON c.object_id = fc.${side}_object_id AND c.column_id = fc.${side}_column_id
    WHERE fc.constraint_object_id = fk.object_id ORDER BY fc.constraint_column_id FOR XML PATH(N'')), 1, 2, N''), N'')`
  return `DECLARE @id int = ${id};
SELECT i.name, i.type_desc, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.is_disabled, ISNULL(i.filter_definition, N''), ${idxCols(0)}, ${idxCols(1)}
FROM ${d}.sys.indexes i WHERE i.object_id = @id AND i.type > 0 ORDER BY i.index_id;
SELECT fk.name, rs.name + N'.' + ro.name, ${fkCols('parent')}, ${fkCols('referenced')}, fk.delete_referential_action_desc, fk.update_referential_action_desc, fk.is_disabled, fk.is_not_trusted
FROM ${d}.sys.foreign_keys fk JOIN ${d}.sys.objects ro ON ro.object_id = fk.referenced_object_id JOIN ${d}.sys.schemas rs ON rs.schema_id = ro.schema_id
WHERE fk.parent_object_id = @id ORDER BY fk.name;
SELECT fk.name, ps.name + N'.' + po.name, ${fkCols('parent')}, ${fkCols('referenced')}
FROM ${d}.sys.foreign_keys fk JOIN ${d}.sys.objects po ON po.object_id = fk.parent_object_id JOIN ${d}.sys.schemas ps ON ps.schema_id = po.schema_id
WHERE fk.referenced_object_id = @id ORDER BY ps.name, po.name, fk.name;
SELECT N'CHECK', name, definition, N'' FROM ${d}.sys.check_constraints WHERE parent_object_id = @id
UNION ALL SELECT N'DEFAULT', dc.name, dc.definition, c.name FROM ${d}.sys.default_constraints dc JOIN ${d}.sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = @id
ORDER BY 1, 2;
SELECT t.name, t.is_disabled, t.is_instead_of_trigger FROM ${d}.sys.triggers t WHERE t.parent_id = @id ORDER BY t.name;`
}

/** Filas estimadas y uso de cada índice desde el último reinicio del servidor (DMV: puede no haber permiso). */
export function tableStatsSql(db: string, schema: string, name: string): string {
  const d = q(db)
  return `DECLARE @id int = OBJECT_ID(N'${lit(`${q(db)}.${q(schema)}.${q(name)}`)}');
SELECT ISNULL(SUM(ps.row_count), 0) FROM ${d}.sys.dm_db_partition_stats ps WHERE ps.object_id = @id AND ps.index_id IN (0, 1);
SELECT i.name, ISNULL(us.user_seeks, 0), ISNULL(us.user_scans, 0), ISNULL(us.user_lookups, 0), ISNULL(us.user_updates, 0)
FROM ${d}.sys.indexes i LEFT JOIN sys.dm_db_index_usage_stats us ON us.object_id = i.object_id AND us.index_id = i.index_id AND us.database_id = DB_ID(N'${lit(db)}')
WHERE i.object_id = @id AND i.type > 0;`
}

export function parseTableMeta(sets: Sets): TableMeta {
  const [idx, fks, inc, ck, trg] = sets.map(x => x?.rows ?? [])
  return {
    indexes: (idx ?? []).map(r => ({ name: s(r[0]), type: s(r[1]), unique: yes(r[2]), pk: yes(r[3]), uq: yes(r[4]), disabled: yes(r[5]), filter: s(r[6]), keys: s(r[7]), include: s(r[8]) })),
    fks: (fks ?? []).map(r => ({ name: s(r[0]), refTable: s(r[1]), cols: s(r[2]), refCols: s(r[3]), onDelete: s(r[4]), onUpdate: s(r[5]), disabled: yes(r[6]), untrusted: yes(r[7]) })),
    referencedBy: (inc ?? []).map(r => ({ name: s(r[0]), table: s(r[1]), cols: s(r[2]), refCols: s(r[3]) })),
    checks: (ck ?? []).filter(r => s(r[0]) === 'CHECK').map(r => ({ name: s(r[1]), def: s(r[2]) })),
    defaults: (ck ?? []).filter(r => s(r[0]) === 'DEFAULT').map(r => ({ name: s(r[1]), def: s(r[2]), col: s(r[3]) })),
    triggers: (trg ?? []).map(r => ({ name: s(r[0]), disabled: yes(r[1]), insteadOf: yes(r[2]) })),
  }
}

/** Mezcla en `meta` las filas estimadas y el uso de los índices (resultado de tableStatsSql). */
export function applyStats(meta: TableMeta, sets: Sets): TableMeta {
  const rows = sets[0]?.rows?.[0]?.[0]
  if (rows !== undefined && rows !== null) meta.rows = n(rows)
  for (const r of sets[1]?.rows ?? []) {
    const ix = meta.indexes.find(i => i.name === s(r[0]))
    if (ix) ix.usage = { seeks: n(r[1]), scans: n(r[2]), lookups: n(r[3]), updates: n(r[4]) }
  }
  return meta
}

const fmt = (x: number) => x.toLocaleString('es')

/** Texto para el asistente (y legible para una persona): índices con su uso, claves foráneas en los dos sentidos, restricciones y triggers. */
export function formatTableMeta(m: TableMeta): string {
  const out: string[] = []
  if (m.rows !== undefined) out.push(`Filas (estimadas por el catálogo): ${fmt(m.rows)}`)
  out.push(m.indexes.length
    ? `Índices (${m.indexes.length}):\n${m.indexes.map(i => {
      const kind = [i.type.toLowerCase().replace('_', ' '), i.pk ? 'PK' : i.uq ? 'UQ' : i.unique ? 'único' : '', i.disabled ? 'DESHABILITADO' : ''].filter(Boolean).join(' · ')
      const use = i.usage ? ` · uso desde el último reinicio: ${fmt(i.usage.seeks)} búsquedas, ${fmt(i.usage.scans)} escaneos, ${fmt(i.usage.lookups)} lookups, ${fmt(i.usage.updates)} actualizaciones` : ''
      return `- ${i.name} · ${kind} · (${i.keys || 'sin llaves'})${i.include ? ` INCLUDE (${i.include})` : ''}${i.filter ? ` WHERE ${i.filter}` : ''}${use}`
    }).join('\n')}`
    : 'Índices: ninguno (es un montón, sin índice clustered).')
  if (m.fks.length) out.push(`Claves foráneas que salen de la tabla (${m.fks.length}):\n${m.fks.map(f => `- ${f.name}: (${f.cols}) → ${f.refTable} (${f.refCols})${f.onDelete !== 'NO_ACTION' ? ` · ON DELETE ${f.onDelete.replace('_', ' ')}` : ''}${f.onUpdate !== 'NO_ACTION' ? ` · ON UPDATE ${f.onUpdate.replace('_', ' ')}` : ''}${f.disabled ? ' · DESHABILITADA' : f.untrusted ? ' · sin confiar (no validada)' : ''}`).join('\n')}`)
  if (m.referencedBy.length) out.push(`Claves foráneas que llegan a la tabla (${m.referencedBy.length}):\n${m.referencedBy.map(f => `- ${f.table}.${f.name}: (${f.cols}) → (${f.refCols})`).join('\n')}`)
  if (m.checks.length || m.defaults.length) out.push(`Restricciones:\n${[...m.checks.map(c => `- CHECK ${c.name}: ${c.def}`), ...m.defaults.map(c => `- DEFAULT ${c.col} = ${c.def}`)].join('\n')}`)
  if (m.triggers.length) out.push(`Triggers: ${m.triggers.map(t => `${t.name}${t.insteadOf ? ' (INSTEAD OF)' : ''}${t.disabled ? ' (deshabilitado)' : ''}`).join(', ')}`)
  return out.join('\n')
}
