// Guardas contra sentencias destructivas: antes de ejecutar se buscan DELETE, UPDATE, TRUNCATE, DROP y MERGE para pedir confirmación.
// No es un parser completo de T-SQL: recorre el texto ignorando comentarios, cadenas e identificadores entre corchetes o comillas, sigue la
// profundidad de paréntesis y corta cada sentencia donde empieza la siguiente. Puro y sin DOM: se prueba con Node.

export type Kind = 'delete' | 'update' | 'truncate' | 'drop' | 'merge'
export interface Finding {
  kind: Kind
  /** DELETE o UPDATE sin WHERE: afecta todas las filas */
  noWhere: boolean
  /** objeto afectado, tal como está escrito (best-effort) */
  target: string | null
  /** salió de dentro de EXEC('…') o sp_executesql con texto literal */
  dynamic?: boolean
  /** SELECT que cuenta las filas que tocaría (solo UPDATE/DELETE simples de una tabla, sin JOIN, TOP ni OUTPUT) */
  countSql?: string
}
export type Mode = 'all' | 'unfiltered' | 'off'

interface Tok { t: string; up: string; kind: 'w' | 'p' | 'id' | 'str' | 'sym'; s: number; e: number; v?: string } // s/e: posición en el texto; v: contenido de una cadena

function tokenize(sql: string): Tok[] {
  const out: Tok[] = []
  const n = sql.length
  let i = 0
  while (i < n) {
    const c = sql[i]
    const s0 = i
    if (/\s/.test(c)) { i++; continue }
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue }
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2 } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2 } else i++
      }
      continue
    }
    if (c === "'") { // cadena: '' es una comilla dentro
      i++
      let v = ''
      while (i < n) { if (sql[i] === "'") { if (sql[i + 1] === "'") { v += "'"; i += 2; continue } i++; break } v += sql[i]; i++ }
      out.push({ t: "''", up: "''", kind: 'str', s: s0, e: i, v })
      continue
    }
    if (c === '[' || c === '"') { // identificador entre corchetes o comillas
      const close = c === '[' ? ']' : '"'
      let j = i + 1, name = ''
      while (j < n) { if (sql[j] === close) { if (sql[j + 1] === close) { name += close; j += 2; continue } break } name += sql[j]; j++ }
      i = j + 1
      out.push({ t: name, up: name.toUpperCase(), kind: 'id', s: s0, e: i })
      continue
    }
    if (c === '(' || c === ')') { out.push({ t: c, up: c, kind: 'p', s: s0, e: i + 1 }); i++; continue }
    if (/[A-Za-z_#@]/.test(c)) {
      let j = i + 1
      while (j < n && /[\w#@$]/.test(sql[j])) j++
      const w = sql.slice(i, j)
      out.push({ t: w, up: w.toUpperCase(), kind: 'w', s: s0, e: j })
      i = j
      continue
    }
    if (/\d/.test(c)) { let j = i + 1; while (j < n && /[\w.]/.test(sql[j])) j++; out.push({ t: sql.slice(i, j), up: sql.slice(i, j), kind: 'str', s: s0, e: j }); i = j; continue }
    out.push({ t: c, up: c, kind: 'sym', s: s0, e: i + 1 })
    i++
  }
  return out
}

// donde empieza una sentencia nueva (a profundidad 0)
const STARTERS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'DROP', 'TRUNCATE', 'EXEC', 'EXECUTE', 'DECLARE', 'IF', 'WHILE', 'BEGIN', 'END', 'ELSE',
  'WITH', 'PRINT', 'RETURN', 'CREATE', 'ALTER', 'COMMIT', 'ROLLBACK', 'USE', 'GO', 'RAISERROR', 'THROW', 'GRANT', 'REVOKE', 'DENY', 'BACKUP', 'RESTORE', 'DBCC', 'OPEN', 'CLOSE', 'FETCH', 'DEALLOCATE', 'GOTO', 'WAITFOR', 'SAVE'])

