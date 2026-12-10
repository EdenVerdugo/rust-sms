// Autocompletado y hover de T-SQL, puros (sin I/O ni Monaco): reciben texto, cursor y un catálogo ya cargado.
// Portado de MsSqlIntellisenseProvider de OrbitariumSQL (que usa ScriptDom): misma cascada de contexto,
// con un tokenizador propio (ver lexer.ts).
import { isWordChar, lex, unq, type Tok } from './lexer.ts'

export interface Col { name: string; type: string; nullable: boolean; pk: boolean; identity?: boolean; computed?: boolean }
export type TableKind = 'Table' | 'View' | 'TableVariable' | 'TempTable' | 'Derived' | 'Cursor'
export interface Table { schema: string; name: string; kind: TableKind; cols: Col[]; /** sinónimo: objeto al que apunta (base.esquema.objeto) */ synonym?: string }
export interface Param { name: string; type: string; out: boolean }
export interface Routine { schema: string; name: string; kind: 'Procedure' | 'Function'; params: Param[] }
export interface Catalog { tables: Table[]; routines: Routine[]; databases: string[] }

export type Kind = 'table' | 'view' | 'column' | 'keyword' | 'procedure' | 'function' | 'snippet' | 'database'
/** insert = texto a insertar si difiere del label (puede traer tabstops ${1:x}); leading = texto plano que va ANTES del statement (leadingAt = offset). */
export interface Item { label: string; kind: Kind; detail?: string; insert?: string; leading?: string; leadingAt?: number }

// ---------- constantes ----------

// Palabras reservadas de T-SQL: un identificador sin corchetes no puede serlo (así se distingue alias de keyword).
const RESERVED = new Set(
  `ADD ALL ALTER AND ANY AS ASC AUTHORIZATION BACKUP BEGIN BETWEEN BREAK BROWSE BULK BY CASCADE CASE CHECK CHECKPOINT CLOSE CLUSTERED COALESCE COLLATE COLUMN COMMIT COMPUTE CONSTRAINT CONTAINS CONTAINSTABLE CONTINUE CONVERT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER CURSOR DATABASE DBCC DEALLOCATE DECLARE DEFAULT DELETE DENY DESC DISK DISTINCT DISTRIBUTED DOUBLE DROP DUMP ELSE END ERRLVL ESCAPE EXCEPT EXEC EXECUTE EXISTS EXIT EXTERNAL FETCH FILE FILLFACTOR FOR FOREIGN FREETEXT FREETEXTTABLE FROM FULL FUNCTION GOTO GRANT GROUP HAVING HOLDLOCK IDENTITY IDENTITY_INSERT IDENTITYCOL IF IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY KILL LEFT LIKE LINENO LOAD MERGE NATIONAL NOCHECK NONCLUSTERED NOT NULL NULLIF OF OFF OFFSETS ON OPEN OPENDATASOURCE OPENQUERY OPENROWSET OPENXML OPTION OR ORDER OUTER OVER PERCENT PIVOT PLAN PRECISION PRIMARY PRINT PROC PROCEDURE PUBLIC RAISERROR READ READTEXT RECONFIGURE REFERENCES REPLICATION RESTORE RESTRICT RETURN REVERT REVOKE RIGHT ROLLBACK ROWCOUNT ROWGUIDCOL RULE SAVE SCHEMA SECURITYAUDIT SELECT SESSION_USER SET SETUSER SHUTDOWN SOME STATISTICS SYSTEM_USER TABLE TABLESAMPLE TEXTSIZE THEN TO TOP TRAN TRANSACTION TRIGGER TRUNCATE TRY_CONVERT TSEQUAL UNION UNIQUE UNPIVOT UPDATE UPDATETEXT USE USER VALUES VARYING VIEW WAITFOR WHEN WHERE WHILE WITH WRITETEXT`.split(/\s+/),
)
const STMT_START = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
const TABLE_CLAUSE = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE'])
const COLUMN_CLAUSE = new Set(['SELECT', 'WHERE', 'ON', 'GROUP', 'ORDER', 'BY', 'HAVING', 'SET'])
const EXEC_CLAUSE = new Set(['EXEC', 'EXECUTE'])
const CLAUSE = new Set([...TABLE_CLAUSE, ...COLUMN_CLAUSE, ...EXEC_CLAUSE])
// donde termina el recorrido de una declaración DECLARE (no seguir hasta el final del script)
const DECL_STOP = new Set(['DECLARE', 'SELECT', 'SET', 'INSERT', 'UPDATE', 'DELETE', 'EXEC', 'EXECUTE', 'IF', 'BEGIN', 'WHILE', 'PRINT', 'RETURN'])

const KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'ON', 'GROUP BY', 'ORDER BY', 'HAVING',
  'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'AND', 'OR', 'NOT', 'NULL', 'AS', 'DISTINCT', 'TOP', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX',
]

// keywords con sentido en cada cláusula (en SELECT un "AND" no tiene sentido)
function keywordsFor(clause?: string): string[] {
  switch (clause) {
    case 'SELECT': return ['FROM', 'DISTINCT', 'TOP', 'AS', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX']
    case 'WHERE': case 'ON': return ['AND', 'OR', 'NOT', 'NULL', 'GROUP BY', 'ORDER BY']
    case 'HAVING': return ['AND', 'OR', 'NOT', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'ORDER BY']
    case 'ORDER': case 'BY': return ['ASC', 'DESC']
    default: return [] // GROUP BY / SET: solo columnas
  }
}

// ---------- helpers de tokens ----------

const isId = (t?: Tok) => !!t && (t.t === 'ident' || (t.t === 'word' && !RESERVED.has(t.u)))
const isIdOrVar = (t?: Tok) => isId(t) || t?.t === 'var'
const kw = (t: Tok | undefined, ...names: string[]) => !!t && t.t === 'word' && names.includes(t.u)
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Nombres sin corchetes solo si es seguro; variables y temporales van tal cual. */
const qn = (name: string) =>
  /^[@#]/.test(name) || (/^[A-Za-z_][\w$]*$/.test(name) && !RESERVED.has(name.toUpperCase())) ? name : `[${name.replace(/]/g, ']]')}]`
/** Para texto que va dentro de un snippet de Monaco: $, } y \ son especiales. */
const esc = (s: string) => s.replace(/[$}\\]/g, '\\$&')

interface Name { parts: string[]; at: number[]; next: number }

/** nombre calificado de 1 a 4 partes desde i: tabla | esquema.tabla | base..tabla | base.esquema.tabla ('' = esquema por defecto en ".."). */
function readName(t: Tok[], i: number): Name | null {
  if (!isIdOrVar(t[i])) return null
  const parts = [unq(t[i])], at = [i]
  i++
  while (t[i]?.t === 'dot') {
    i++
    if (t[i]?.t === 'dot') { parts.push(''); at.push(i); i++ }
    if (isId(t[i])) { parts.push(unq(t[i])); at.push(i); i++ } else break
  }
  return { parts, at, next: i }
}

/** el nombre calificado que TERMINA en end (hacia atrás). */
function nameEndingAt(t: Tok[], end: number) {
  if (!isIdOrVar(t[end])) return null
  const parts = [unq(t[end])]
  let i = end
  while (t[i - 1]?.t === 'dot') {
    if (t[i - 2]?.t === 'dot') { parts.unshift(''); i -= 1; continue }
    if (isId(t[i - 2])) { parts.unshift(unq(t[i - 2])); i -= 2 } else break
  }
  return { parts, first: i }
}

function findTable(cat: Catalog, parts: string[]): Table | undefined {
  const name = parts[parts.length - 1]
  const cands = cat.tables.filter(t => eq(t.name, name))
  const schema = parts.length >= 2 ? parts[parts.length - 2] : ''
  if (cands.length > 1 && schema) {
    const hit = cands.find(t => eq(t.schema, schema))
    if (hit) return hit
  }
  return cands.find(t => eq(t.schema, 'dbo')) ?? cands[0]
}

function findRoutine(cat: Catalog, parts: string[], kind: Routine['kind']): Routine | undefined {
  const name = parts[parts.length - 1]
  const cands = cat.routines.filter(r => r.kind === kind && eq(r.name, name))
  const schema = parts.length >= 2 ? parts[parts.length - 2] : ''
  if (cands.length > 1 && schema) {
    const hit = cands.find(r => eq(r.schema, schema))
    if (hit) return hit
  }
  return cands.find(r => eq(r.schema, 'dbo')) ?? cands[0]
}

/** índice del '(' abierto más interno sin cerrar al final de toks (-1 si no hay) */
function openParen(toks: Tok[]): number {
  const stack: number[] = []
  toks.forEach((t, i) => { if (t.t === 'lp') stack.push(i); else if (t.t === 'rp') stack.pop() })
  return stack.length ? stack[stack.length - 1] : -1
}

function lastIdx<T>(a: T[], f: (x: T) => boolean) {
  for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) return i
  return -1
}

