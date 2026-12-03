// Llave con la que la grilla identifica una fila al editar: la primaria; si la tabla no tiene, la que el usuario eligió para esa tabla
// (se recuerda) o, si no eligió, sus columnas IDENTITY. Puro salvo el guardado (localStorage, que puede no estar disponible).

export type KeyKind = 'pk' | 'saved' | 'identity'

export function pickKeys(pk: string[], identity: string[], saved: string[]): { names: string[]; kind: KeyKind } | null {
  if (pk.length) return { names: pk, kind: 'pk' }
  if (saved.length) return { names: saved, kind: 'saved' }
  if (identity.length) return { names: identity, kind: 'identity' }
  return null
}

const key = (id: string) => 'gridkeys:' + id.toLowerCase()

/** `id` = base.esquema.tabla */
export function loadKeys(id: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(id)) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

export function saveKeys(id: string, names: string[]) {
  try { if (names.length) localStorage.setItem(key(id), JSON.stringify(names)); else localStorage.removeItem(key(id)) } catch { /* sin almacenamiento: no se recuerda */ }
}
