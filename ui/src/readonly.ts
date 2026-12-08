// Modo solo lectura por conexión: detecta sentencias que escriben (INSERT, UPDATE, DELETE, MERGE, TRUNCATE, DDL, permisos, SELECT INTO,
// EXEC de procedimientos que no sean de consulta) para rechazarlas antes de enviarlas. Puro y sin DOM: se prueba con Node.
//
// Es una protección de la aplicación, no del servidor: un cliente distinto, o SQL que esta lectura no entienda, no queda bloqueado.
// Para un blindaje real, la conexión debe usar un usuario con solo db_datareader.
// ponytail: heurística sobre tokens; ante la duda de un EXEC de un procedimiento propio se bloquea (no se sabe qué hace).
import { lex, unq, type Tok } from './sql/lexer.ts'

export interface WriteHit { s: number; e: number; what: string }

/** Procedimientos de sistema de consulta: se pueden ejecutar en solo lectura. */
const SAFE_PROCS = new Set([
  'sp_help', 'sp_helptext', 'sp_helpindex', 'sp_helpconstraint', 'sp_columns', 'sp_tables', 'sp_stored_procedures', 'sp_who', 'sp_who2', 'sp_whoisactive',
  'sp_lock', 'sp_spaceused', 'sp_depends', 'sp_databases', 'sp_fkeys', 'sp_pkeys', 'sp_sproc_columns', 'sp_server_info', 'sp_statistics', 'sp_special_columns',
  'sp_datatype_info', 'sp_helpdb', 'sp_helpfile', 'sp_helpfilegroup', 'sp_helpuser', 'sp_helprole', 'sp_helpsrvrole', 'sp_monitor',
  'sp_describe_first_result_set', 'sp_describe_undeclared_parameters',
])
const ADMIN_WORDS = new Set(['GRANT', 'REVOKE', 'DENY', 'BACKUP', 'RESTORE', 'DBCC', 'RECONFIGURE', 'KILL', 'SHUTDOWN'])

const w = (t: Tok | undefined, ...n: string[]) => t?.t === 'word' && n.includes(t.u)
const isName = (t: Tok | undefined) => !!t && (t.t === 'ident' || t.t === 'word' || t.t === 'var')
const temp = (t: Tok) => t.t === 'var' || unq(t).startsWith('#') // #temporal y @variable tabla: no tocan datos de la base

