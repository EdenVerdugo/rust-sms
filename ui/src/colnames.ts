// Encabezado de las columnas sin nombre: como SSMS pero una variable sin alias (SELECT @m) conserva su nombre (@m).
// Heurística conservadora sobre el texto del script: solo si hay un único SELECT y un único result set; si no, «(Sin nombre de columna)».
export const NO_NAME = '(Sin nombre de columna)'

// fin de la lista de columnas: cláusulas de SELECT y palabras que inician otra sentencia (puede no haber «;»)
const STOP = new Set(['from', 'into', 'where', 'group', 'having', 'order', 'union', 'except', 'intersect', 'for', 'option',
  'select', 'insert', 'update', 'delete', 'exec', 'execute', 'declare', 'set', 'print', 'if', 'while', 'drop', 'create', 'alter', 'use', 'go',
  'truncate', 'merge', 'commit', 'rollback', 'raiserror', 'throw', 'open', 'close', 'fetch', 'deallocate', 'return'])

/** Por cada SELECT de nivel 0, el nombre de variable de cada columna que es una variable pelada (null en las demás). */
export function selectLists(sql: string): (string | null)[][] {
  const out: (string | null)[][] = []
  const n = sql.length
  let i = 0, depth = 0
  const skip = (): boolean => { // comentarios, cadenas e identificadores entre corchetes/comillas
    const c = sql[i]
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; return true }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; return true }
    if (c === "'" || c === '"' || c === '[') {
      const close = c === '[' ? ']' : c
      i++
      while (i < n) { if (sql[i] === close) { if (sql[i + 1] === close) i += 2; else { i++; break } } else i++ }
      return true
    }
    return false
  }
  const word = () => { const m = /^[A-Za-z_@#$][\w@#$]*/.exec(sql.slice(i, i + 130)); return m ? m[0] : '' }
  while (i < n) {
    if (skip()) continue
    const c = sql[i]
    if (c === '(') { depth++; i++; continue }
    if (c === ')') { depth = Math.max(0, depth - 1); i++; continue }
    const w = word()
    if (!w) { i++; continue }
    if (depth === 0 && w.toLowerCase() === 'select') {
      i += w.length
      // lee la lista hasta una palabra de fin, «;» o el final; separa por comas de nivel 0
      const items: string[] = []
      let cur = '', d = 0
      while (i < n) {
        const s0 = i
        if (skip()) { cur += sql.slice(s0, i); continue }
        const ch = sql[i]
        if (ch === ';' && d === 0) break
        if (ch === '(') d++
        else if (ch === ')') { if (d === 0) break; d-- }
        else if (ch === ',' && d === 0) { items.push(cur); cur = ''; i++; continue }
        const w2 = word()
        if (w2) {
          if (d === 0 && STOP.has(w2.toLowerCase()) && /\s$/.test(cur + ' ')) break
          cur += w2; i += w2.length; continue
        }
        cur += ch; i++
      }
      items.push(cur)
      out.push(items.map(it => { const m = /^\s*(@[\w@#$]+)\s*$/.exec(it); return m ? m[1] : null }))
      continue
    }
    i += w.length
  }
  return out
}

/** Encabezados definitivos de un resultado: los del servidor; los vacíos, «(Sin nombre de columna)». Solo en el caso común
 *  (el script tiene un único SELECT y devolvió un único result set con ese número de columnas) un vacío toma el nombre de su variable. */
export function nameColumns(sql: string, sets: string[][]): string[][] {
  const lists = selectLists(sql)
  const one = sets.length === 1 && lists.length === 1 && lists[0].length === sets[0].length ? lists[0] : null
  return sets.map(cols => cols.map((c, j) => c || one?.[j] || NO_NAME))
}
