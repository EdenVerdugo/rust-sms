// Generadores de "Script como…" del explorador de objetos: SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP y EXEC.
// Puros (sin I/O ni DOM) para poder probarlos con Node. Los marcadores <columna, tipo,> son los de las plantillas de SSMS.
import { inCommentOrString } from './sql/lexer.ts'
import type { Routine, Table } from './sql/intellisense.ts'

const q = (n: string) => `[${n.replace(/]/g, ']]')}]`
export const fullName = (schema: string, name: string) => `${q(schema)}.${q(name)}`

// ---------- SELECT / INSERT / UPDATE / DELETE desde el catálogo ----------

const hasType = (t: string, ...names: string[]) => names.includes(t.split('(')[0].toLowerCase())
/** Columnas que no se pueden insertar ni actualizar a mano: IDENTITY, calculadas y rowversion. */
const writable = (t: Table) => t.cols.filter(c => !c.identity && !c.computed && !hasType(c.type, 'timestamp', 'rowversion'))
const mark = (name: string, type: string) => `<${name}, ${type},>`
const where = (t: Table) => {
  const pk = t.cols.filter(c => c.pk)
  return pk.length ? pk.map(c => `${q(c.name)} = ${mark(c.name, c.type)}`).join('\n  AND ') : '<Search Conditions,,>'
}

export function scriptSelect(t: Table, top?: number): string {
  const cols = t.cols.map(c => `    ${q(c.name)}`).join(',\n')
  return `SELECT${top ? ` TOP (${top})` : ''}\n${cols}\nFROM ${fullName(t.schema, t.name)};`
}

export function scriptInsert(t: Table): string {
  const cols = writable(t)
  return `INSERT INTO ${fullName(t.schema, t.name)}\n    (${cols.map(c => q(c.name)).join(', ')})\nVALUES\n    (${cols.map(c => mark(c.name, c.type)).join(', ')});`
}

export function scriptUpdate(t: Table): string {
  const pk = new Set(t.cols.filter(c => c.pk).map(c => c.name))
  const sets = writable(t).filter(c => !pk.has(c.name)) // no se actualiza la llave
  return `UPDATE ${fullName(t.schema, t.name)}\nSET\n${sets.map(c => `    ${q(c.name)} = ${mark(c.name, c.type)}`).join(',\n')}\nWHERE ${where(t)};`
}

export const scriptDelete = (t: Table) => `DELETE FROM ${fullName(t.schema, t.name)}\nWHERE ${where(t)};`

// ---------- DROP, ALTER y EXEC ----------

const DROP: Record<string, { kind: string; code: string }> = {
  table: { kind: 'TABLE', code: 'U' },
  view: { kind: 'VIEW', code: 'V' },
  proc: { kind: 'PROCEDURE', code: 'P' },
}

/** DROP con la forma compatible con SQL Server 2008 (DROP … IF EXISTS llegó en 2016). Las funciones pueden ser de tres tipos. */
export function scriptDrop(kind: 'table' | 'view' | 'proc' | 'func', schema: string, name: string): string {
  const n = fullName(schema, name)
  if (kind === 'func') return `IF OBJECT_ID(N'${n.replace(/'/g, "''")}', N'FN') IS NOT NULL OR OBJECT_ID(N'${n.replace(/'/g, "''")}', N'IF') IS NOT NULL OR OBJECT_ID(N'${n.replace(/'/g, "''")}', N'TF') IS NOT NULL\n    DROP FUNCTION ${n};`
  const { kind: k, code } = DROP[kind]
  return `IF OBJECT_ID(N'${n.replace(/'/g, "''")}', N'${code}') IS NOT NULL\n    DROP ${k} ${n};`
}

/** De la definición de una vista, procedimiento, función o trigger (que empieza por CREATE) a su ALTER. */
export function alterFromCreate(definition: string): string {
  const re = /\bCREATE(\s+(?:OR\s+ALTER\s+)?)(PROC(?:EDURE)?|FUNCTION|VIEW|TRIGGER)\b/gi
  for (const m of definition.matchAll(re)) {
    // un CREATE dentro de un comentario del encabezado no es el de la definición
    if (inCommentOrString(definition, m.index)) continue
    return `${definition.slice(0, m.index)}ALTER ${m[2]}${definition.slice(m.index + m[0].length)}`
  }
  return definition
}

/** EXEC con un marcador por parámetro; los OUTPUT se declaran antes y se pasan como "@p = @p OUTPUT". */
export function scriptExec(r: Routine): string {
  const ins = r.params.filter(p => !p.out)
  const outs = r.params.filter(p => p.out)
  const args = [...ins.map(p => `${p.name} = ${mark(p.name.replace(/^@/, ''), p.type)}`), ...outs.map(p => `${p.name} = ${p.name} OUTPUT`)]
  const declare = outs.length ? `DECLARE ${outs.map(p => `${p.name} ${p.type}`).join(', ')};\n\n` : ''
  return `${declare}EXEC ${fullName(r.schema, r.name)}${args.length ? `\n    ${args.join(',\n    ')}` : ''};`
}

/** Llamada a una función escalar: SELECT [s].[fn](<arg, tipo,>, …). */
export const scriptFunctionCall = (r: Routine) => `SELECT ${fullName(r.schema, r.name)}(${r.params.map(p => mark(p.name.replace(/^@/, ''), p.type)).join(', ')});`

// ---------- CREATE TABLE completo ----------

