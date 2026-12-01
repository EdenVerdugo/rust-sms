// Tokenizador T-SQL tolerante (sirve con SQL a medias, como el GetTokenStream de ScriptDom que usa
// OrbitariumSQL): sin comentarios ni espacios; todo lo que no reconoce pasa como 'op'.
export type TT = 'word' | 'ident' | 'var' | 'str' | 'num' | 'dot' | 'comma' | 'lp' | 'rp' | 'semi' | 'star' | 'op' | 'go'

export interface Tok {
  t: TT
  text: string
  s: number // inicio
  e: number // fin (exclusivo)
  u: string // text en mayúsculas (solo palabras; vacío en el resto)
}

const wordStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 35 || c >= 0xc0
export const isWordChar = (c: number) => wordStart(c) || (c >= 48 && c <= 57) || c === 36

/** Recorre cadenas, identificadores entre corchetes/comillas y comentarios. Devuelve el índice tras el elemento que empieza en i. */
function skipQuoted(sql: string, i: number, close: string): number {
  const n = sql.length
  i++
  while (i < n) {
    if (sql[i] === close) {
      if (sql[i + 1] === close) i += 2 // '' y ]] son escapes
      else return i + 1
    } else i++
  }
  return n // sin cerrar: hasta el final
}

export function lex(sql: string): Tok[] {
  const out: Tok[] = []
  const n = sql.length
  let i = 0
  const push = (t: TT, s: number, e: number) => {
    const text = sql.slice(s, e)
    out.push({ t, text, s, e, u: t === 'word' ? text.toUpperCase() : '' })
  }
  while (i < n) {
    const code = sql.charCodeAt(i)
    const c = sql[i]
    if (code <= 32 || code === 0xa0) { i++; continue }
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue }
    if (c === '/' && sql[i + 1] === '*') { const j = sql.indexOf('*/', i + 2); i = j < 0 ? n : j + 2; continue }

    const s = i
    if (c === "'") { i = skipQuoted(sql, i, "'"); push('str', s, i) }
    else if (c === '[') { i = skipQuoted(sql, i, ']'); push('ident', s, i) }
    else if (c === '"') { i = skipQuoted(sql, i, '"'); push('ident', s, i) }
    else if (c === '@') {
      i++
      while (i < n && sql[i] === '@') i++
      while (i < n && isWordChar(sql.charCodeAt(i))) i++
      push('var', s, i)
    } else if (wordStart(code)) {
      i++
      while (i < n && isWordChar(sql.charCodeAt(i))) i++
      push('word', s, i)
      const w = out[out.length - 1]
      if (w.u === 'GO' && onlyBlankBefore(sql, s) && onlyBlankAfter(sql, i)) w.t = 'go' // GO solo en su línea
    } else if (code >= 48 && code <= 57) {
      i++
      while (i < n && (isWordChar(sql.charCodeAt(i)) || sql[i] === '.')) i++
      push('num', s, i)
    } else {
      i++
      push(c === '.' ? 'dot' : c === ',' ? 'comma' : c === '(' ? 'lp' : c === ')' ? 'rp' : c === ';' ? 'semi' : c === '*' ? 'star' : 'op', s, i)
    }
  }
  return out
}

function onlyBlankBefore(sql: string, i: number) {
  for (i--; i >= 0 && sql[i] !== '\n' && sql[i] !== '\r'; i--) if (sql[i] !== ' ' && sql[i] !== '\t') return false
  return true
}
function onlyBlankAfter(sql: string, i: number) {
  for (; i < sql.length && sql[i] !== '\n' && sql[i] !== '\r'; i++) if (sql[i] !== ' ' && sql[i] !== '\t') return false
  return true
}

/** [Nombre], "Nombre" → Nombre; el resto queda igual. */
export function unq(t: Tok): string {
  if (t.t !== 'ident') return t.text
  const open = t.text[0]
  const close = open === '[' ? ']' : '"'
  const body = t.text.length >= 2 && t.text.endsWith(close) ? t.text.slice(1, -1) : t.text.slice(1)
  return open === '[' ? body.replace(/\]\]/g, ']') : body.replace(/""/g, '"')
}

/** ¿El cursor cae dentro de un comentario o de una cadena? Ahí no se sugiere ni se muestra hover. */
export function inCommentOrString(sql: string, cursor: number): boolean {
  const n = Math.min(cursor, sql.length)
  let i = 0
  while (i < n) {
    const c = sql[i]
    if (c === '-' && sql[i + 1] === '-') {
      const j = sql.indexOf('\n', i)
      if (j < 0 || j >= n) return true
      i = j
    } else if (c === '/' && sql[i + 1] === '*') {
      const j = sql.indexOf('*/', i + 2)
      if (j < 0 || j + 2 > n) return true
      i = j + 2
    } else if (c === "'") {
      const j = skipQuoted(sql, i, "'")
      const closed = j - i >= 2 && sql[j - 1] === "'"
      if (n < j || !closed) return true // cursor dentro de la cadena, o cadena sin cerrar
      i = j
    } else if (c === '[' || c === '"') {
      i = skipQuoted(sql, i, c === '[' ? ']' : '"')
    } else i++
  }
  return false
}
