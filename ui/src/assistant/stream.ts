// Interpreta las líneas `stream-json` que emite `claude -p --output-format stream-json --verbose`: texto del asistente, uso de herramientas y resultado final.
// Puro y sin DOM: se prueba con Node.

export type AsEvent =
  | { kind: 'init'; sessionId: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'toolResult'; id: string; text: string; isError: boolean }
  | { kind: 'result'; sessionId: string; text: string; isError: boolean; costUsd?: number; ms?: number }

/** Las herramientas de la app llegan como «mcp__sms__nombre»: se muestra solo «nombre». */
export const toolName = (n: string) => n.replace(/^mcp__sms__/, '')

type Block = { type?: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown; is_error?: boolean }

const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : '')).join('') : '')

/** Una línea del CLI → cero o más eventos (se ignoran los que no interesan: límites de uso, trozos parciales…). */
export function parseLine(line: string): AsEvent[] {
  let e: { type?: string; subtype?: string; session_id?: string; message?: { content?: Block[] }; result?: unknown; is_error?: boolean; total_cost_usd?: number; duration_ms?: number }
  try { e = JSON.parse(line) } catch { return [] }
  if (!e || typeof e !== 'object') return []
  if (e.type === 'system' && e.subtype === 'init' && e.session_id) return [{ kind: 'init', sessionId: e.session_id }]
  if (e.type === 'assistant') {
    const out: AsEvent[] = []
    for (const b of e.message?.content ?? []) {
      if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'text', text: b.text })
      else if (b.type === 'tool_use' && b.id && b.name) out.push({ kind: 'tool', id: b.id, name: toolName(b.name), input: b.input ?? {} })
    }
    return out
  }
  if (e.type === 'user') {
    return (e.message?.content ?? []).filter(b => b.type === 'tool_result' && b.tool_use_id).map(b => ({ kind: 'toolResult' as const, id: b.tool_use_id!, text: textOf(b.content), isError: b.is_error === true }))
  }
  if (e.type === 'result') {
    return [{ kind: 'result', sessionId: e.session_id ?? '', text: typeof e.result === 'string' ? e.result : '', isError: e.is_error === true || (e.subtype !== undefined && e.subtype !== 'success'), costUsd: e.total_cost_usd, ms: e.duration_ms }]
  }
  return []
}

/**
 * Cómo se muestra el resultado de una herramienta: ok, aviso (la app no la dejó hacer algo por la política de la conexión, o el objeto no existe:
 * no es un fallo, el asistente lo sabe y sigue) o error (algo falló de verdad).
 */
export function toolState(text: string, isError: boolean): 'ok' | 'warn' | 'err' {
  if (!isError) return 'ok'
  return /política de esta conexión|desactivado para esta conexión|no autorizó|^No existe «/i.test(text) ? 'warn' : 'err'
}

/** Resumen de una llamada a herramienta para mostrarla en el chat («describir_objeto dbo.Ventas»). */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  const arg = input.nombre ?? input.filtro ?? input.sql
  const a = typeof arg === 'string' ? arg.replace(/\s+/g, ' ').trim() : ''
  return a ? `${name} ${a.length > 70 ? a.slice(0, 70) + '…' : a}` : name
}
