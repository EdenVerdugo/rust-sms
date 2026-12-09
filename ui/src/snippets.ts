// Snippets propios (fragmentos de SQL con prefijo): lógica pura, se prueba con Node. Se guardan en snippets.json de la carpeta de datos.
// Sintaxis de las plantillas = la de los snippets de Monaco: $1, ${1:valor} (Tab salta entre ellos); además $DATE = fecha de hoy, $TIME = hora (hh:mm) y variables propias ($USUARIO…).
//
// Se parece al de OrbitariumSQL (prefijo + Tab, insertar en el cursor, abrir en pestaña, $1 con la selección, $DATE).
// Atajo de teclado propio (key) que inserta el snippet y, con `run`, lo selecciona y lo ejecuta.
export interface Snippet { id: string; name: string; prefix: string; sql: string; /** atajo normalizado, p. ej. «Alt+1» o «Ctrl+Shift+K» */ key?: string; /** al usar el atajo: insertar, seleccionar lo insertado y ejecutarlo */ run?: boolean }
/** Variables propias: $NOMBRE en el SQL se cambia por el valor. */
export type Vars = Record<string, string>
const VAR_NAME = /^[A-Za-z_]\w*$/
// ponytail: las variables viven en un módulo (las leen el autocompletado, Tab y el diálogo); pasarlas por parámetro si hay varios archivos de snippets.
let userVars: Vars = {}
export const setVars = (v: Vars) => { userVars = v }

export function parseSnippets(raw: string | null): Snippet[] {
  try {
    const v = raw ? JSON.parse(raw) : null
    const ok = (s: Snippet) => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.sql === 'string'
    return v && v.v === 1 && Array.isArray(v.snippets) ? (v.snippets as Snippet[]).filter(ok).map(s => ({ ...s, prefix: typeof s.prefix === 'string' ? s.prefix : '' })) : []
  } catch {
    return [] // un archivo dañado no impide arrancar
  }
}
export function parseVars(raw: string | null): Vars {
  try {
    const v = raw ? JSON.parse(raw)?.vars : null
    return Object.fromEntries(Object.entries(v ?? {}).filter(([k, x]) => VAR_NAME.test(k) && typeof x === 'string')) as Vars
  } catch {
    return {}
  }
}
export const serializeSnippets = (snippets: Snippet[], vars: Vars = {}) => JSON.stringify({ v: 1, snippets, vars })

export const exportSnippets = (snippets: Snippet[], vars: Vars) => JSON.stringify({ v: 1, snippets, vars }, null, 2)

/**
 * Une los snippets de un archivo a los existentes. Los que ya están (mismo nombre y SQL) se omiten; si el prefijo lo usa otro snippet,
 * se importa sin prefijo. Variables: solo las que no existen. null = el archivo no es de snippets.
 */
export function mergeImport(own: Snippet[], vars: Vars, raw: string) {
  const inc = parseSnippets(raw)
  const incVars = parseVars(raw)
  if (!inc.length && !Object.keys(incVars).length) return null
  const list = [...own]
  let added = 0, skipped = 0, noPrefix = 0, noKey = 0
  for (const s of inc) {
    if (list.some(o => o.name === s.name && o.sql === s.sql)) { skipped++; continue }
    const clash = s.prefix && list.some(o => o.prefix.toLowerCase() === s.prefix.toLowerCase())
    if (clash) noPrefix++
    const keyClash = !!s.key && (list.some(o => o.key === s.key) || !!shortcutError(s.key))
    if (keyClash) noKey++
    const { key: _k, run: _r, ...rest } = s
    list.push({ ...rest, id: crypto.randomUUID(), prefix: clash ? '' : s.prefix, ...(s.key && !keyClash ? { key: s.key, ...(s.run ? { run: true } : {}) } : {}) })
    added++
  }
  const newVars = Object.fromEntries(Object.entries(incVars).filter(([k]) => !Object.hasOwn(vars, k)))
  return { list, vars: { ...vars, ...newVars }, added, skipped, noPrefix, noKey, addedVars: Object.keys(newVars).length }
}

/** «USUARIO = Eden» por línea → variables; devuelve el error si una línea o un nombre no vale. */
export function parseVarsText(text: string): Vars | string {
  const out: Vars = {}
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const i = line.indexOf('=')
    const name = line.slice(0, i).trim()
    if (i < 0 || !VAR_NAME.test(name)) return `Línea no válida: «${line.trim()}». Usa NOMBRE = valor.`
    if (name === 'DATE' || name === 'TIME') return `${name} ya existe (fecha y hora de hoy).`
    out[name] = line.slice(i + 1).trim()
  }
  return out
}
export const varsToText = (v: Vars) => Object.entries(v).map(([k, x]) => `${k} = ${x}`).join('\n')

