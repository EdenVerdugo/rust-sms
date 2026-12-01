// Generadores a partir de un resultado: código (TypeScript, C#, Zod, endpoint .NET) y SQL (INSERT/UPDATE/DELETE).
// Puro y sin DOM ni Tauri, para poder probarlo con Node. Portado de ResultsGrid.tsx de OrbitariumSQL, pero tipando
// por la categoría de columna que manda el servidor (types) en vez de adivinar solo con los valores.
import type { Value } from './api'
import type { Routine } from './sql/intellisense.ts'

/** Un result set (o un recorte): columnas, su categoría de tipo y las filas. */
export interface Data { columns: string[]; types: string[]; rows: Value[][] }

// ---------- tipos ----------

type Cat = 'bool' | 'int' | 'long' | 'decimal' | 'double' | 'datetime' | 'date' | 'time' | 'dto' | 'guid' | 'bytes' | 'string'

/** Categoría efectiva de la columna c y si tiene NULL en las filas dadas. `intn` (entero con NULL) no trae el tamaño: se decide por los valores. */
function info(d: Data, c: number): { cat: Cat; nullable: boolean } {
  let nullable = false
  let big = false
  for (const r of d.rows) {
    const v = r[c]
    if (v === null || v === undefined) nullable = true
    else if (typeof v === 'number' && Math.abs(v) > 2147483647) big = true
    else if (typeof v === 'string' && /^-?\d{10,}$/.test(v)) big = true
  }
  const t = d.types[c]
  const cat: Cat =
    t === 'bool' ? 'bool'
    : t === 'int' ? 'int'
    : t === 'intn' ? (big ? 'long' : 'int')
    : t === 'bigint' ? 'long'
    : t === 'decimal' || t === 'money' ? 'decimal'
    : t === 'float' ? 'double'
    : t === 'datetime' ? 'datetime'
    : t === 'date' ? 'date'
    : t === 'time' ? 'time'
    : t === 'datetimeoffset' ? 'dto'
    : t === 'guid' ? 'guid'
    : t === 'binary' ? 'bytes'
    : 'string'
  return { cat, nullable }
}

const TS: Record<Cat, string> = { bool: 'boolean', int: 'number', long: 'number', decimal: 'number', double: 'number', datetime: 'string', date: 'string', time: 'string', dto: 'string', guid: 'string', bytes: 'string', string: 'string' }
const CS: Record<Cat, string> = { bool: 'bool', int: 'int', long: 'long', decimal: 'decimal', double: 'double', datetime: 'DateTime', date: 'DateTime', time: 'TimeSpan', dto: 'DateTimeOffset', guid: 'Guid', bytes: 'byte[]', string: 'string' }
const ZOD: Record<Cat, string> = { bool: 'z.boolean()', int: 'z.number()', long: 'z.number()', decimal: 'z.number()', double: 'z.number()', datetime: 'z.coerce.date()', date: 'z.coerce.date()', time: 'z.string()', dto: 'z.coerce.date()', guid: 'z.string()', bytes: 'z.string()', string: 'z.string()' }
const READER: Record<Cat, string> = { bool: 'GetBoolean', int: 'GetInt32', long: 'GetInt64', decimal: 'GetDecimal', double: 'GetDouble', datetime: 'GetDateTime', date: 'GetDateTime', time: 'GetFieldValue<TimeSpan>', dto: 'GetFieldValue<DateTimeOffset>', guid: 'GetGuid', bytes: 'GetFieldValue<byte[]>', string: 'GetString' }

/** Nombre válido como identificador de C#/propiedad: sin espacios ni símbolos, sin empezar por dígito. */
const ident = (name: string) => {
  const s = name.replace(/\W/g, '_') || 'Column'
  return /^\d/.test(s) ? `_${s}` : s
}
const tsKey = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name))

export function toTypeScript(d: Data, name: string): string {
  const fields = d.columns.map((c, i) => {
    const { cat, nullable } = info(d, i)
    return `  ${tsKey(c)}: ${TS[cat]}${nullable ? ' | null' : ''}`
  })
  return `interface ${name} {\n${fields.join('\n')}\n}`
}

export function toCSharp(d: Data, name: string): string {
  const props = d.columns.map((c, i) => {
    const { cat, nullable } = info(d, i)
    return `    public ${CS[cat]}${nullable ? '?' : ''} ${ident(c)} { get; set; }`
  })
  return `public class ${name}\n{\n${props.join('\n')}\n}`
}