export function writeFindings(sql: string): WriteHit[] {
  const t = lex(sql)
  const out: WriteHit[] = []
  const hit = (a: Tok, b: Tok, what: string) => out.push({ s: a.s, e: b.e, what })
  const name = (i: number) => {
    if (!isName(t[i])) return null
    let last = i
    while (t[last + 1]?.t === 'dot' && isName(t[last + 2])) last += 2
    return { first: t[i], last: t[last], next: last + 1, text: sql.slice(t[i].s, t[last].e) }
  }
  const lineStart = (x: Tok) => /^[ \t]*$/.test(sql.slice(sql.lastIndexOf('\n', x.s - 1) + 1, x.s))
  const skipTop = (j: number) => (w(t[j], 'TOP') && t[j + 1]?.t === 'lp' ? (() => { let d = 0, k = j + 1; for (; k < t.length; k++) { if (t[k].t === 'lp') d++; else if (t[k].t === 'rp' && --d === 0) return k + 1 } return k })() : j)

  for (let i = 0; i < t.length; i++) {
    const x = t[i], p = t[i - 1]
    if (x.t !== 'word') continue
    switch (x.u) {
      case 'INSERT': {
        if (w(p, 'ON', 'FOR', 'AFTER', 'OF') || p?.t === 'comma') break // evento de trigger
        let j = i + 1
        if (w(t[j], 'INTO')) j++
        const nm = name(j)
        if (nm && !w(t[j], 'AS') && !temp(nm.first)) hit(x, nm.last, `INSERT en ${nm.text}`)
        break
      }
      case 'UPDATE': {
        if (w(p, 'FOR', 'ON')) break
        const j = skipTop(i + 1)
        const nm = !w(t[j], 'SET', 'STATISTICS') ? name(j) : null
        let k = nm?.next ?? 0
        if (nm && w(t[k], 'WITH') && t[k + 1]?.t === 'lp') { let d = 0; for (k = k + 1; k < t.length; k++) { if (t[k].t === 'lp') d++; else if (t[k].t === 'rp' && --d === 0) { k++; break } } }
        if (nm && w(t[k], 'SET') && !temp(nm.first)) hit(x, nm.last, `UPDATE de ${nm.text}`)
        break
      }
      case 'DELETE': {
        if (w(p, 'ON', 'FOR', 'AFTER', 'OF', 'THEN') || p?.t === 'comma') break
        let j = skipTop(i + 1)
        if (w(t[j], 'FROM')) j++
        const nm = !w(t[j], 'WHERE') ? name(j) : null
        if (nm && !temp(nm.first)) hit(x, nm.last, `DELETE de ${nm.text}`)
        break
      }
      case 'MERGE': {
        const nm = name(w(t[i + 1], 'INTO') ? i + 2 : i + 1)
        if (nm && !temp(nm.first)) hit(x, nm.last, `MERGE en ${nm.text}`)
        break
      }
      case 'TRUNCATE': {
        const nm = w(t[i + 1], 'TABLE') ? name(i + 2) : null
        if (nm && !temp(nm.first)) hit(x, nm.last, `TRUNCATE de ${nm.text}`)
        break
      }
      case 'CREATE': case 'ALTER': case 'DROP': {
        let k = i + 1
        if (w(t[k], 'OR') && w(t[k + 1], 'ALTER')) k += 2
        if (w(t[k], 'TABLE')) { // tablas #temporales: se permiten
          let j = k + 1
          if (w(t[j], 'IF')) j += w(t[j + 1], 'NOT') ? 3 : 2
          const nm = name(j)
          if (nm && temp(nm.first)) break
        }
        hit(x, t[k] ?? x, `${x.u} ${t[k]?.text.toUpperCase() ?? ''}`.trim())
        break
      }
      case 'INTO': { // SELECT … INTO tabla (INSERT INTO y MERGE INTO se tratan arriba)
        if (w(p, 'INSERT', 'MERGE')) break
        const nm = name(i + 1)
        if (nm && !temp(nm.first)) hit(x, nm.last, `SELECT … INTO ${nm.text}`)
        break
      }
      case 'EXEC': case 'EXECUTE': {
        if (w(p, 'AS', 'WITH') || w(t[i + 1], 'AS')) break // EXECUTE AS: cambia de contexto, no escribe
        let j = i + 1
        if (t[j]?.t === 'lp') { hit(x, t[j], 'EXEC (cadena) dinámico'); break }
        if (t[j]?.t === 'var' && t[j + 1]?.t === 'op' && t[j + 1].text === '=') j += 2 // EXEC @rc = proc
        else if (t[j]?.t === 'var') { hit(x, t[j], `EXEC ${t[j].text}`); break }
        const nm = name(j)
        if (!nm || SAFE_PROCS.has(unq(nm.last).toLowerCase())) break
        hit(x, nm.last, `EXEC ${nm.text} (no se sabe si escribe)`)
        break
      }
      default:
        if (ADMIN_WORDS.has(x.u) && (!p || p.t === 'semi' || p.t === 'go' || lineStart(x)) && isName(t[i + 1])) hit(x, x, x.u)
    }
  }
  return out
}

/** Perfiles de solo lectura y a qué perfil va cada pestaña: decide si una sentencia se rechaza antes de enviarla. */
export class ReadOnlyGuard {
  private ro = new Map<string, string>() // id → nombre
  private primary: string | null = null
  private tabs = new Map<string, string | null>()

  setProfiles(list: { id: string; name: string; read_only?: boolean }[]) { this.ro = new Map(list.filter(p => p.read_only).map(p => [p.id, p.name])) }
  setPrimary(id: string | null) { this.primary = id }
  /** La pestaña pasa a ejecutar en ese perfil (null = el activo). */
  setTab(tab: string, profile: string | null) { this.tabs.set(tab, profile) }
  forgetTab(tab: string) { this.tabs.delete(tab) }

  /** Mensaje de error si `sql` escribe y el perfil de destino es de solo lectura; null si puede ir. */
  check(tab: string, sql: string, profile?: string | null): string | null {
    const id = profile ?? this.tabs.get(tab) ?? this.primary
    const name = id ? this.ro.get(id) : undefined
    if (!name) return null
    const hits = writeFindings(sql)
    if (!hits.length) return null
    const list = [...new Set(hits.map(h => h.what))].slice(0, 4).join('; ')
    return `Conexión «${name}» de solo lectura: no se permite ${list}${hits.length > 4 ? '…' : ''}. Para escribir, desmarca «Solo lectura» en esa conexión.`
  }
}

export const readOnlyGuard = new ReadOnlyGuard()
