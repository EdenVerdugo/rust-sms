// Snippets propios (fragmentos de SQL con prefijo): lógica pura, se prueba con Node. Se guardan en snippets.json de la carpeta de datos.
// Sintaxis de las plantillas = la de los snippets de Monaco: $1, ${1:valor} (Tab salta entre ellos); además $DATE = fecha de hoy.
//
// Se parece al de OrbitariumSQL (prefijo + Tab, insertar en el cursor, abrir en pestaña, $1 con la selección, $DATE).
// ponytail: sin atajos de teclado que ejecutan ni variables personales (${USUARIO:…}); añadirlos si hacen falta.
export interface Snippet { id: string; name: string; prefix: string; sql: string }

export function parseSnippets(raw: string | null): Snippet[] {
  try {
    const v = raw ? JSON.parse(raw) : null
    const ok = (s: Snippet) => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.sql === 'string'
    return v && v.v === 1 && Array.isArray(v.snippets) ? (v.snippets as Snippet[]).filter(ok).map(s => ({ ...s, prefix: typeof s.prefix === 'string' ? s.prefix : '' })) : []
  } catch {
    return [] // un archivo dañado no impide arrancar
  }
}
export const serializeSnippets = (snippets: Snippet[]) => JSON.stringify({ v: 1, snippets })

/** null = válido. El prefijo es opcional, sin espacios y único (sin distinguir mayúsculas). */
export function validate(all: Snippet[], s: Snippet): string | null {
  if (!s.name.trim()) return 'Escribe un nombre.'
  if (!s.sql.trim()) return 'Escribe el SQL.'
  if (/\s/.test(s.prefix)) return 'El prefijo no puede llevar espacios.'
  if (s.prefix && all.some(o => o.id !== s.id && o.prefix.toLowerCase() === s.prefix.toLowerCase())) return `El prefijo «${s.prefix}» ya lo usa otro snippet.`
  return null
}

/** Todas las palabras deben aparecer en el nombre, el prefijo o el SQL. */
export function filterSnippets(list: Snippet[], q: string): Snippet[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length ? list.filter(s => { const hay = `${s.name}\n${s.prefix}\n${s.sql}`.toLowerCase(); return words.every(w => hay.includes(w)) }) : list
}

const pad = (n: number) => String(n).padStart(2, '0')
/** aaaa-mm-dd */
export const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

// el texto que se mete dentro de una plantilla no debe interpretarse como sintaxis de snippet
const esc = (t: string) => t.replace(/[\$}]/g, '\$&')

/** Plantilla lista para insertar como snippet de Monaco: $DATE → hoy; con texto seleccionado, el primer tabstop ($1 o ${1:valor}) se llena con él. */
export function expand(sql: string, selection = '', now = new Date()): string {
  const out = sql.replace(/\$DATE\b/g, today(now))
  return selection ? out.replace(/\$\{1:[^}]*\}|\$1(?!\d)/, () => esc(selection)) : out
}

/** Texto plano (para abrir en una pestaña): ${1:valor} → valor, $1 y ${1} → nada, $DATE → hoy. */
export function toPlain(sql: string, now = new Date()): string {
  return sql.replace(/\$DATE\b/g, today(now)).replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{\d+\}|\$\d+/g, '')
}