export function toZod(d: Data, name: string): string {
  const fields = d.columns.map((c, i) => {
    const { cat, nullable } = info(d, i)
    return `  ${tsKey(c)}: ${ZOD[cat]}${nullable ? '.nullable()' : ''},`
  })
  return `const ${name}Schema = z.object({\n${fields.join('\n')}\n})`
}

// ---------- tablas y literales SQL ----------

/** El primer "FROM x" de la consulta: cubre el SELECT simple de una tabla; con JOINs o subconsultas toma la primera. */
export function extractTableName(sql: string): string | null {
  const part = String.raw`(?:\[[^\]]*\]|"[^"]*"|[\w#@$]+)`
  const m = new RegExp(String.raw`\bFROM\s+(${part}(?:\.${part}?)*)`, 'i').exec(sql)
  return m ? m[1] : null
}

/** "Tabla", "dbo.Tabla", "Base..Tabla", "Base.dbo.Tabla" (con o sin corchetes) → base, esquema, tabla. */
export function parseTableRef(raw: string): { database: string | null; schema: string; table: string } | null {
  const parts: string[] = []
  let cur = ''
  let inBracket = false
  for (const ch of raw) {
    if (ch === '[') inBracket = true
    else if (ch === ']') inBracket = false
    else if (ch === '.' && !inBracket) { parts.push(cur); cur = '' } else cur += ch
  }
  parts.push(cur)
  const clean = parts.map(p => p.trim().replace(/^"|"$/g, ''))
  const table = clean[clean.length - 1]
  if (!table) return null
  return { database: (clean.length >= 3 ? clean[clean.length - 3] : '') || null, schema: (clean.length >= 2 ? clean[clean.length - 2] : '') || 'dbo', table }
}

const q = (n: string) => `[${n.replace(/]/g, ']]')}]`
const NUMERIC = new Set(['int', 'intn', 'bigint', 'decimal', 'money', 'float'])

/** Literal T-SQL según la categoría de la columna: números y binarios sin comillas, texto con N'' si trae no-ASCII. */
export function sqlLiteral(v: Value, type = 'string'): string {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL'
  if (typeof v === 'boolean') return v ? '1' : '0'
  if (NUMERIC.has(type) && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v)) return v
  if (type === 'binary' && /^0x[0-9a-fA-F]*$/.test(v)) return v
  return `${/[^\x00-\x7f]/.test(v) ? 'N' : ''}'${v.replace(/'/g, "''")}'`
}

/** Un INSERT por fila (evita el límite de 1000 filas por VALUES), como "Generate Scripts" de SSMS. */
export function toInsert(d: Data, table: string): string {
  const cols = d.columns.map(q).join(', ')
  return d.rows.map(r => `INSERT INTO ${table} (${cols}) VALUES (${r.map((v, i) => sqlLiteral(v, d.types[i])).join(', ')});`).join('\n')
}

/** UPDATE de una fila: SET con las columnas elegidas (sin las llave) y WHERE por la llave. null si no hay llave en el resultado o nada que actualizar. */
export function toUpdate(columns: string[], types: string[], row: Value[], setCols: number[], tableRef: string, keys: string[]): string | null {
  const keyIdx = keys.map(k => columns.findIndex(c => c.toLowerCase() === k.toLowerCase())).filter(i => i !== -1)
  if (!keyIdx.length) return null
  const sets = setCols.filter(c => !keyIdx.includes(c))
  if (!sets.length) return null
  return `UPDATE ${tableRef}\nSET ${sets.map(c => `${q(columns[c])} = ${sqlLiteral(row[c], types[c])}`).join(',\n    ')}\nWHERE ${keyIdx.map(i => `${q(columns[i])} = ${sqlLiteral(row[i], types[i])}`).join(' AND ')};`
}

/** DELETE de las filas dadas. Con llave simple, un solo `IN (...)`; con llave compuesta, una sentencia por fila. Envuelto en BEGIN TRAN con el COMMIT comentado: se revisa antes de confirmar. */
export function toDelete(columns: string[], types: string[], rows: Value[][], rowIdx: number[], tableRef: string, keys: string[]): string | null {
  const keyIdx = keys.map(k => columns.findIndex(c => c.toLowerCase() === k.toLowerCase())).filter(i => i !== -1)
  if (!keyIdx.length) return null
  const body =
    keyIdx.length === 1
      ? `DELETE FROM ${tableRef}\nWHERE ${q(columns[keyIdx[0]])} IN (${rowIdx.map(r => sqlLiteral(rows[r][keyIdx[0]], types[keyIdx[0]])).join(', ')});`
      : rowIdx.map(r => `DELETE FROM ${tableRef}\nWHERE ${keyIdx.map(i => `${q(columns[i])} = ${sqlLiteral(rows[r][i], types[i])}`).join(' AND ')};`).join('\n')
  return `BEGIN TRAN\n\n${body}\n\n-- COMMIT TRAN`
}

