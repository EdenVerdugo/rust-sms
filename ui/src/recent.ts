// Lista de archivos recientes: lógica pura (se prueba con Node) y guardado en localStorage.
export const MAX_RECENT = 12

// Windows no distingue mayúsculas ni el tipo de barra
const key = (p: string) => p.replace(/\\/g, '/').toLowerCase()

/** El archivo pasa al principio; si ya estaba, no se repite. */
export const addRecent = (list: string[], path: string) => [path, ...list.filter(p => key(p) !== key(path))].slice(0, MAX_RECENT)
export const removeRecent = (list: string[], path: string) => list.filter(p => key(p) !== key(path))

/** Carpeta abreviada para mostrar junto al nombre: "…\proyectos\sql". */
export function shortDir(path: string): string {
  const parts = path.split(/[\\/]/)
  parts.pop()
  return parts.length > 3 ? `…\\${parts.slice(-2).join('\\')}` : parts.join('\\')
}

const KEY = 'recent'

export function loadRecent(): string[] {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT) : []
  } catch {
    return [] // sin almacenamiento o JSON dañado
  }
}

export function saveRecent(list: string[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)) } catch { /* sin almacenamiento */ }
}
