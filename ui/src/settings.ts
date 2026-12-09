import { reactive, watch } from 'vue'

const KEY = 'settings'
const defaults = {
  /** Tope de filas leídas por consulta (0 = sin límite). Protege la memoria con resultados enormes. */
  maxRows: 200_000,
  /** Revisión de código (subrayados en el editor, ver sql/lint.ts). */
  lint: true,
  /** Reglas desactivadas (ids). Se reemplaza el arreglo entero al cambiarlo: los valores por defecto no se comparten. */
  lintOff: [] as string[],
  /** Nivel propio por regla (solo las que difieren del de fábrica); también se reemplaza entero al cambiarlo. */
  lintLevels: {} as Record<string, 'error' | 'warning' | 'info'>,
  /** Asistente (Claude Code): ruta de claude.exe (vacía = automática), modelo (vacío = el del CLI) y si ya se aceptó el aviso de datos. */
  assistantPath: '',
  assistantModel: '',
  assistantAck: false,
  /** Tema de color (ver themes.ts). */
  theme: 'dark',
  /** Tamaño de fuente del editor SQL. */
  fontSize: 14,
  /** Pedir confirmación antes de ejecutar sentencias que modifican o borran (DELETE, UPDATE, DROP, TRUNCATE, MERGE). */
  confirmDestructive: true,
  /** Con la confirmación activa, pedirla solo para lo más peligroso: DELETE/UPDATE sin WHERE, TRUNCATE y DROP. */
  confirmOnlyUnfiltered: false,
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    // versión anterior: un solo ajuste con tres valores
    if (saved.confirmMode === 'off') saved.confirmDestructive = false
    if (saved.confirmMode === 'unfiltered') saved.confirmOnlyUnfiltered = true
    delete saved.confirmMode
    if (!Array.isArray(saved.lintOff)) delete saved.lintOff
    if (!saved.lintLevels || typeof saved.lintLevels !== 'object' || Array.isArray(saved.lintLevels)) delete saved.lintLevels
    return { ...defaults, ...saved }
  } catch {
    return { ...defaults } // sin almacenamiento o JSON dañado
  }
}

export const settings = reactive(load())
export const resetSettings = () => Object.assign(settings, defaults)

/** Nivel de confirmación que resulta de los dos ajustes. */
export const confirmMode = (): 'all' | 'unfiltered' | 'off' => (!settings.confirmDestructive ? 'off' : settings.confirmOnlyUnfiltered ? 'unfiltered' : 'all')

watch(settings, s => {
  try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* sin almacenamiento */ }
})