// ---------- endpoint .NET (ADO.NET + Minimal API) ----------

/** EXEC dbo.MiSp @Id = 5 → { schema: 'dbo', name: 'MiSp' }. Los valores del EXEC son solo datos de prueba y se descartan. */
export function parseExecCall(sql: string): { schema: string | null; name: string } | null {
  const m = /^EXEC(?:UTE)?\s+(?:(\[?\w+\]?)\.)?(\[?\w+\]?)/i.exec(sql.trim())
  if (!m) return null
  const clean = (s: string) => s.replace(/^\[|\]$/g, '')
  return { schema: m[1] ? clean(m[1]) : null, name: clean(m[2]) }
}

export const toPascal = (name: string) =>
  name.replace(/^(usp_|sp_|proc_)/i, '').split(/[_\s]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join('')
const toKebab = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase()
const toCamel = (p: string) => { const c = p.replace(/^@/, ''); return c.charAt(0).toLowerCase() + c.slice(1) }

const SQL_TO_CS: Record<string, string> = {
  int: 'int', bigint: 'long', smallint: 'short', tinyint: 'byte', bit: 'bool',
  decimal: 'decimal', numeric: 'decimal', money: 'decimal', smallmoney: 'decimal', float: 'double', real: 'float',
  date: 'DateTime', datetime: 'DateTime', datetime2: 'DateTime', smalldatetime: 'DateTime', time: 'TimeSpan', datetimeoffset: 'DateTimeOffset',
  uniqueidentifier: 'Guid', varbinary: 'byte[]', binary: 'byte[]', image: 'byte[]',
}
const SQL_TO_DBTYPE: Record<string, string> = {
  int: 'Int', bigint: 'BigInt', smallint: 'SmallInt', tinyint: 'TinyInt', bit: 'Bit', decimal: 'Decimal', numeric: 'Decimal', money: 'Money', smallmoney: 'SmallMoney',
  float: 'Float', real: 'Real', char: 'Char', varchar: 'VarChar', nchar: 'NChar', nvarchar: 'NVarChar', text: 'Text', ntext: 'NText', xml: 'Xml',
  date: 'Date', datetime: 'DateTime', datetime2: 'DateTime2', smalldatetime: 'SmallDateTime', time: 'Time', datetimeoffset: 'DateTimeOffset',
  uniqueidentifier: 'UniqueIdentifier', varbinary: 'VarBinary', binary: 'Binary', image: 'Image',
}
const VAR_LEN = new Set(['VarChar', 'NVarChar', 'Char', 'NChar', 'VarBinary', 'Binary'])
const VALUE_TYPES = new Set(['int', 'long', 'short', 'byte', 'bool', 'decimal', 'double', 'float', 'DateTime', 'TimeSpan', 'Guid', 'DateTimeOffset'])
const baseType = (t: string) => t.split('(')[0].toLowerCase()
const csOfSql = (t: string) => SQL_TO_CS[baseType(t)] ?? 'string'
const nullableCs = (t: string) => (VALUE_TYPES.has(t) ? `${t}?` : t)

interface InParam { sqlName: string; csName: string; csType: string }
interface OutParam { sqlName: string; local: string; tuple: string; csType: string; sqlType: string }

function dataAccess(d: Data, method: string, model: string, commandText: string, isProc: boolean, params: InParam[], outs: OutParam[]): string {
  const assigns = d.columns.map((c, i) => {
    const { cat, nullable } = info(d, i)
    const ord = `reader.GetOrdinal(${JSON.stringify(c)})`
    const read = nullable ? `reader.IsDBNull(${ord}) ? (${CS[cat]}?)null : reader.${READER[cat]}(${ord})` : `reader.${READER[cat]}(${ord})`
    return `            ${ident(c)} = ${read},`
  })
  const sig = ['SqlConnection conn', ...params.map(p => `${p.csType} ${p.csName}`), 'CancellationToken ct'].join(', ')
  const ret = outs.length ? `Task<(List<${model}> Results, ${outs.map(p => `${nullableCs(p.csType)} ${p.tuple}`).join(', ')})>` : `Task<List<${model}>>`
  const outLines = outs.map(p => {
    const t = SQL_TO_DBTYPE[baseType(p.sqlType)] ?? 'NVarChar'
    // tamaño -1 (MAX): el catálogo no trae la longitud declarada del parámetro y así nunca trunca
    return `        var ${p.local}Param = new SqlParameter("${p.sqlName}", SqlDbType.${t}${VAR_LEN.has(t) ? ', -1' : ''}) { Direction = ParameterDirection.Output };\n        cmd.Parameters.Add(${p.local}Param);`
  })
  const returnLine = outs.length
    ? `    return (results, ${outs.map(p => `${p.local}Param.Value is ${p.csType} ${p.local}Val ? ${p.local}Val : (${nullableCs(p.csType)})null`).join(', ')});`
    : '    return results;'
  return [
    `public static async ${ret} ${method}Async(${sig})`,
    '{',
    `    await using var cmd = new SqlCommand(${JSON.stringify(commandText)}, conn);${isProc ? '\n        cmd.CommandType = CommandType.StoredProcedure;' : ''}`,
    ...(params.length ? [params.map(p => `        cmd.Parameters.AddWithValue("${p.sqlName}", ${p.csName});`).join('\n')] : []),
    ...(outLines.length ? [outLines.join('\n')] : []),
    '',
    `    var results = new List<${model}>();`,
    '    await using (var reader = await cmd.ExecuteReaderAsync(ct))',
    '    {',
    '        while (await reader.ReadAsync(ct))',
    '        {',
    `            results.Add(new ${model}`,
    '            {',
    ...assigns,
    '            });',
    '        }',
    '    }',
    '',
    returnLine,
    '}',
  ].join('\n')
}

function minimalApi(route: string, method: string, params: InParam[], outs: OutParam[]): string {
  const sig = ['SqlConnection conn', ...params.map(p => `${p.csType} ${p.csName}`), 'CancellationToken ct'].join(', ')
  const args = ['conn', ...params.map(p => p.csName), 'ct'].join(', ')
  if (!outs.length) return `app.MapGet("/api/${route}", async (${sig}) =>\n{\n    var results = await ${method}Async(${args});\n    return Results.Ok(results);\n});`
  const fields = ['results', ...outs.map(p => p.local)].join(', ')
  return `app.MapGet("/api/${route}", async (${sig}) =>\n{\n    var (${fields}) = await ${method}Async(${args});\n    return Results.Ok(new { ${fields} });\n});`
}

/** Modelo + acceso a datos + endpoint para un resultado. Si la consulta es un EXEC y se conoce el procedimiento, usa sus parámetros reales. */
export function toEndpoint(d: Data, sql: string, routine?: Routine): { title: string; code: string } {
  const exec = parseExecCall(sql)
  const params: InParam[] = []
  const outs: OutParam[] = []
  for (const p of routine?.params ?? []) {
    if (p.out) outs.push({ sqlName: p.name, local: toCamel(p.name), tuple: p.name.replace(/^@/, '').replace(/^./, c => c.toUpperCase()), csType: csOfSql(p.type), sqlType: p.type })
    else params.push({ sqlName: p.name, csName: toCamel(p.name), csType: csOfSql(p.type) })
  }
  const table = parseTableRef(extractTableName(sql) ?? '')?.table
  const base = exec ? toPascal(exec.name) : `Get${toPascal(table ?? 'Query')}`
  const model = exec ? `${base}Result` : `${base.replace(/^Get/, '')}Dto`
  const commandText = exec ? `${exec.schema ? `${exec.schema}.` : ''}${exec.name}` : sql.trim()
  const code = [
    'using Microsoft.Data.SqlClient;',
    'using System.Data;',
    '',
    '// --- Modelo ----------------------------------------------------------------',
    toCSharp(d, model),
    '',
    '// --- Acceso a datos (ajusta el using/namespace a tu proyecto) ---------------',
    dataAccess(d, base, model, commandText, exec !== null, params, outs),
    '',
    '// --- Endpoint (Minimal API); ajusta cómo se resuelve SqlConnection en tu DI --',
    minimalApi(toKebab(base), base, params, outs),
  ].join('\n')
  return { title: `Endpoint — ${base}`, code }
}
