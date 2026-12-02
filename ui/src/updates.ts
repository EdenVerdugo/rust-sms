// Estado compartido de las actualizaciones: lo usan el botón de la barra superior (App) y "Buscar actualizaciones" (Opciones).
import { ref, shallowRef } from 'vue'
import { check, type Update } from '@tauri-apps/plugin-updater'

// shallowRef: el Update de Tauri guarda su id en campos privados y un Proxy de Vue los rompe (downloadAndInstall fallaría)
export const update = shallowRef<Update | null>(null)

// la descarga en curso se ve en el botón de la barra superior y en la pantalla de conexiones
export const updating = ref(false)
export const updText = ref('')

const EVERY = 3 * 3600_000 // revisión periódica con la app abierta
const STALE = 3600_000 // al volver a la ventana se revisa si la última fue hace más de una hora
let last = 0

/** Consulta GitHub Releases; deja la versión nueva en `update` (o null) y la devuelve. Lanza si no hay red o no hay releases. */
export async function checkNow() {
  last = Date.now()
  const u = await check()
  if (!updating.value) update.value = u // no se pisa la actualización que se está descargando
  return u
}

/** Revisión silenciosa (sin red o sin releases no es un error para el usuario). */
const quiet = () => { checkNow().catch(() => { /* se reintenta en la próxima */ }) }

/** Revisa cada 3 horas y al volver a la ventana si pasó más de una hora; devuelve la función que lo detiene. */
export function watchUpdates() {
  const timer = setInterval(quiet, EVERY)
  const focus = () => { if (Date.now() - last > STALE) quiet() }
  window.addEventListener('focus', focus)
  return () => { clearInterval(timer); window.removeEventListener('focus', focus) }
}
