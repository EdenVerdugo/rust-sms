// Dependencias de un objeto («Dónde se usa» y la herramienta donde_se_usa del asistente): consulta y lectura de sus dos result sets.
import type { Value } from './api'

export interface Related { db: string; schema: string; name: string; type: string; how: string }

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")

/**
 * Un lote con dos result sets: (1) objetos que usan a `schema.name` —dependencias de SQL Server y, aparte, módulos que mencionan el nombre en su
 * texto (SQL dinámico, coincidencias casuales)— y (2) objetos que él usa.
 */
export function depsSql(db: string, schema: string, name: string): string {
  const d = q(db)
  const full = lit(`${q(db)}.${q(schema)}.${q(name)}`)
  // la búsqueda por texto necesita un nombre con cuerpo: con 1–3 letras solo daría coincidencias falsas
  const text = name.length >= 4
    ? `UNION
SELECT s.name, o.name, o.type_desc, N'menciona el nombre'
FROM ${d}.sys.sql_modules m JOIN ${d}.sys.objects o ON o.object_id = m.object_id JOIN ${d}.sys.schemas s ON s.schema_id = o.schema_id
WHERE m.object_id <> @id AND CHARINDEX(N'${lit(name)}', m.definition) > 0
  AND NOT EXISTS (SELECT 1 FROM ${d}.sys.sql_expression_dependencies x WHERE x.referencing_id = m.object_id AND x.referenced_id = @id)`
    : ''
  return `DECLARE @id int = OBJECT_ID(N'${full}');
SELECT s.name, o.name, o.type_desc, N'dependencia'
FROM ${d}.sys.sql_expression_dependencies x JOIN ${d}.sys.objects o ON o.object_id = x.referencing_id JOIN ${d}.sys.schemas s ON s.schema_id = o.schema_id
WHERE x.referenced_id = @id AND x.referencing_id <> @id
${text}
ORDER BY 3, 1, 2;
SELECT ISNULL(x.referenced_database_name, N''), ISNULL(x.referenced_schema_name, N''), x.referenced_entity_name, ISNULL(o.type_desc, N'')
FROM ${d}.sys.sql_expression_dependencies x LEFT JOIN ${d}.sys.objects o ON o.object_id = x.referenced_id
WHERE x.referencing_id = @id
GROUP BY x.referenced_database_name, x.referenced_schema_name, x.referenced_entity_name, o.type_desc
ORDER BY 4, 2, 3;`
}

type Rows = { rows: Value[][] } | undefined
/** Los dos result sets de depsSql → quién lo usa y qué usa. */
export function parseDeps(db: string, usedBy: Rows, uses: Rows): { usedBy: Related[]; uses: Related[] } {
  return {
    usedBy: (usedBy?.rows ?? []).map(r => ({ db, schema: String(r[0]), name: String(r[1]), type: String(r[2]), how: String(r[3]) })),
    uses: (uses?.rows ?? []).map(r => ({ db: String(r[0]) || db, schema: String(r[1]), name: String(r[2]), type: String(r[3]), how: '' })),
  }
}