/** null = válido. El prefijo es opcional, sin espacios y único (sin distinguir mayúsculas). */
export function validate(all: Snippet[], s: Snippet): string | null {
  if (!s.name.trim()) return 'Escribe un nombre.'
  if (!s.sql.trim()) return 'Escribe el SQL.'
  if (/\s/.test(s.prefix)) return 'El prefijo no puede llevar espacios.'
  if (s.prefix && all.some(o => o.id !== s.id && o.prefix.toLowerCase() === s.prefix.toLowerCase())) return `El prefijo «${s.prefix}» ya lo usa otro snippet.`
  if (s.key) {
    const bad = shortcutError(s.key)
    if (bad) return bad
    const other = all.find(o => o.id !== s.id && o.key === s.key)
    if (other) return `El atajo ${s.key} ya lo usa «${other.name}».`
  }
  return null
}

// ---------- atajos de teclado ----------
// Se aceptan Alt+tecla y Ctrl+Shift+tecla (tecla = A–Z, 0–9 o F1–F12). Ctrl+Alt no: en teclados con AltGr (español, p. ej. AltGr+2 = @) es lo mismo que AltGr y rompería escribir.
const RESERVED = new Set(['Alt+F4', 'Alt+F12', 'Alt+Shift+F', 'Ctrl+Shift+F', 'Ctrl+Shift+H', 'Ctrl+Shift+S', 'Ctrl+Shift+K', 'Ctrl+Shift+L', 'Ctrl+Shift+Z', 'Ctrl+Shift+O', 'Ctrl+Shift+P', 'Ctrl+Shift+F12', 'Ctrl+Shift+A'])
const KEY_NAME = /^([A-Z0-9]|F([1-9]|1[0-2]))$/

/** Combinación de un evento de teclado en forma normalizada («Ctrl+Alt+Shift+Tecla»), o null si no es una tecla válida (letra, dígito o F1–F12). */
export function keyOf(e: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey?: boolean }): string | null {
  const k = /^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (/^F(\d{1,2})$/.test(e.code) ? e.code : null)
  if (!k || !KEY_NAME.test(k)) return null
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', k].filter(Boolean).join('+')
}

/** null = el atajo puede usarse. */
export function shortcutError(key: string): string | null {
  const parts = key.split('+')
  const k = parts[parts.length - 1]
  const mods = parts.slice(0, -1)
  if (!KEY_NAME.test(k) || mods.some(m => !['Ctrl', 'Alt', 'Shift'].includes(m))) return `«${key}» no es un atajo válido.`
  const ctrl = mods.includes('Ctrl'), alt = mods.includes('Alt'), shift = mods.includes('Shift')
  if (ctrl && alt) return 'Ctrl+Alt no se admite: en teclados con AltGr equivale a AltGr y estorba al escribir. Usa Alt+tecla o Ctrl+Shift+tecla.'
  if (!alt && !(ctrl && shift)) return 'El atajo debe llevar Alt (Alt+1) o Ctrl+Shift (Ctrl+Shift+K).'
  if (RESERVED.has(key)) return `${key} ya lo usa la aplicación.`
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
const esc = (t: string) => t.replace(/[\\$}]/g, '\\$&')
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
/** $DATE, $TIME y las variables propias; un $NOMBRE desconocido se deja (puede ser de Monaco). */
const subst = (sql: string, now: Date, vars: Vars, fix: (v: string) => string) =>
  sql.replace(/\$([A-Za-z_]\w*)/g, (m, n: string) => (n === 'DATE' ? today(now) : n === 'TIME' ? hhmm(now) : Object.hasOwn(vars, n) ? fix(vars[n]) : m))

/** Plantilla lista para insertar como snippet de Monaco: $DATE → hoy; con texto seleccionado, el primer tabstop ($1 o ${1:valor}) se llena con él. */
export function expand(sql: string, selection = '', now = new Date(), vars = userVars): string {
  const out = subst(sql, now, vars, esc)
  return selection ? out.replace(/\$\{1:[^}]*\}|\$1(?!\d)/, () => esc(selection)) : out
}

/** Texto plano (para abrir en una pestaña): ${1:valor} → valor, $1 y ${1} → nada, $DATE → hoy. */
export function toPlain(sql: string, now = new Date(), vars = userVars, selection = ''): string {
  // con texto seleccionado, el primer marcador ($1 o ${1:valor}) se llena con él (se pone al final: su contenido no debe interpretarse)
  const MARK = '\u0000SEL\u0000'
  const src = selection ? sql.replace(/\$\{1:[^}]*\}|\$1(?!\d)/, MARK) : sql
  // primero los marcadores y al final las variables: su valor no debe perder un "$1" literal
  const out = subst(src.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{\d+\}|\$\d+/g, ''), now, vars, v => v)
  return selection ? out.replace(MARK, () => selection) : out
}