export interface ColDdl {
  name: string
  type: string // ya formateado: varchar(50), decimal(10,2)…
  nullable: boolean
  identity: { seed: string; increment: string } | null
  computed: string | null // definición si es una columna calculada
  defaultName: string | null
  defaultDef: string | null
  collation: string | null // solo si difiere de la de la base (el llamador decide)
}
export interface IndexDdl {
  name: string
  clustered: boolean
  unique: boolean
  primaryKey: boolean
  uniqueConstraint: boolean
  filter: string | null
  keys: { name: string; desc: boolean }[]
  included: string[]
}
export interface FkDdl { name: string; refSchema: string; refTable: string; cols: string[]; refCols: string[]; onDelete: string; onUpdate: string }
export interface CheckDdl { name: string; definition: string }
export interface TableDdl { schema: string; name: string; columns: ColDdl[]; indexes: IndexDdl[]; fks: FkDdl[]; checks: CheckDdl[] }

/** Tipo con su longitud, precisión o escala: lo que devuelve sys.columns en piezas → "nvarchar(50)", "decimal(10,2)". */
export function formatType(name: string, maxLength: number, precision: number, scale: number): string {
  const n = name.toLowerCase()
  if (['varchar', 'char', 'varbinary', 'binary'].includes(n)) return `${n}(${maxLength === -1 ? 'max' : maxLength})`
  if (['nvarchar', 'nchar'].includes(n)) return `${n}(${maxLength === -1 ? 'max' : maxLength / 2})`
  if (['decimal', 'numeric'].includes(n)) return `${n}(${precision}, ${scale})`
  if (['datetime2', 'time', 'datetimeoffset'].includes(n)) return `${n}(${scale})`
  return name
}

const ACTION: Record<string, string> = { '0': '', '1': ' ON DELETE CASCADE', '2': ' ON DELETE SET NULL', '3': ' ON DELETE SET DEFAULT' }
const list = (cols: string[]) => cols.map(q).join(', ')
const keyList = (keys: IndexDdl['keys']) => keys.map(k => `${q(k.name)} ${k.desc ? 'DESC' : 'ASC'}`).join(', ')

/** CREATE TABLE con columnas, IDENTITY, valores por defecto, llave primaria y restricciones únicas; después los índices, claves foráneas y CHECK. */
export const scriptCreateTable = (m: TableDdl): string => [scriptCreateTableOnly(m), ...scriptTableExtras(m)].join('\n\n')

/** Solo el CREATE TABLE (columnas, PK y UNIQUE): lo demás va en `scriptTableExtras`, para poder cargar los datos antes. */
export function scriptCreateTableOnly(m: TableDdl): string {
  const tbl = fullName(m.schema, m.name)
  const lines = m.columns.map(c => {
    if (c.computed) return `    ${q(c.name)} AS ${c.computed}`
    let s = `    ${q(c.name)} ${c.type}`
    if (c.collation) s += ` COLLATE ${c.collation}`
    if (c.identity) s += ` IDENTITY(${c.identity.seed}, ${c.identity.increment})`
    s += c.nullable ? ' NULL' : ' NOT NULL'
    if (c.defaultDef) s += ` CONSTRAINT ${q(c.defaultName ?? `DF_${m.name}_${c.name}`)} DEFAULT ${c.defaultDef}`
    return s
  })
  for (const i of m.indexes.filter(x => x.primaryKey || x.uniqueConstraint)) {
    lines.push(`    CONSTRAINT ${q(i.name)} ${i.primaryKey ? 'PRIMARY KEY' : 'UNIQUE'} ${i.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} (${keyList(i.keys)})`)
  }
  return `CREATE TABLE ${tbl} (\n${lines.join(',\n')}\n);`
}

/** Índices, claves foráneas y CHECK de la tabla, una sentencia cada uno. `nocheck`: FK y CHECK sin validar lo existente (datos copiados a medias). */
export function scriptTableExtras(m: TableDdl, nocheck = false): string[] {
  const tbl = fullName(m.schema, m.name)
  const nc = nocheck ? 'WITH NOCHECK ' : ''
  const out: string[] = []
  for (const i of m.indexes.filter(x => !x.primaryKey && !x.uniqueConstraint)) {
    out.push(
      `CREATE ${i.unique ? 'UNIQUE ' : ''}${i.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} INDEX ${q(i.name)} ON ${tbl} (${keyList(i.keys)})` +
        `${i.included.length ? ` INCLUDE (${list(i.included)})` : ''}${i.filter ? ` WHERE ${i.filter}` : ''};`,
    )
  }
  for (const f of m.fks) {
    out.push(`ALTER TABLE ${tbl} ${nc}ADD CONSTRAINT ${q(f.name)} FOREIGN KEY (${list(f.cols)}) REFERENCES ${fullName(f.refSchema, f.refTable)} (${list(f.refCols)})${f.onDelete}${f.onUpdate};`)
  }
  for (const c of m.checks) out.push(`ALTER TABLE ${tbl} ${nc}ADD CONSTRAINT ${q(c.name)} CHECK ${c.definition};`)
  return out
}

/** Acción referencial de sys.foreign_keys (0 = NO ACTION, 1 = CASCADE, 2 = SET NULL, 3 = SET DEFAULT) como cláusula. */
export const fkAction = (code: number | string, kind: 'DELETE' | 'UPDATE') => (ACTION[String(code)] ?? '').replace('DELETE', kind)