/** Nombre calificado a partir de la posición `i` (a.b.c, con puntos entre partes). */
function nameAt(toks: Tok[], i: number): string | null {
  const parts: string[] = []
  while (i < toks.length && (toks[i].kind === 'w' || toks[i].kind === 'id')) {
    parts.push(toks[i].t)
    if (toks[i + 1]?.t === '.' ) i += 2
    else break
  }
  return parts.length ? parts.join('.') : null
}

const isTempTarget = (name: string | null) => !!name && /^[#@]/.test(name.split('.').pop() ?? name)

export function findDestructive(sql: string): Finding[] {
  // cada lote (separado por GO) se evalúa aparte: el CREATE/ALTER PROC de un lote no debe tapar ni contaminar a los demás
  const lotes = sql.split(/^[ \t]*GO[ \t]*\r?$/gim)
  if (lotes.length > 1) return lotes.flatMap(findDestructive)
  const toks = tokenize(sql)
  const out: Finding[] = []

  // CREATE/ALTER de procedimiento, función, trigger o vista: lo que hay dentro no se ejecuta ahora
  for (let k = 0; k < toks.length && k < 12; k++) {
    if ((toks[k].up === 'CREATE' || toks[k].up === 'ALTER') && /^(PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)$/.test(toks[k + 1]?.up ?? '')) return []
    if (toks[k].up === 'OR' && toks[k + 1]?.up === 'ALTER') continue
  }

  let depth = 0
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i]
    if (tk.kind === 'p') { depth += tk.t === '(' ? 1 : -1; if (depth < 0) depth = 0; continue }
    if (tk.kind !== 'w') continue
    const prev = toks[i - 1]?.up
    const next = toks[i + 1]

    if (tk.up === 'DELETE' || tk.up === 'UPDATE') {
      // ON DELETE CASCADE, FOR/AFTER/INSTEAD OF UPDATE, UPDATE(col) y UPDATE STATISTICS no son sentencias
      if (prev === 'ON' || prev === 'THEN' || prev === 'FOR' || prev === 'AFTER' || prev === 'OF' || prev === ',' || next?.t === '(' || (tk.up === 'UPDATE' && next?.up === 'STATISTICS')) continue
      if (depth > 0) continue
      // el objeto: UPDATE [TOP (n)] t SET… / DELETE [TOP (n)] [FROM] t …
      let j = i + 1
      if (toks[j]?.up === 'TOP') { j++; if (toks[j]?.t === '(') { let d = 0; do { if (toks[j].t === '(') d++; else if (toks[j].t === ')') d--; j++ } while (j < toks.length && d > 0) } else j++; if (toks[j]?.up === 'PERCENT') j++ }
      if (tk.up === 'DELETE' && toks[j]?.up === 'FROM') j++
      const ownFrom = tk.up === 'DELETE' && toks[j - 1]?.up === 'FROM' ? j - 1 : -1 // el FROM propio de DELETE FROM t
      const target = nameAt(toks, j)
      // hasta dónde llega la sentencia y si trae WHERE a profundidad 0
      let d = 0, where = false, seenSet = false, whereAt = -1, complex = toks[i + 1]?.up === 'TOP', cases = 0
      let m = i + 1
      for (; m < toks.length; m++) {
        const x = toks[m]
        if (x.kind === 'p') { d += x.t === '(' ? 1 : -1; continue }
        if (d > 0 || x.kind !== 'w') { if (x.t === ';' && d === 0) break; continue }
        if (x.up === 'CASE') { cases++; continue }
        if (x.up === 'ELSE' && cases > 0) continue // el END de CASE … END no es el de un BEGIN … END
        if (x.up === 'END' && cases > 0) { cases--; continue }
        if (x.up === 'WHERE' && !where) { where = true; whereAt = m }
        if ((x.up === 'FROM' && m !== ownFrom) || x.up === 'JOIN' || x.up === 'OUTPUT') complex = true
        if (tk.up === 'UPDATE' && x.up === 'SET' && !seenSet) { seenSet = true; continue }
        if (x.up === 'SET' || STARTERS.has(x.up)) {
          // FROM/JOIN dentro de la sentencia no la corta; sí una sentencia nueva (a menos que sea el INSERT/SELECT de un OUTPUT … INTO)
          if (x.up === 'INSERT' && toks[m - 1]?.up === 'OUTPUT') continue
          break
        }
      }
      if (!isTempTarget(target)) {
        const f: Finding = { kind: tk.up === 'DELETE' ? 'delete' : 'update', noWhere: !where, target }
        if (target && !complex) {
          const cond = where ? ' WHERE ' + sql.slice(toks[whereAt].e, toks[m - 1].e).trim() : ''
          f.countSql = `SELECT COUNT_BIG(*) FROM ${target.split('.').map(p => '[' + p.replace(/]/g, ']]') + ']').join('.')}${cond}`
        }
        out.push(f)
      }
      continue
    }

    if (tk.up === 'EXEC' || tk.up === 'EXECUTE') { // SQL dinámico con texto literal: EXEC('…' + '…') o sp_executesql N'…'
      let j = i + 1, text = ''
      if (toks[j]?.t === '(') { for (let d = 0; j < toks.length; j++) { if (toks[j].t === '(') d++; else if (toks[j].t === ')' && --d === 0) break; else if (d === 1 && toks[j].v !== undefined) text += toks[j].v } }
      else if (toks[j]?.up === 'SP_EXECUTESQL') { j++; if (toks[j]?.up === 'N') j++; text = toks[j]?.v ?? '' }
      if (text) for (const f of findDestructive(text)) out.push({ ...f, dynamic: true, countSql: undefined })
      continue
    }
    if (depth > 0) continue
    if (tk.up === 'TRUNCATE' && next?.up === 'TABLE') {
      const target = nameAt(toks, i + 2)
      if (!isTempTarget(target)) out.push({ kind: 'truncate', noWhere: false, target })
    } else if (tk.up === 'DROP') {
      // DROP TABLE [IF EXISTS] x; en una tabla temporal o variable no se pierde nada de la base
      let j = i + 2
      if (toks[j]?.up === 'IF' && toks[j + 1]?.up === 'EXISTS') j += 2
      const target = nameAt(toks, j)
      if (!isTempTarget(target)) out.push({ kind: 'drop', noWhere: false, target })
    } else if (tk.up === 'MERGE' && prev !== 'AS') {
      out.push({ kind: 'merge', noWhere: false, target: nameAt(toks, toks[i + 1]?.up === 'INTO' ? i + 2 : i + 1) })
    }
  }
  return out
}

