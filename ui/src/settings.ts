import { reactive, watch } from 'vue'

const KEY = 'settings'
const defaults = {
  /** Tope de filas leídas por consulta (0 = sin límite). Protege la memoria con resultados enormes. */
  maxRows: 200_000,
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
