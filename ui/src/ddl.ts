// Carga de la definición completa de una tabla para "Script como CREATE".
import { execute } from './api'
import { buildTableDdl, ddlSql } from './ddlmap'
import type { TableDdl } from './scriptgen'

/** Una sola ronda por la conexión propia del script. */
export async function loadTableDdl(db: string, schema: string, name: string): Promise<TableDdl> {
  return buildTableDdl(schema, name, db, await execute('_script', ddlSql(db, schema, name)))
}
