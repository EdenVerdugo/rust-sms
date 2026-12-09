// Puente con el backend del asistente (src-tauri/src/assistant.rs): lanzar Claude Code, cancelar, comprobar que existe y contestar herramientas.
import { Channel, invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export interface RunOpts { prompt: string; session?: string; system: string; model?: string; claudePath?: string }

/** Una vuelta de conversación: `onLine` recibe cada línea `stream-json` del CLI. Rechaza si no se pudo lanzar o terminó con error. */
export function assistantRun(o: RunOpts, onLine: (line: string) => void) {
  const ch = new Channel<string>()
  ch.onmessage = onLine
  return invoke<void>('assistant_run', { prompt: o.prompt, session: o.session ?? null, system: o.system, model: o.model || null, claudePath: o.claudePath || null, onEvent: ch })
}
/** Historial de conversaciones (archivo assistant_history.json de la carpeta de datos); null si aún no hay. */
export const loadAssistantHistory = () => invoke<string | null>('assistant_history_load')
export const saveAssistantHistory = (json: string) => invoke<void>('assistant_history_save', { json })
export const assistantCancel = () => invoke<void>('assistant_cancel')
/** Versión de Claude Code; rechaza con el motivo si no está instalado. */
export const assistantCheck = (claudePath?: string) => invoke<string>('assistant_check', { claudePath: claudePath || null })
export const assistantToolResult = (id: string, text: string, isError: boolean) => invoke<void>('assistant_tool_result', { id, text, isError })

export interface ToolCall { id: string; name: string; args: Record<string, unknown> }
/** El asistente (a través del servidor MCP local) pide una herramienta: hay que contestar con assistantToolResult. */
export const onToolCall = (cb: (c: ToolCall) => void): Promise<UnlistenFn> => listen<ToolCall>('assistant-tool', e => cb(e.payload))
