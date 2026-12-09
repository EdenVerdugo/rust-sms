// Historial de conversaciones del asistente: lógica pura (se prueba con Node). Cada conversación guarda su texto y el session_id de Claude Code:
// al reabrirla se continúa con `claude --resume <session_id>`, que conserva el contexto. Si Claude Code ya no tiene esa sesión (limpia las antiguas),
// se sigue con un resumen del texto guardado (`contextPrefix`). Se guarda en assistant_history.json de la carpeta de datos de la app.

export type Item =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; label: string; state: 'run' | 'ok' | 'warn' | 'err'; /** el resultado (recortado), para ver el motivo */ detail?: string }
  | { kind: 'error'; text: string }
  | { kind: 'meta'; text: string; /** costo aproximado de la respuesta, en dólares */ cost?: number }

export interface Conversation {
  id: string
  title: string
  /** session_id de Claude Code ('' si aún no hubo respuesta) */
  session: string
  created: number
  updated: number
  conn: string
  db: string
  items: Item[]
}

export const MAX_CONVERSATIONS = 100
export const MAX_ITEMS = 300
export const MAX_TEXT = 200_000
export const MAX_DETAIL = 600

const KINDS = new Set(['user', 'assistant', 'tool', 'error', 'meta'])
// si algo se pasa del tope se corta por el medio: el final (conclusiones, avisos) es lo que más se busca al volver
const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT * 0.6)}\n… (recortado) …\n${s.slice(s.length - MAX_TEXT * 0.4)}` : s)

/** Título: la primera línea de la primera pregunta, hasta 60 caracteres. */
export function titleOf(items: Item[]): string {
  const t = items.find(i => i.kind === 'user')
  const line = (t && t.kind === 'user' ? t.text : '').split('\n').map(l => l.trim()).find(Boolean) ?? 'Conversación'
  return line.length > 60 ? line.slice(0, 59).trimEnd() + '…' : line
}

/** Copia lista para guardar: sin herramientas «en curso» (si se guardan a medias es que se cortaron), con tope de elementos y de texto. */
export function snapshotItems(items: Item[]): Item[] {
  return items.slice(-MAX_ITEMS).map((i): Item => {
    if (i.kind === 'tool') return { ...i, state: i.state === 'run' ? 'err' : i.state, ...(i.detail ? { detail: i.detail.slice(0, MAX_DETAIL) } : {}) }
    if (i.kind === 'meta') return { ...i, text: clip(i.text) }
    if (i.kind === 'user' || i.kind === 'assistant' || i.kind === 'error') return { kind: i.kind, text: clip(i.text) }
    return i
  })
}

const validItem = (i: unknown): i is Item => {
  if (!i || typeof i !== 'object') return false
  const o = i as Record<string, unknown>
  if (typeof o.kind !== 'string' || !KINDS.has(o.kind)) return false
  return o.kind === 'tool' ? typeof o.id === 'string' && typeof o.label === 'string' && ['run', 'ok', 'warn', 'err'].includes(String(o.state)) : typeof o.text === 'string'
}

/** Lee el archivo; lo dañado o de otra versión se descarta (un historial roto no impide abrir el asistente). */
export function parseHistory(raw: string | null): Conversation[] {
  try {
    const v = raw ? JSON.parse(raw) : null
    if (!v || v.v !== 1 || !Array.isArray(v.conversations)) return []
    return (v.conversations as unknown[])
      .filter((c): c is Conversation => !!c && typeof c === 'object' && typeof (c as Conversation).id === 'string' && Array.isArray((c as Conversation).items))
      .map(c => ({
        id: c.id, title: typeof c.title === 'string' ? c.title : 'Conversación', session: typeof c.session === 'string' ? c.session : '',
        created: Number(c.created) || 0, updated: Number(c.updated) || 0, conn: typeof c.conn === 'string' ? c.conn : '', db: typeof c.db === 'string' ? c.db : '',
        items: c.items.filter(validItem),
      }))
      .sort((a, b) => b.updated - a.updated)
  } catch {
    return []
  }
}
export const serializeHistory = (list: Conversation[]) => JSON.stringify({ v: 1, conversations: list })

/** Agrega o reemplaza la conversación; la más reciente primero y con tope (se pierden las más antiguas). */
export function upsert(list: Conversation[], c: Conversation): Conversation[] {
  return [c, ...list.filter(x => x.id !== c.id)].sort((a, b) => b.updated - a.updated).slice(0, MAX_CONVERSATIONS)
}
export const remove = (list: Conversation[], id: string) => list.filter(c => c.id !== id)

/** Todas las palabras deben aparecer en el título o en el texto de la conversación (sin distinguir mayúsculas ni acentos). */
export function search(list: Conversation[], q: string): Conversation[] {
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  const words = norm(q).split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter(c => {
    const hay = norm(`${c.title}\n${c.conn} ${c.db}\n${c.items.map(i => ('text' in i ? i.text : '')).join('\n')}`)
    return words.every(w => hay.includes(w))
  })
}

/** Costo aproximado acumulado de la conversación (suma de lo que informó cada respuesta). */
export const totalCost = (items: Item[]) => items.reduce((a, i) => a + (i.kind === 'meta' && typeof i.cost === 'number' ? i.cost : 0), 0)

export const countQuestions = (c: Conversation) => c.items.filter(i => i.kind === 'user').length

/**
 * Texto para retomar una conversación cuando la sesión de Claude Code ya no existe: sus últimos mensajes (pregunta y respuesta, sin herramientas),
 * recortados por el principio hasta `maxChars`. Va delante de la pregunta nueva.
 */
export function contextPrefix(items: Item[], maxChars = 6000): string {
  const lines = items.flatMap(i => (i.kind === 'user' ? [`Usuario: ${i.text}`] : i.kind === 'assistant' ? [`Asistente: ${i.text}`] : []))
  if (!lines.length) return ''
  let text = lines.join('\n\n')
  if (text.length > maxChars) text = '…' + text.slice(text.length - maxChars)
  return `Esta conversación se retoma y el historial interno ya no está disponible. Este es el texto anterior, como contexto:\n\n${text}\n\nCon ese contexto, responde a lo siguiente:`
}