// ---------- límites del statement ----------

/** Posiciones (offsets) donde empieza cada sentencia del script. */
function cutsOf(toks: Tok[]) {
  const cuts = [0]
  let depth = 0, saw = false
  for (const t of toks) {
    if (t.t === 'lp') depth++
    else if (t.t === 'rp') depth = Math.max(0, depth - 1)
    else if (t.t === 'go') cuts.push(t.e)
    else if (depth === 0 && t.t === 'semi') cuts.push(t.e)
    else if (depth === 0 && saw && t.t === 'word' && STMT_START.has(t.u)) cuts.push(t.s)
    saw = true
  }
  return [...new Set(cuts)].sort((a, b) => a - b)
}

function bounds(toks: Tok[], cursor: number) {
  const sorted = cutsOf(toks)
  const start = [...sorted].reverse().find(c => c <= cursor) ?? 0
  const end = sorted.find(c => c > cursor) ?? Infinity
  return { start, end }
}

// ---------- declaraciones locales (variables, tablas @x y #x, parámetros de la rutina) ----------

interface Locals { tables: Table[]; vars: { name: string; type: string; off: number }[]; intos: { name: string; items: Tok[][]; tail: Tok[]; names?: string[]; cursor?: boolean }[] }

function extractParen(toks: Tok[], open: number) {
  const inner: Tok[] = []
  let depth = 1, i = open + 1
  for (; i < toks.length; i++) {
    if (toks[i].t === 'lp') depth++
    else if (toks[i].t === 'rp' && --depth === 0) { i++; break }
    inner.push(toks[i])
  }
  return { inner, after: i }
}

function splitComma(toks: Tok[]): Tok[][] {
  const groups: Tok[][] = [[]]
  let depth = 0
  for (const t of toks) {
    if (t.t === 'lp') depth++
    else if (t.t === 'rp') depth--
    if (t.t === 'comma' && depth === 0) groups.push([])
    else groups[groups.length - 1].push(t)
  }
  return groups
}

/** tipo de dato desde toks[i]: base + paréntesis pegado → "VARCHAR(50)", "DECIMAL(18,2)" */
function captureType(toks: Tok[], i: number) {
  if (i >= toks.length) return { type: '', next: i }
  const base = toks[i].text.toUpperCase()
  i++
  if (toks[i]?.t === 'lp') {
    const { inner, after } = extractParen(toks, i)
    return { type: `${base}(${inner.map(t => t.text).join('')})`, next: after }
  }
  return { type: base, next: i }
}

function adjacent(toks: Tok[], from: number, a: string, b: string) {
  for (let i = from; i < toks.length - 1; i++) if (kw(toks[i], a) && kw(toks[i + 1], b)) return true
  return false
}

function parseCols(toks: Tok[]): Col[] {
  const cols: Col[] = []
  for (const g of splitComma(toks)) {
    if (g.length < 2 || !isId(g[0])) continue // restricciones de tabla (PRIMARY KEY(...), CONSTRAINT...) no son columnas
    const { type, next } = captureType(g, 1)
    cols.push({ name: unq(g[0]), type, nullable: !adjacent(g, next, 'NOT', 'NULL'), pk: adjacent(g, next, 'PRIMARY', 'KEY') })
  }
  return cols
}

export function collectLocals(toks: Tok[]): Locals {
  const L: Locals = { tables: [], vars: [], intos: [] }
  try {
    for (let i = 0; i < toks.length; i++) {
      // DECLARE cur CURSOR [opciones] FOR SELECT … → el cursor se ve como una «tabla» con las columnas de ese SELECT (FETCH … FROM cur)
      if (kw(toks[i], 'DECLARE') && isId(toks[i + 1]) && toks[i + 1].t !== 'var' && kw(toks[i + 2], 'CURSOR')) {
        let k = i + 3
        while (k < toks.length && !kw(toks[k], 'FOR') && toks[k].t !== 'semi' && toks[k].t !== 'go') k++
        if (kw(toks[k], 'FOR') && kw(toks[k + 1], 'SELECT')) {
          let end = k + 2, dd = 0
          for (; end < toks.length; end++) {
            const t = toks[end]
            if (t.t === 'lp') dd++
            else if (t.t === 'rp') dd--
            else if (dd <= 0 && (t.t === 'semi' || t.t === 'go' || kw(t, 'FOR', 'OPEN', 'FETCH', 'DECLARE', 'SET', 'WHILE', 'IF', 'BEGIN', 'PRINT', 'CLOSE', 'DEALLOCATE', 'EXEC', 'EXECUTE'))) break
          }
          const sp = selectParts(toks.slice(k + 1, end))
          if (sp) L.intos.push({ name: unq(toks[i + 1]), ...sp, cursor: true })
        }
        continue
      }
      if (kw(toks[i], 'DECLARE')) {
        let idx = i + 1
        while (toks[idx]?.t === 'var') {
          const name = toks[idx].text, off = toks[idx].s
          idx++
          if (kw(toks[idx], 'TABLE') && toks[idx + 1]?.t === 'lp') {
            const { inner, after } = extractParen(toks, idx + 1)
            L.tables.push({ schema: '', name, kind: 'TableVariable', cols: parseCols(inner) })
            idx = after
          } else {
            if (kw(toks[idx], 'AS')) idx++
            if (toks[idx] && toks[idx].t !== 'comma' && toks[idx].t !== 'semi') {
              const r = captureType(toks, idx)
              L.vars.push({ name, type: r.type, off })
              idx = r.next
            }
          }
          // el resto (= default, ...) hasta la próxima coma de la lista o el inicio de otra sentencia
          while (idx < toks.length && toks[idx].t !== 'comma' && toks[idx].t !== 'semi' && !(toks[idx].t === 'word' && DECL_STOP.has(toks[idx].u))) idx++
          if (toks[idx]?.t === 'comma') { idx++; continue }
          break
        }
        continue
      }
      // SELECT lista INTO #nombre FROM ... → las columnas salen de la lista (los tipos se resuelven en withLocals, con el catálogo)
      if (kw(toks[i], 'INTO') && !kw(toks[i - 1], 'INSERT') && isId(toks[i + 1]) && toks[i + 1].text.startsWith('#')) {
        let d = 0, sel = -1
        for (let k = i - 1; k >= 0 && sel < 0; k--) {
          if (toks[k].t === 'rp') d++
          else if (toks[k].t === 'lp') { if (d-- === 0) break }
          else if (d === 0 && kw(toks[k], 'SELECT')) sel = k
        }
        if (sel >= 0) {
          let end = i + 2, dd = 0
          for (; end < toks.length; end++) {
            const t = toks[end]
            if (t.t === 'lp') dd++
            else if (t.t === 'rp') dd--
            else if (dd <= 0 && (t.t === 'semi' || t.t === 'go' || (t.t === 'word' && (STMT_START.has(t.u) || t.u === 'CREATE')))) break
          }
          let from = sel + 1
          while (kw(toks[from], 'DISTINCT', 'TOP', 'ALL') || toks[from]?.t === 'num') from++
          L.intos.push({ name: toks[i + 1].text, items: splitComma(toks.slice(from, i)), tail: toks.slice(i + 2, end) })
        }
        continue
      }
      // WITH a AS (SELECT ...), b (c1, c2) AS (SELECT ...) → una tabla local por CTE
      if (kw(toks[i], 'WITH') && isId(toks[i + 1])) {
        let k = i + 1
        while (isId(toks[k])) {
          const name = unq(toks[k++])
          let names: string[] | undefined
          if (toks[k]?.t === 'lp') { const e = extractParen(toks, k); names = splitComma(e.inner).map(g => unq(g[0])); k = e.after }
          if (!kw(toks[k], 'AS') || toks[k + 1]?.t !== 'lp') break
          const e = extractParen(toks, k + 1)
          const sp = selectParts(e.inner)
          if (sp) L.intos.push({ name, ...sp, names })
          k = e.after
          if (toks[k]?.t === 'comma') k++
          else break
        }
        continue
      }
      if (!kw(toks[i], 'CREATE', 'ALTER') || i + 1 >= toks.length) continue

      // CREATE|ALTER TABLE #nombre (columnas)
      if (kw(toks[i + 1], 'TABLE') && isId(toks[i + 2]) && toks[i + 2].text.startsWith('#') && toks[i + 3]?.t === 'lp') {
        L.tables.push({ schema: '', name: toks[i + 2].text, kind: 'TempTable', cols: parseCols(extractParen(toks, i + 3).inner) })
        continue
      }

      // CREATE|ALTER PROCEDURE|PROC|FUNCTION [esquema.]nombre  parámetros
      if (kw(toks[i + 1], 'PROCEDURE', 'PROC', 'FUNCTION')) {
        let idx = i + 2
        while (idx < toks.length && (isId(toks[idx]) || toks[idx].t === 'dot')) idx++
        if (toks[idx]?.t === 'lp') {
          for (const g of splitComma(extractParen(toks, idx).inner)) {
            if (g[0]?.t !== 'var') continue
            let p = 1
            if (kw(g[p], 'AS')) p++
            if (g[p] && g[p].t !== 'comma' && g[p].t !== 'semi') L.vars.push({ name: g[0].text, type: captureType(g, p).type, off: g[0].s })
          }
        } else {
          while (toks[idx]?.t === 'var') {
            const name = toks[idx].text, off = toks[idx].s
            idx++
            if (kw(toks[idx], 'AS')) idx++
            if (toks[idx] && toks[idx].t !== 'comma' && toks[idx].t !== 'semi') {
              const r = captureType(toks, idx)
              L.vars.push({ name, type: r.type, off })
              idx = r.next
            }
            // resto del parámetro (= default, OUTPUT...) hasta la coma; el AS/BEGIN del cuerpo también corta
            let depth = 0
            while (idx < toks.length) {
              const t = toks[idx]
              if (t.t === 'lp') depth++
              else if (t.t === 'rp') depth--
              else if (depth === 0 && (t.t === 'comma' || t.t === 'semi' || kw(t, 'AS', 'BEGIN'))) break
              idx++
            }
            if (toks[idx]?.t === 'comma') { idx++; continue }
            break
          }
        }
      }
    }
  } catch {
    // un script a medio escribir no debe romper nada: sin locales en el peor caso
  }
  return L
}

