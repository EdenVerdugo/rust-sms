// Carga de la definición completa de una tabla para "Script como CREATE".
import { execute } from './api'
import { buildTableDdl, ddlSql } from './ddlmap'
import type { TableDdl } from './scriptgen'

/** Una sola ronda por la conexión propia del script. */
export async function loadTableDdl(db: string, schema: string, name: string, profile?: string): Promise<TableDdl> {
  return buildTableDdl(schema, name, db, await execute(profile ? `_script::${profile}` : '_script', ddlSql(db, schema, name), undefined, undefined, profile))
}

/** CREATE de una vista, procedimiento o función, o de una tabla reconstruida; `tab` es la conexión por la que se lee. */
export async function loadDefinition(db: string, schema: string, name: string, tab: string, profile?: string): Promise<string> {
  const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
  const id = `${q(db)}.${q(schema)}.${q(name)}`.replace(/'/g, "''")
  const [rs] = await execute(tab, `SELECT definition FROM ${q(db)}.sys.sql_modules WHERE object_id = OBJECT_ID(N'${id}')`, undefined, undefined, profile)
  const def = rs?.rows[0]?.[0]
  if (def === null || def === undefined) throw new Error(`${schema}.${name} no tiene definición visible (objeto cifrado o sin permisos)`)
  return String(def)
}
