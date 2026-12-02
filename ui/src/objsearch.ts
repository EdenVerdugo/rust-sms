// Búsqueda de objetos de una base: por nombre, por columna o dentro del cuerpo de vistas, procedimientos y funciones.
// Lógica pura (se prueba con Node); la ejecuta ObjectSearch.vue sobre la conexión del explorador.
export type Kind = 'Table' | 'View' | 'Procedure' | 'Function'
export type Match = 'Name' | 'Column' | 'Body'
export interface Hit { schema: string; name: string; kind: Kind; match: Match; detail: string | null }

export const LIMIT = 500
export const KINDS: Kind[] = ['Table', 'View', 'Procedure', 'Function']
const TYPES: Record<Kind, string[]> = { Table: ['U'], View: ['V'], Procedure: ['P'], Function: ['FN', 'IF', 'TF'] }

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'

/** N'%texto%' para LIKE ... ESCAPE '\': el texto se busca tal cual, sin comodines. */
export const likePattern = (text: string) => "N'%" + text.replace(/[\\%_[]/g, '\\$&').replace(/'/g, "''") + "%'"

export function kindOf(type: string): Kind {
  const t = type.trim()
  return t === 'U' ? 'Table' : t === 'V' ? 'View' : t === 'P' ? 'Procedure' : 'Function'
}

/** null si no hay nada que buscar. `kinds` vacío = todos los tipos. */
export function searchSql(db: string, text: string, kinds: Kind[]): string | null {
  if (!text.trim()) return null
  const ks = kinds.length ? kinds : KINDS
  const types = (of: Kind[]) => ks.filter(k => of.includes(k)).flatMap(k => TYPES[k]).map(t => `'${t}'`).join(',')
  const like = likePattern(text.trim())
  const base = (sel: string, from: string, ty: string, cond: string) =>
    `SELECT s.name AS sch, o.name AS obj, o.type AS typ, ${sel} FROM ${q(db)}.sys.objects o JOIN ${q(db)}.sys.schemas s ON s.schema_id = o.schema_id ${from} WHERE o.is_ms_shipped = 0 AND o.type IN (${ty}) AND ${cond}`
  const parts: string[] = []
  const all = types(KINDS)
  if (all) parts.push(base("'Name' AS m, CAST(NULL AS nvarchar(256)) AS d", '', all, `o.name LIKE ${like} ESCAPE '\\'`))
  const cols = types(['Table', 'View'])
  if (cols) parts.push(base("'Column', c.name", `JOIN ${q(db)}.sys.columns c ON c.object_id = o.object_id`, cols, `c.name LIKE ${like} ESCAPE '\\'`))
  const body = types(['View', 'Procedure', 'Function'])
  if (body) parts.push(base("'Body', CAST(NULL AS nvarchar(256))", `JOIN ${q(db)}.sys.sql_modules m ON m.object_id = o.object_id`, body, `m.definition LIKE ${like} ESCAPE '\\'`))
  return `SELECT TOP ${LIMIT} * FROM (${parts.join(' UNION ALL ')}) r ORDER BY 1, 2, 4`
}

export const toHit = (r: unknown[]): Hit => ({ schema: String(r[0]), name: String(r[1]), kind: kindOf(String(r[2])), match: String(r[3]) as Match, detail: r[4] === null || r[4] === undefined ? null : String(r[4]) })