/** Lista de columnas y resto (desde el FROM) de un SELECT; null si no hay SELECT. */
function selectParts(t: Tok[]) {
  const s = t.findIndex(x => kw(x, 'SELECT'))
  if (s < 0) return null
  let d = 0, f = t.length
  for (let k = s + 1; k < t.length; k++) {
    if (t[k].t === 'lp') d++
    else if (t[k].t === 'rp') d--
    else if (d === 0 && kw(t[k], 'FROM')) { f = k; break }
  }
  let from = s + 1
  while (kw(t[from], 'DISTINCT', 'TOP', 'ALL') || t[from]?.t === 'num') from++ // ponytail: TOP (n) con paréntesis no se salta
  return { items: splitComma(t.slice(from, f)), tail: t.slice(f) }
}

/** Columnas de un SELECT ... INTO #tmp: nombre = alias o última parte; tipo tomado de la tabla de origen cuando es una columna directa. */
function intoTable(x: Locals['intos'][number], cat: Catalog): Table {
  const refs = inScope(x.tail, cat)
  const cols: Col[] = []
  const src = (q: string | null, n: string) => (q ? refs.filter(r => eq(r.alias ?? r.table.name, q)) : refs).flatMap(r => r.table.cols).find(c => eq(c.name, n))
  for (const g of x.items) {
    const last = g[g.length - 1]
    if (last?.t === 'star') {
      const q = g.length === 3 && isId(g[0]) ? unq(g[0]) : null
      for (const r of refs) if (!q || eq(r.alias ?? r.table.name, q)) cols.push(...r.table.cols)
    } else if (isId(last)) {
      const pv = g[g.length - 2]
      const core = kw(pv, 'AS') ? g.slice(0, -2) : pv && ['word', 'ident', 'rp', 'num', 'str', 'var'].includes(pv.t) ? g.slice(0, -1) : g // quita el alias
      const direct = core.length === 1 || (core.length === 3 && core[1].t === 'dot')
      const c = direct && isId(core[core.length - 1]) ? src(core.length === 3 ? unq(core[0]) : null, unq(core[core.length - 1])) : undefined
      cols.push({ name: unq(last), type: c?.type ?? '', nullable: c?.nullable ?? true, pk: false })
    }
  }
  if (x.names) x.names.forEach((n, i) => { if (cols[i]) cols[i] = { ...cols[i], name: n } })
  return { schema: '', name: x.name, kind: x.cursor ? 'Cursor' : x.name.startsWith('#') ? 'TempTable' : 'Derived', cols }
}

const withLocals = (cat: Catalog, loc: Locals): Catalog => {
  // en orden: un CTE puede leer de otro anterior o de una #temp
  const out = { ...cat, tables: [...cat.tables, ...loc.tables] }
  for (const x of loc.intos) if (!out.tables.some(t => eq(t.name, x.name))) out.tables.push(intoTable(x, out))
  return out
}

// ---------- tablas en alcance ----------

interface Ref { table: Table; alias: string | null }

function readTableRef(t: Tok[], i: number) {
  const name = readName(t, i)
  if (!name) return null
  let idx = name.next
  if (kw(t[idx], 'AS')) idx++
  const aliasIdx = isId(t[idx]) ? idx : -1
  return { name, aliasIdx, alias: aliasIdx >= 0 ? unq(t[aliasIdx]) : null, next: aliasIdx >= 0 ? idx + 1 : idx }
}

/** tablas de FROM/JOIN/UPDATE/INTO del statement, con su alias */
function inScope(stmt: Tok[], cat: Catalog): Ref[] {
  const out: Ref[] = []
  for (let i = 0; i < stmt.length; i++) {
    if (!kw(stmt[i], ...TABLE_CLAUSE)) continue
    let j = i + 1
    for (;;) {
      // tabla derivada: FROM (SELECT ...) [AS] alias
      if (stmt[j]?.t === 'lp' && kw(stmt[j + 1], 'SELECT')) {
        const e = extractParen(stmt, j)
        let k = e.after
        if (kw(stmt[k], 'AS')) k++
        const sp = selectParts(e.inner)
        if (sp && isId(stmt[k])) out.push({ table: intoTable({ name: unq(stmt[k]), ...sp }, cat), alias: unq(stmt[k]) })
        if (kw(stmt[i], 'FROM') && stmt[k + 1]?.t === 'comma') { j = k + 2; continue }
        break
      }
      const r = readTableRef(stmt, j)
      if (!r) break
      const table = findTable(cat, r.name.parts)
      if (table) out.push({ table, alias: r.alias })
      if (kw(stmt[i], 'FROM') && stmt[r.next]?.t === 'comma') { j = r.next + 1; continue } // FROM a, b
      break
    }
  }
  return out
}

// ---------- alias corto estilo SSMS: CatClientes → cc ----------

