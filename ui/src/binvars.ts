// Variables binarias: un archivo (imagen, PDF…) con nombre, que se usa como @Nombre en un INSERT/UPDATE de una columna varbinary/image.
// Al ejecutar se antepone `DECLARE @Nombre varbinary(max)=0x…;` a cada lote que la usa. Lógica pura, se prueba con Node.
// Solo se guarda la ruta (binvars.json): el archivo se lee del disco al ejecutar, así no se duplica ni queda viejo.
// ponytail: sin vista previa dentro de la app (el archivo se abre con el programa del sistema); añadirla si hace falta.
export interface BinVar { name: string; path: string }

const NAME = /^[A-Za-z_]\w*$/
export const validName = (n: string) => NAME.test(n)
/** Nombre sugerido desde el archivo: «foto de perfil.png» → FOTO_DE_PERFIL */
export const nameFromFile = (path: string) => {
  const n = (path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '').replace(/\W+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()
  return /^\d/.test(n) ? '_' + n : n
}

export function parseBinVars(raw: string | null): BinVar[] {
  try {
    const v = raw ? JSON.parse(raw) : null
    return v && v.v === 1 && Array.isArray(v.vars) ? (v.vars as BinVar[]).filter(x => x && validName(x.name) && typeof x.path === 'string') : []
  } catch {
    return [] // un archivo dañado no impide arrancar
  }
}
export const serializeBinVars = (vars: BinVar[]) => JSON.stringify({ v: 1, vars })

/** null = válido. El nombre es un identificador y único (sin distinguir mayúsculas). */
export function validate(all: BinVar[], v: BinVar, isNew: boolean): string | null {
  if (!validName(v.name)) return 'El nombre debe empezar con letra o «_» y llevar solo letras, números o «_».'
  if (isNew && all.some(o => o.name.toLowerCase() === v.name.toLowerCase())) return `Ya existe @${v.name}.`
  if (!v.path) return 'Elige un archivo.'
  return null
}

const GO = /(^[ \t]*GO[ \t]*\r?$)/gim // igual que guard.ts: el backend separa los lotes por estas líneas (el grupo conserva la línea GO al partir)
/** Las variables que el SQL usa como @Nombre (no @@Nombre). */
export const usedVars = (sql: string, vars: BinVar[]) => vars.filter(v => new RegExp(`(?<![@\\w])@${v.name}\\b`, 'i').test(sql))

/**
 * Antepone los DECLARE a cada lote que usa variables (el alcance de un DECLARE es el lote). Van en la misma línea que el SQL, sin salto,
 * para no desplazar los números de línea de los errores. `hexOf` lee el archivo; solo se pide el de las variables que se usan.
 */
export async function withDeclares(sql: string, vars: BinVar[], hexOf: (path: string) => Promise<string>): Promise<string> {
  const cache = new Map<string, string>()
  const parts = sql.split(GO) // lote, GO, lote, GO…
  for (let i = 0; i < parts.length; i += 2) {
    let pre = ''
    for (const v of usedVars(parts[i], vars)) {
      if (!cache.has(v.name)) cache.set(v.name, await hexOf(v.path))
      pre += `DECLARE @${v.name} varbinary(max)=${cache.get(v.name)}; `
    }
    const lead = /^\s*/.exec(parts[i])![0] // tras el salto de línea que sigue a un GO, no antes
    parts[i] = lead + pre + parts[i].slice(lead.length)
  }
  return parts.join('')
}