/** ¿Pide confirmación según el modo? 'unfiltered' = solo lo más peligroso (sin WHERE, TRUNCATE y DROP). */
export function needsConfirmation(findings: Finding[], mode: Mode): Finding[] {
  if (mode === 'off') return []
  if (mode === 'all') return findings
  return findings.filter(f => f.noWhere || f.kind === 'truncate' || f.kind === 'drop')
}

const LABEL: Record<Kind, string> = { delete: 'DELETE', update: 'UPDATE', truncate: 'TRUNCATE TABLE', drop: 'DROP', merge: 'MERGE' }

/** Una línea por hallazgo, para el diálogo. */
export function describe(f: Finding, rows?: number | null): string {
  const on = (f.target ? ` en ${f.target}` : '') + (f.dynamic ? ' (SQL dinámico)' : '')
  const n = rows == null ? '' : ` (${rows.toLocaleString('es')} ${rows === 1 ? 'fila' : 'filas'} ahora)`
  if (f.noWhere) return `${LABEL[f.kind]} sin WHERE${on}: afecta TODAS las filas${n}`
  if (f.kind === 'truncate') return `TRUNCATE TABLE${on}: vacía la tabla sin poder deshacerse fila por fila`
  if (f.kind === 'drop') return `DROP${on}: elimina el objeto`
  return `${LABEL[f.kind]}${on}${n ? ':' + n : ''}`
}

/** ¿Alguno es de los graves (sin WHERE, TRUNCATE, DROP)? Para pintar la confirmación en rojo. */
export const severe = (fs: Finding[]) => fs.some(f => f.noWhere || f.kind === 'truncate' || f.kind === 'drop')
