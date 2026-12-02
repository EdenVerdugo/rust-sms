import { reactive, watch } from 'vue'

const KEY = 'settings'
const defaults = {
  /** Tope de filas leídas por consulta (0 = sin límite). Protege la memoria con resultados enormes. */
  maxRows: 200_000,
  /** Tamaño de fuente del editor SQL. */
  fontSize: 14,
  /** Confirmación antes de ejecutar sentencias destructivas: 'all' = DELETE, UPDATE, DROP, TRUNCATE y MERGE; 'unfiltered' = solo sin WHERE, TRUNCATE y DROP; 'off' = nunca. */
  confirmMode: 'all' as 'all' | 'unfiltered' | 'off',
}

function load() {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return { ...defaults } // sin almacenamiento o JSON dañado
  }
}

export const settings = reactive(load())
export const resetSettings = () => Object.assign(settings, defaults)

watch(settings, s => {
  try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* sin almacenamiento */ }
})