export function aliasFor(tableName: string): string {
  const split = (s: string) => s.match(/[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g) ?? []
  const words = tableName.split('_').filter(Boolean).flatMap(split).filter(Boolean)
  const reserved = (s: string) => RESERVED.has(s.toUpperCase())
  if (words.length > 1) {
    const initials = words.map(w => w[0].toLowerCase()).join('')
    if (!reserved(initials)) return initials
    const last = words[words.length - 1]
    for (let len = 2; len <= last.length; len++) {
      const ext = words.slice(0, -1).map(w => w[0].toLowerCase()).join('') + last.slice(0, len).toLowerCase()
      if (!reserved(ext)) return ext
    }
    return initials + '1'
  }
  const word = words.length === 1 ? words[0] : tableName
  for (let len = Math.min(2, word.length); len <= word.length; len++) {
    const cand = word.slice(0, len).toLowerCase()
    if (!reserved(cand)) return cand
  }
  return word.toLowerCase() + '1'
}

// ---------- items ----------

const UNQUOTED = new Set(['int', 'bigint', 'smallint', 'tinyint', 'bit', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney'])
// numéricos: tabstop con 0 ya seleccionado; el resto va entre comillas con el cursor adentro
const ph = (type: string, n: number) => (UNQUOTED.has(type.split('(')[0].toLowerCase()) ? `\${${n}:0}` : `'\${${n}}'`)
const STRING_TYPES = new Set(['char', 'varchar', 'nchar', 'nvarchar', 'text', 'ntext'])
const isStringType = (type: string) => STRING_TYPES.has(type.split('(')[0].toLowerCase())

const tableText = (t: Table) => (!t.schema || eq(t.schema, 'dbo') ? qn(t.name) : `${qn(t.schema)}.${qn(t.name)}`)
const routineText = (r: Routine) => (eq(r.schema, 'dbo') ? qn(r.name) : `${qn(r.schema)}.${qn(r.name)}`)
const routineLabel = (r: Routine) => `${r.schema}.${r.name}`

function tableItems(cat: Catalog, alias: boolean, nameOnly = false): Item[] {
  const items: Item[] = cat.tables.filter(t => t.kind !== 'Cursor').map(t => {
    const text = nameOnly ? qn(t.name) : tableText(t)
    return {
      label: t.schema ? `${t.schema}.${t.name}` : t.name,
      kind: t.kind === 'View' ? 'view' : 'table',
      detail: t.kind,
      insert: alias ? `${text} ${aliasFor(t.name)}` : text,
    }
  })
  if (!nameOnly) items.push(...cat.databases.map((d): Item => ({ label: d, kind: 'database', detail: 'Base de datos', insert: `${qn(d)}..` })))
  return items
}

const procItems = (cat: Catalog): Item[] =>
  cat.routines.filter(r => r.kind === 'Procedure').map(r => ({ label: routineLabel(r), kind: 'procedure', detail: 'Procedure', insert: routineText(r) }))

const colItems = (t: Table): Item[] => t.cols.map(c => ({ label: c.name, kind: 'column', detail: c.type, insert: qn(c.name) === c.name ? undefined : qn(c.name) }))

function columnItems(refs: Ref[], clause?: string): Item[] {
  const items: Item[] = []
  const seen = new Set<string>()
  const add = (i: Item) => {
    const k = i.label + '\0' + (i.insert ?? '')
    if (!seen.has(k)) { seen.add(k); items.push(i) }
  }
  // sin tablas resueltas no hay columnas con sentido (volcar todo el esquema sería ruido)
  const qualify = refs.length > 1 // con JOIN, una columna sin calificar puede ser ambigua
  for (const r of refs) {
    for (const c of r.table.cols) {
      const q = qualify ? `${qn(r.alias ?? r.table.name)}.${qn(c.name)}` : qn(c.name)
      const detail = `${r.table.name} · ${c.type}`
      // en SET la columna expande a "col = valor"
      add({ label: c.name, kind: 'column', detail, insert: clause === 'SET' ? `${q} = ${ph(c.type, 1)}` : qualify || q !== c.name ? q : undefined })
      if (clause === 'WHERE' || clause === 'ON' || clause === 'HAVING') {
        add({ label: `${c.name} = ...`, kind: 'column', detail, insert: `${q} = ${ph(c.type, 1)}` })
        if (c.nullable) add({ label: `${c.name} IS NULL`, kind: 'column', detail, insert: `${q} IS NULL` })
        if (isStringType(c.type)) add({ label: `${c.name} LIKE '%...%'`, kind: 'column', detail, insert: `${q} LIKE '%\${1}%'` })
      }
    }
  }
  keywordsFor(clause).forEach(k => add({ label: k, kind: 'keyword' }))
  return items
}

const keywordItems = (): Item[] => KEYWORDS.map(k => ({ label: k, kind: 'keyword' }))

function genericItems(cat: Catalog): Item[] {
  return [
    ...tableItems(cat, false),
    ...keywordItems(),
    ...cat.routines.map((r): Item => ({ label: routineLabel(r), kind: r.kind === 'Function' ? 'function' : 'procedure', detail: r.kind, insert: routineText(r) })),
  ]
}

// ---------- snippets ----------

const COLS_PER_LINE = 7
const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

function insertSnippet(t: Table): Item {
  const cols = chunk(t.cols.map(c => esc(qn(c.name))), COLS_PER_LINE).map(r => r.join(', '))
  const vals = chunk(t.cols.map((c, i) => ph(c.type, i + 1)), COLS_PER_LINE).map(r => r.join(', '))
  return { label: `(columnas) VALUES (...) — ${t.name}`, kind: 'snippet', detail: t.name, insert: `(${cols.join(',\n    ')})\nVALUES (${vals.join(',\n    ')})` }
}

const setSnippet = (t: Table): Item => ({
  label: `columna = valor, ... — ${t.name}`, kind: 'snippet', detail: t.name,
  insert: t.cols.map((c, i) => `${esc(qn(c.name))} = ${ph(c.type, i + 1)}`).join(',\n    '),
})

// los OUTPUT van como "@p = @p OUTPUT" contra una variable local del mismo nombre, que se declara antes del EXEC
function execSnippet(r: Routine, execAt: number): Item {
  const ins = r.params.filter(p => !p.out), outs = r.params.filter(p => p.out)
  let n = 1
  const lines = [...ins.map(p => `${p.name} = \${${n++}:${UNQUOTED.has(p.type.split('(')[0].toLowerCase()) ? '0' : "''"}}`), ...outs.map(p => `${p.name} = ${p.name} OUTPUT`)]
  return {
    label: `@parámetro = valor, ... — ${r.name}`, kind: 'snippet', detail: r.name, insert: lines.join(',\n    '),
    leading: outs.length ? `DECLARE ${outs.map(p => `${p.name} ${p.type}`).join(', ')}\n\n` : undefined, leadingAt: execAt,
  }
}

function execParamItems(r: Routine): Item[] {
  return r.params.map(p => ({
    label: p.name, kind: 'column', detail: p.type,
    insert: p.out ? `${p.name} = ${p.name} OUTPUT` : `${p.name} = ${ph(p.type, 1)}`,
  }))
}

function selectStarSnippet(refs: Ref[]): Item {
  const qualify = refs.length > 1
  const cols = refs.flatMap(r => r.table.cols.map(c => (qualify ? `${esc(qn(r.alias ?? r.table.name))}.${esc(qn(c.name))}` : esc(qn(c.name)))))
  return { label: '* (expandir columnas)', kind: 'snippet', insert: cols.join(',\n    ') }
}

const aliasStarSnippet = (r: Ref): Item => ({
  label: `${r.alias ?? r.table.name}.* (expandir columnas)`, kind: 'snippet',
  insert: r.table.cols.map(c => `${esc(qn(r.alias ?? r.table.name))}.${esc(qn(c.name))}`).join(',\n    '),
})

// ---------- referencias a otras bases ----------

/** sig termina en "otraBase.." o "otraBase.esquema." */
function dbRefOf(sig: Tok[]): { db: string; schema: string } | null {
  const n = sig.length
  if (n >= 3 && sig[n - 1].t === 'dot' && sig[n - 2].t === 'dot' && isId(sig[n - 3])) return { db: unq(sig[n - 3]), schema: 'dbo' }
  if (n >= 4 && sig[n - 1].t === 'dot' && isId(sig[n - 2]) && sig[n - 3].t === 'dot' && isId(sig[n - 4])) return { db: unq(sig[n - 4]), schema: unq(sig[n - 2]) }
  return null
}

/** Base y esquema si el cursor está justo tras "otraBase.." / "otraBase.esquema." en una cláusula de tabla. */
export function detectDbRef(sql: string, cursor: number) {
  const toks = lex(sql)
  let off = cursor
  while (off > 0 && isWordChar(sql.charCodeAt(off - 1))) off--
  const { start } = bounds(toks, off)
  const sig = toks.filter(t => t.s >= start && t.s < off)
  const clause = sig[lastIdx(sig, t => t.t === 'word' && CLAUSE.has(t.u))]
  return clause && TABLE_CLAUSE.has(clause.u) ? dbRefOf(sig) : null
}

/** Bases referenciadas con "base..tabla" o "base.esquema.tabla" en cualquier parte del texto. */
export function crossDbNames(sql: string): string[] {
  const toks = lex(sql)
  const out = new Set<string>()
  for (let i = 0; i < toks.length; i++) {
    if (!isId(toks[i]) || toks[i - 1]?.t === 'dot') continue
    const n = readName(toks, i)
    if (n && n.parts.length >= 3 && n.parts[0]) out.add(n.parts[0])
  }
  return [...out]
}

// ---------- autocompletado ----------

function variableItems(loc: Locals): Item[] {
  const seen = new Set<string>()
  const items: Item[] = []
  for (const v of loc.vars) if (!seen.has(v.name.toLowerCase())) { seen.add(v.name.toLowerCase()); items.push({ label: v.name, kind: 'column', detail: v.type }) }
  for (const t of loc.tables) if (t.name.startsWith('@') && !seen.has(t.name.toLowerCase())) { seen.add(t.name.toLowerCase()); items.push({ label: t.name, kind: 'column', detail: 'table' }) }
  return items
}

/** quietGeneric: sin contexto reconocido no ofrece la lista genérica (para cuando solo se tecleó un espacio). */
export function complete(sql: string, cursor: number, base: Catalog, opts: { quietGeneric?: boolean } = {}): Item[] {
  const toks = lex(sql)
  const loc = collectLocals(toks)
  const cat = withLocals(base, loc)

  // "@" o "@parcial": variables y parámetros declarados en el script
  if (/@@?\w*$/.test(sql.slice(0, cursor))) return variableItems(loc)

  // la palabra a medio escribir no cuenta para el contexto: se razona como si el cursor estuviera donde empieza
  let off = cursor
  while (off > 0 && isWordChar(sql.charCodeAt(off - 1))) off--

  const { start, end } = bounds(toks, off)
  const sig = toks.filter(t => t.s >= start && t.s < off)
  const stmt = toks.filter(t => t.s >= start && t.s < end)
  const refs = inScope(stmt, cat)
  const n = sig.length
  const last = sig[n - 1]
  const clauseIdx = lastIdx(sig, t => t.t === 'word' && CLAUSE.has(t.u))
  const clause = clauseIdx >= 0 ? sig[clauseIdx].u : undefined
  // GROUP BY y ORDER BY terminan igual (BY): se busca cuál de las dos lo abrió
  const effective = clause === 'BY' ? sig[lastIdx(sig, t => kw(t, 'ORDER', 'GROUP'))]?.u ?? 'BY' : clause
  const isDelete = kw(stmt[0], 'DELETE')
  const aliasOk = (clause === 'FROM' || clause === 'JOIN') && !isDelete

  if (kw(last, 'USE')) return cat.databases.map(d => ({ label: d, kind: 'database', insert: qn(d) }))

  // DELETE / INSERT / TRUNCATE todavía sin su segunda palabra: solo esa keyword
  if (kw(last, 'DELETE')) return [{ label: 'FROM', kind: 'keyword' }]
  if (kw(last, 'INSERT')) return [{ label: 'INTO', kind: 'keyword' }]
  if (kw(last, 'TRUNCATE')) return [{ label: 'TABLE', kind: 'keyword' }]
  if (kw(last, 'TABLE') && kw(sig[n - 2], 'TRUNCATE')) return tableItems(cat, false)

  // "otraBase.." / "otraBase.esquema.": el llamador ya cargó el catálogo de esa base y lo filtró por esquema
  if (clause && TABLE_CLAUSE.has(clause) && dbRefOf(sig)) return tableItems(cat, aliasOk, true)

  // "alias." → columnas de esa tabla
  if (last?.t === 'dot' && isId(sig[n - 2])) {
    const q = unq(sig[n - 2])
    const ref = refs.find(r => eq(r.alias ?? r.table.name, q))
    if (ref) return colItems(ref.table)
    // "esquema." en una cláusula de tabla → tablas de ese esquema
    if (clause && TABLE_CLAUSE.has(clause)) {
      const inSchema = cat.tables.filter(t => eq(t.schema, q))
      if (inSchema.length) return tableItems({ ...cat, tables: inSchema }, aliasOk, true)
    }
    // pseudo-tablas de OUTPUT
    if ((eq(q, 'INSERTED') || eq(q, 'DELETED')) && refs.length) return colItems(refs[0].table)
    return columnItems(refs, effective)
  }

  // "INSERT INTO tabla (|" → columnas de esa tabla
  const op = openParen(sig)
  if (op > 0) {
    const nm = nameEndingAt(sig, op - 1)
    if (nm && kw(sig[nm.first - 1], 'INTO') && kw(sig[nm.first - 2], 'INSERT')) {
      const t = findTable(cat, nm.parts)
      if (t) return colItems(t)
    }
  }

  // "INSERT INTO tabla" con el nombre ya completo → (columnas) VALUES (...)
  {
    const i = lastIdx(sig, t => kw(t, 'INTO'))
    if (i > 0 && kw(sig[i - 1], 'INSERT')) {
      const nm = readName(sig, i + 1)
      if (nm && nm.next === n) {
        const t = findTable(cat, nm.parts)
        if (t) return [insertSnippet(t)]
      }
    }
  }

  // "UPDATE tabla [alias] SET" → col = valor, ...
  if (kw(last, 'SET')) {
    const i = lastIdx(sig, t => kw(t, 'UPDATE'))
    if (i >= 0) {
      const r = readTableRef(sig, i + 1)
      const t = r && r.next === n - 1 ? findTable(cat, r.name.parts) : undefined
      if (t) return [setSnippet(t), ...t.cols.map((c): Item => ({ label: c.name, kind: 'column', detail: c.type, insert: `${qn(c.name)} = ${ph(c.type, 1)}` }))]
    }
  }

  // "EXEC proc" con el nombre completo → @param = valor, ...
  {
    const i = lastIdx(sig, t => kw(t, ...EXEC_CLAUSE))
    if (i >= 0) {
      const nm = readName(sig, i + 1)
      if (nm && nm.next === n) {
        const r = findRoutine(cat, nm.parts, 'Procedure')
        if (r && r.params.length) return [execSnippet(r, sig[i].s), ...execParamItems(r)]
      }
    }
  }

  // "Funcion(" recién abierto → sus parámetros en orden (se llama por posición, sin "nombre = valor")
  if (last?.t === 'lp' && n >= 2) {
    const nm = nameEndingAt(sig, n - 2)
    const r = nm && !kw(sig[nm.first - 1], 'FROM', 'JOIN') ? findRoutine(cat, nm.parts, 'Function') : undefined
    if (r && r.params.length) {
      const close = sql[cursor] === ')' ? '' : ')' // el editor ya pudo haber cerrado el paréntesis
      return [{ label: `${r.name}(${r.params.map(p => p.name).join(', ')})`, kind: 'snippet', detail: r.name, insert: r.params.map((p, i) => ph(p.type, i + 1)).join(', ') + close }]
    }
  }

  // "alias.*" → columnas de esa tabla
  if (last?.t === 'star' && sig[n - 2]?.t === 'dot' && isId(sig[n - 3])) {
    const q = unq(sig[n - 3])
    const ref = refs.find(r => eq(r.alias ?? r.table.name, q))
    if (ref) return [aliasStarSnippet(ref)]
  }

  // "SELECT *" (con DISTINCT / TOP n) → columnas de las tablas del FROM
  if (refs.length && last?.t === 'star') {
    let ok = false
    for (let i = n - 2; i >= 0; i--) {
      if (kw(sig[i], 'SELECT')) { ok = true; break }
      if (kw(sig[i], 'DISTINCT', 'TOP', 'PERCENT') || sig[i].t === 'num') continue
      break
    }
    if (ok) return [selectStarSnippet(refs)]
  }

  if (clause && EXEC_CLAUSE.has(clause)) return procItems(cat)

  // "FROM tabla [alias]" / "JOIN tabla [alias]" ya completos → lo que sigue (JOIN/WHERE..., o ON tras JOIN)
  {
    const ai = lastIdx(sig, t => kw(t, 'FROM', 'JOIN'))
    if (ai >= 0) {
      const r = readTableRef(sig, ai + 1)
      if (r && r.next === n && findTable(cat, r.name.parts)) {
        if (kw(sig[ai], 'JOIN')) return [{ label: 'ON', kind: 'keyword' }]
        const next = ['JOIN', 'INNER JOIN', 'LEFT JOIN', 'WHERE']
        if (!isDelete) next.push('GROUP BY', 'ORDER BY')
        return next.map(label => ({ label, kind: 'keyword' }))
      }
    }
  }

  if (clause && TABLE_CLAUSE.has(clause)) return tableItems(cat, aliasOk)
  if (clause && COLUMN_CLAUSE.has(clause)) return columnItems(refs, effective)
  return opts.quietGeneric ? [] : genericItems(cat)
}

// ---------- hover ----------

export interface Hover {
  s: number; e: number // rango del token bajo el cursor
  kind: 'table' | 'column' | 'routine' | 'param' | 'variable' | 'missing'
  name: string // texto del token sin corchetes
  qualifier?: string // "alias" de "alias.columna", tal como está escrito
  full?: string // 'missing': nombre de la tabla como está escrito (esquema.tabla)
  table?: Table; col?: Col; routine?: Routine; param?: Param
}

/** ¿`name` es un alias declarado en un FROM/JOIN del statement? (UPDATE alias SET ... FROM tabla alias) */
function usedAsAlias(stmt: Tok[], name: string) {
  return stmt.some((t, i) => kw(t, 'FROM', 'JOIN') && (() => { const r = readTableRef(stmt, i + 1); return !!r?.alias && eq(r.alias, name) })())
}

/**
 * ¿Este FROM va seguido de algo que no es una tabla? FETCH [NEXT…] FROM cursor · REVOKE/DENY … FROM usuario · RESTORE … FROM DISK/URL.
 * Se mira hacia atrás en el script entero (las sentencias se cortan en SELECT/INSERT/…, y un REVOKE SELECT quedaría fuera de la suya).
 */
function notTableFrom(all: Tok[], from: Tok | undefined): boolean {
  const at = from ? all.findIndex(t => t.s === from.s) : -1
  if (at < 0 || !kw(all[at], 'FROM')) return false
  for (let k = at - 1, n = 0; k >= 0 && n < 30; k--, n++) {
    const t = all[k]
    if (t.t === 'semi' || t.t === 'go' || kw(t, 'FROM')) break // otra sentencia (o el FROM de la anterior): ahí termina lo que podría explicar este FROM
    if (kw(t, 'FETCH')) return n < 4
    if (kw(t, 'REVOKE', 'DENY', 'RESTORE')) return true
  }
  return false
}

const LEGACY_SYS = /^sys(objects|columns|indexes|indexkeys|keys|users|databases|comments|types|depends|constraints|foreignkeys|files|filegroups|servers|processes|logins|usertypes|references|properties|cursors|languages|messages|configures|altfiles|charsets|collations|perfinfo|protects|memberships|fulltextcatalogs)$/i

/** ¿el nombre tras FROM/JOIN/UPDATE (o INSERT INTO) debería ser una tabla de esta base? Excluye bases ajenas, #temporales, @variables, funciones de tabla (el UPDATE de un alias se descarta en quien llama) y TRIM(x FROM y). */
function missingCandidate(stmt: Tok[], i: number, nm: { parts: string[]; next: number }, all: Tok[] = stmt) {
  if (notTableFrom(all, stmt[i])) return false
  // el catálogo solo trae objetos de usuario: sys.*, INFORMATION_SCHEMA.* y las vistas heredadas (sysobjects…) existen siempre
  if (nm.parts.length === 2 && /^(sys|information_schema)$/i.test(nm.parts[0])) return false
  if (nm.parts.length === 1 && LEGACY_SYS.test(nm.parts[0])) return false
  if (nm.parts.length > 2 || /^[#@]/.test(nm.parts[nm.parts.length - 1]) || (stmt[nm.next]?.t === 'lp' && !kw(stmt[i], 'INTO'))) return false
  if (kw(stmt[i], 'INTO') && !kw(stmt[i - 1], 'INSERT')) return false // SELECT ... INTO crea la tabla
  let depth = 0
  for (let k = i - 1; k >= 0; k--) { // paréntesis que envuelve al FROM: TRIM(... FROM ...)
    if (stmt[k].t === 'rp') depth++
    else if (stmt[k].t === 'lp' && depth-- === 0) return !kw(stmt[k - 1], 'TRIM')
  }
  return true
}

/** Nombre con puntos bajo el cursor (`[base].esquema.objeto`), sin corchetes; null si el cursor no está sobre un identificador. */
export function nameAt(sql: string, off: number): string[] | null {
  const toks = lex(sql)
  let i = toks.findIndex(t => isId(t) && off >= t.s && off <= t.e)
  if (i < 0) return null
  while (toks[i - 1]?.t === 'dot' && isId(toks[i - 2])) i -= 2
  const parts = [unq(toks[i])]
  while (toks[i + 1]?.t === 'dot' && isId(toks[i + 2])) { i += 2; parts.push(unq(toks[i])) }
  return parts
}

/** Nombres de tabla de FROM/JOIN/UPDATE/INSERT INTO que no existen en el catálogo (mismas reglas que el tooltip «No existe»). */
export function missingTables(sql: string, base: Catalog): { s: number; e: number; full: string }[] {
  if (!base.tables.length) return []
  const toks = lex(sql), out: { s: number; e: number; full: string }[] = []
  for (let i = 0; i < toks.length; i++) {
    if (!kw(toks[i], ...TABLE_CLAUSE)) continue
    for (let j = i + 1; ;) {
      const r = readTableRef(toks, j)
      if (!r) break
      if (!findTable(base, r.name.parts)) { // posible: se confirma con las mismas reglas del tooltip (locales, alias, TRIM, etc.)
        const last = toks[r.name.at[r.name.at.length - 1]]
        const h = hover(sql, last.s, base)
        if (h?.kind === 'missing') out.push({ s: h.s, e: h.e, full: h.full ?? h.name })
      }
      if (kw(toks[i], 'FROM') && toks[r.next]?.t === 'comma') { j = r.next + 1; continue }
      break
    }
  }
  return out
}


// ---------- reglas del linter que usan el catálogo ----------

/** Hallazgo de una regla que necesita el catálogo; lint.ts lo convierte en diagnóstico (nivel, texto y arreglo). */
export interface Issue { rule: string; s: number; e: number; detail: string; fix?: { title: string; text: string } }

const dist = (a: string, b: string) => { // distancia de Levenshtein
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
/** El nombre más parecido (para «¿quisiste decir…?»), o '' si ninguno se parece lo bastante. */
const closest = (name: string, options: string[]) => {
  let best = '', bd = Infinity
  for (const o of options) { const d = dist(name.toLowerCase(), o.toLowerCase()); if (d < bd) { bd = d; best = o } }
  return bd <= Math.max(1, Math.floor(name.length / 4)) && bd < name.length ? best : ''
}

const realTable = (t: Table) => (t.kind === 'Table' || t.kind === 'View') && t.cols.length > 0
const STRING_TYPE = /^(n?var)?char\b/i
const NUMERIC_TYPE = /^(tinyint|smallint|int|bigint|decimal|numeric|float|real|money|smallmoney)\b/i
const EXEC_END = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'EXEC', 'EXECUTE', 'DECLARE', 'SET', 'IF', 'WHILE', 'BEGIN', 'END', 'PRINT', 'RETURN', 'WITH', 'USE', 'ELSE', 'MERGE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE'])

/**
 * Hallazgos que necesitan el catálogo de la base:
 * - columna-inexistente: `alias.columna` que no está en la tabla, y columnas de un INSERT que no existen (con «¿quisiste decir…?»).
 * - insert-columnas: INSERT cuyo número de columnas no coincide con el de valores o con las del SELECT (también sin lista de columnas).
 * - exec-parametro: EXEC con un parámetro que el procedimiento no tiene, o con más argumentos que parámetros.
 * - conversion-implicita: columna de texto comparada con un número o con N'…' (se convierte la columna y se pierde el índice).
 */
export function catalogIssues(sql: string, base: Catalog): Issue[] {
  if (!base.tables.length && !base.routines.length) return []
  const toks = lex(sql)
  const loc = collectLocals(toks)
  const cat = withLocals(base, loc)
  const out: Issue[] = []
  const eqTok = (t: Tok | undefined, c: string) => t?.t === 'op' && t.text === c

  // --- por sentencia: columnas con alias y conversiones implícitas ---
  const cuts = cutsOf(toks)
  for (let c = 0, idx = 0; c < cuts.length; c++) {
    const a = cuts[c], b = cuts[c + 1] ?? Infinity
    while (idx < toks.length && toks[idx].s < a) idx++
    let end = idx
    while (end < toks.length && toks[end].s < b) end++
    const stmt = toks.slice(idx, end)
    if (!stmt.length) continue
    let refs: Ref[] | null = null
    const scope = () => (refs ??= inScope(stmt, cat))
    const named = (q: string) => scope().filter(r => eq(r.alias ?? r.table.name, q))

    for (let k = 0; k < stmt.length; k++) {
      // alias.columna
      if (isId(stmt[k]) && stmt[k + 1]?.t === 'dot' && isId(stmt[k + 2]) && stmt[k - 1]?.t !== 'dot' && stmt[k + 3]?.t !== 'dot' && stmt[k + 3]?.t !== 'lp') {
        const q = unq(stmt[k]), cn = unq(stmt[k + 2])
        if (!eq(q, 'INSERTED') && !eq(q, 'DELETED')) {
          const cands = named(q)
          // el alias puede repetirse en subconsultas distintas: solo se avisa si ninguna de las tablas candidatas tiene la columna
          if (cands.length && cands.every(r => realTable(r.table)) && !cands.some(r => r.table.cols.some(x => eq(x.name, cn)))) {
            const sug = closest(cn, cands.flatMap(r => r.table.cols.map(x => x.name)))
            const t0 = cands[0].table
            out.push({ rule: 'columna-inexistente', s: stmt[k + 2].s, e: stmt[k + 2].e, detail: `«${cn}» no existe en ${t0.schema ? t0.schema + '.' : ''}${t0.name}${sug ? `. ¿Quisiste decir «${sug}»?` : ''}`, fix: sug ? { title: `Cambiar a ${sug}`, text: sug } : undefined })
          }
        }
      }
      // columna <op> literal/variable, o al revés
      if (stmt[k].t === 'op' && ['=', '<', '>', '!'].includes(stmt[k].text) && !(stmt[k - 1]?.t === 'op' && ['=', '<', '>', '!'].includes(stmt[k - 1].text))) {
        let m = k
        while (stmt[m + 1]?.t === 'op' && ['=', '<', '>'].includes(stmt[m + 1].text) && stmt[m + 1].s === stmt[m].e) m++
        const colAt = (end: number): { cols: Col[]; s: number } | null => { // columna que termina en stmt[end]: «col» o «q.col»
          if (!isId(stmt[end])) return null
          const hasQ = stmt[end - 1]?.t === 'dot' && isId(stmt[end - 2]) && stmt[end - 3]?.t !== 'dot'
          const from = hasQ ? end - 2 : end
          const cn = unq(stmt[end])
          const tabs = (hasQ ? named(unq(stmt[end - 2])) : scope()).filter(r => realTable(r.table))
          const found = tabs.map(r => r.table.cols.find(x => eq(x.name, cn))).filter((x): x is Col => !!x)
          return found.length && (hasQ || found.length === 1) ? { cols: found, s: stmt[from].s } : null
        }
        const lit = (i: number): { kind: 'num' | 'nstr' | 'ntype'; e: number } | null => {
          let j = i
          if (eqTok(stmt[j], '-')) j++
          const x = stmt[j]
          if (x?.t === 'num') return { kind: 'num', e: x.e }
          if (x && kw(x, 'N') && stmt[j + 1]?.t === 'str' && stmt[j + 1].s === x.e) return { kind: 'nstr', e: stmt[j + 1].e }
          if (x?.t === 'var') {
            const ty = loc.vars.find(v => eq(v.name, x.text))?.type ?? ''
            if (NUMERIC_TYPE.test(ty)) return { kind: 'num', e: x.e }
            if (/^n(var)?char\b/i.test(ty)) return { kind: 'nstr', e: x.e }
          }
          return null
        }
        const check = (col: { cols: Col[]; s: number } | null, l: { kind: string; e: number } | null, s: number, e: number) => {
          if (!col || !l) return
          const ty = col.cols[0].type
          if (l.kind === 'num' && STRING_TYPE.test(ty) || l.kind === 'nstr' && /^(var)?char\b/i.test(ty) && !/^nchar|^nvarchar/i.test(ty)) {
            const why = l.kind === 'num' ? `la columna (${ty}) se convierte a número` : `la columna (${ty}) se convierte a nvarchar`
            out.push({ rule: 'conversion-implicita', s, e, detail: `${why}: se pierde el índice y puede fallar con valores no numéricos` })
          }
        }
        const right = lit(m + 1)
        if (right) check(colAt(k - 1), right, colAt(k - 1)?.s ?? stmt[k].s, right.e)
        // literal <op> columna
        const l = stmt[k - 1]
        if (l && (l.t === 'num' || l.t === 'str' || l.t === 'var')) {
          const lcol = colAt(m + 1 < stmt.length ? (isId(stmt[m + 1]) && stmt[m + 2]?.t === 'dot' && isId(stmt[m + 3]) ? m + 3 : m + 1) : m + 1)
          const lk = l.t === 'str' ? (stmt[k - 2] && kw(stmt[k - 2], 'N') && stmt[k - 2].e === l.s ? 'nstr' : null) : l.t === 'num' ? 'num' : lit(k - 1)?.kind ?? null
          if (lk && lcol) check(lcol, { kind: lk, e: l.e }, l.s, stmt[m + 1].e)
        }
      }
    }
  }

  // --- INSERT: columnas inexistentes y número de columnas / valores ---
  for (let i = 0; i < toks.length; i++) {
    if (!kw(toks[i], 'INSERT') || kw(toks[i - 1], 'ON', 'FOR', 'AFTER', 'OF') || toks[i - 1]?.t === 'comma') continue
    let j = i + 1
    if (kw(toks[j], 'INTO')) j++
    const nm = readName(toks, j)
    if (!nm || kw(toks[j], 'AS')) continue
    const table = findTable(cat, nm.parts)
    let k = nm.next
    if (kw(toks[k], 'WITH') && toks[k + 1]?.t === 'lp') k = extractParen(toks, k + 1).after
    let names: Tok[] | null = null
    if (toks[k]?.t === 'lp' && !kw(toks[k + 1], 'SELECT')) {
      const e = extractParen(toks, k)
      names = splitComma(e.inner).map(g => g[g.length - 1]).filter(Boolean)
      k = e.after
    }
    const known = table && realTable(table) ? table : undefined
    if (names && known) {
      for (const n of names) {
        if (!isId(n) || known.cols.some(x => eq(x.name, unq(n)))) continue
        const sug = closest(unq(n), known.cols.map(x => x.name))
        out.push({ rule: 'columna-inexistente', s: n.s, e: n.e, detail: `«${unq(n)}» no existe en ${known.schema ? known.schema + '.' : ''}${known.name}${sug ? `. ¿Quisiste decir «${sug}»?` : ''}`, fix: sug ? { title: `Cambiar a ${sug}`, text: sug } : undefined })
      }
    }
    // cuántas columnas se esperan: las de la lista o, sin lista, las de la tabla que se pueden insertar
    const expected = names ? names.length : known ? known.cols.filter(x => !x.identity && !x.computed && !/^(timestamp|rowversion)\b/i.test(x.type)).length : -1
    if (expected < 0) continue
    const lead = names ? 'La lista tiene' : `${known!.schema ? known!.schema + '.' : ''}${known!.name} tiene`
    if (kw(toks[k], 'VALUES')) {
      for (let p = k + 1; toks[p]?.t === 'lp';) {
        const e = extractParen(toks, p)
        const count = e.inner.length ? splitComma(e.inner).length : 0
        if (count !== expected) out.push({ rule: 'insert-columnas', s: toks[p].s, e: toks[e.after - 1]?.e ?? toks[p].e, detail: `${lead} ${expected} columna${expected === 1 ? '' : 's'} y estos valores son ${count}` })
        p = e.after
        if (toks[p]?.t === 'comma') p++
        else break
      }
    } else if (kw(toks[k], 'SELECT')) {
      let p = k + 1
      if (kw(toks[p], 'DISTINCT', 'ALL')) p++
      if (kw(toks[p], 'TOP')) { p++; p = toks[p]?.t === 'lp' ? extractParen(toks, p).after : p + 1; if (kw(toks[p], 'PERCENT')) p++ }
      const items: Tok[] = []
      let depth = 0, ok = true
      for (; p < toks.length; p++) {
        const x = toks[p]
        if (x.t === 'lp') depth++
        else if (x.t === 'rp') { if (--depth < 0) break }
        else if (depth === 0) {
          if (x.t === 'semi' || x.t === 'go' || kw(x, 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'EXEC', 'EXECUTE', 'DECLARE', 'SET', 'IF')) break
          if (x.t === 'star' || kw(x, 'UNION', 'INTERSECT', 'EXCEPT', 'INTO')) { ok = false; break }
        }
        items.push(x)
      }
      if (!ok || !items.length) continue
      const count = splitComma(items).length
      if (count !== expected) out.push({ rule: 'insert-columnas', s: toks[k].s, e: items[items.length - 1].e, detail: `${lead} ${expected} columna${expected === 1 ? '' : 's'} y el SELECT devuelve ${count}` })
    }
  }

  // --- EXEC proc @p = ...: parámetros que no existen / demasiados argumentos ---
  for (let i = 0; i < toks.length; i++) {
    if (!kw(toks[i], ...EXEC_CLAUSE)) continue
    const nm = readName(toks, i + 1)
    const r = nm ? findRoutine(cat, nm.parts, 'Procedure') : undefined
    if (!nm || !r) continue
    const args: Tok[] = []
    let depth = 0
    for (let p = nm.next; p < toks.length; p++) {
      const x = toks[p]
      if (x.t === 'lp') depth++
      else if (x.t === 'rp') depth--
      else if (depth === 0 && (x.t === 'semi' || x.t === 'go' || kw(x, ...EXEC_END))) break
      args.push(x)
    }
    const groups = splitComma(args).filter(g => g.length)
    let positional = 0
    for (const g of groups) {
      if (g[0].t === 'var' && eqTok(g[1], '=')) {
        if (!r.params.some(x => eq(x.name, g[0].text))) {
          const sug = closest(g[0].text, r.params.map(x => x.name))
          out.push({ rule: 'exec-parametro', s: g[0].s, e: g[0].e, detail: `${r.schema}.${r.name} no tiene el parámetro ${g[0].text}${sug ? `. ¿Quisiste decir ${sug}?` : r.params.length ? ` (tiene: ${r.params.map(x => x.name).join(', ')})` : ' (no recibe parámetros)'}`, fix: sug ? { title: `Cambiar a ${sug}`, text: sug } : undefined })
        }
      } else if (++positional > r.params.length) {
        out.push({ rule: 'exec-parametro', s: g[0].s, e: g[g.length - 1].e, detail: `${r.schema}.${r.name} recibe ${r.params.length} parámetro${r.params.length === 1 ? '' : 's'} y se pasan más` })
        break
      }
    }
  }
  return out
}

export function hover(sql: string, off: number, base: Catalog): Hover | null {
  const toks = lex(sql)
  const loc = collectLocals(toks)
  const cat = withLocals(base, loc)
  const { start, end } = bounds(toks, Math.min(off, sql.length))
  const stmt = toks.filter(t => t.s >= start && t.s < end)
  const range = (t: Tok) => ({ s: t.s, e: t.e })

  // @variable: parámetro de un EXEC, variable de tipo tabla o variable escalar declarada
  const vi = stmt.findIndex(t => t.t === 'var' && off >= t.s && off < t.e)
  if (vi >= 0) {
    const v = stmt[vi]
    for (let i = 0; i < stmt.length; i++) {
      if (!kw(stmt[i], ...EXEC_CLAUSE)) continue
      const nm = readName(stmt, i + 1)
      const r = nm ? findRoutine(cat, nm.parts, 'Procedure') : undefined
      const p = r?.params.find(x => eq(x.name, v.text))
      if (r && p) return { ...range(v), kind: 'param', name: v.text, routine: r, param: p }
    }
    const lt = cat.tables.find(t => t.name.startsWith('@') && eq(t.name, v.text))
    if (lt) return { ...range(v), kind: 'table', name: v.text, table: lt }
    const lv = loc.vars.find(x => eq(x.name, v.text))
    if (lv) return { ...range(v), kind: 'variable', name: lv.name, col: { name: lv.name, type: lv.type, nullable: true, pk: false } }
    return null
  }

  const hi = stmt.findIndex(t => isId(t) && off >= t.s && off < t.e)
  if (hi < 0) return null
  const h = stmt[hi]
  const name = unq(h)
  const same = (t: Tok | undefined) => t?.s === h.s

  // nombre de procedimiento en un EXEC
  for (let i = 0; i < stmt.length; i++) {
    if (!kw(stmt[i], ...EXEC_CLAUSE)) continue
    const nm = readName(stmt, i + 1)
    const r = nm ? findRoutine(cat, nm.parts, 'Procedure') : undefined
    if (nm && r && same(stmt[nm.at[nm.at.length - 1]])) return { ...range(h), kind: 'routine', name, routine: r }
  }

  // nombre de función llamada como expresión: [esquema.]Fn(
  for (let i = 0; i < stmt.length; i++) {
    if (!isId(stmt[i]) || stmt[i - 1]?.t === 'dot') continue
    const nm = readName(stmt, i)
    if (!nm || stmt[nm.next]?.t !== 'lp') continue
    const r = findRoutine(cat, nm.parts, 'Function')
    if (r && same(stmt[nm.at[nm.at.length - 1]])) return { ...range(h), kind: 'routine', name, routine: r }
  }

  // nombre o alias de tabla en FROM/JOIN/UPDATE/INTO
  for (let i = 0; i < stmt.length; i++) {
    if (!kw(stmt[i], ...TABLE_CLAUSE)) continue
    let j = i + 1
    for (;;) {
      const r = readTableRef(stmt, j)
      if (!r) break
      const table = findTable(cat, r.name.parts)
      if (table && (same(stmt[r.name.at[r.name.at.length - 1]]) || (r.aliasIdx >= 0 && same(stmt[r.aliasIdx])))) return { ...range(h), kind: 'table', name, table }
      // tabla que no está en el catálogo: se avisa (si el catálogo cargó, el nombre es de esta base y no es una función ni un TRIM(x FROM y))
      if (!table && cat.tables.length && same(stmt[r.name.at[r.name.at.length - 1]]) && missingCandidate(stmt, i, r.name, toks) && !usedAsAlias(stmt, name)) return { ...range(h), kind: 'missing', name, full: r.name.parts.join('.') }
      if (kw(stmt[i], 'FROM') && stmt[r.next]?.t === 'comma') { j = r.next + 1; continue }
      break
    }
  }

  const refs = inScope(stmt, cat)

  // "alias.columna"
  if (hi >= 2 && stmt[hi - 1].t === 'dot' && isId(stmt[hi - 2])) {
    const q = unq(stmt[hi - 2])
    let ref = refs.find(r => eq(r.alias ?? r.table.name, q))
    if (!ref && (eq(q, 'INSERTED') || eq(q, 'DELETED')) && refs.length) ref = refs[0]
    const col = ref?.table.cols.find(c => eq(c.name, name))
    return ref && col ? { ...range(h), kind: 'column', name, qualifier: stmt[hi - 2].text, table: ref.table, col } : null
  }

  // alias o nombre de tabla usado como calificador ("alias" de "alias.columna")
  if (stmt[hi + 1]?.t === 'dot') {
    const ref = refs.find(r => eq(r.alias ?? r.table.name, name))
    if (ref) return { ...range(h), kind: 'table', name, table: ref.table }
  }

  // columna sin calificar: solo si una única tabla del alcance la tiene (si no, sería adivinar)
  const matches = refs.filter(r => r.table.cols.some(c => eq(c.name, name)))
  if (matches.length !== 1) return null
  const col = matches[0].table.cols.find(c => eq(c.name, name))!
  return { ...range(h), kind: 'column', name, table: matches[0].table, col }
}
