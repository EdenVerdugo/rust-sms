// Estado compartido de las actualizaciones: lo usan el botón de la barra superior (App) y "Buscar actualizaciones" (Opciones).
import { shallowRef } from 'vue'
import { check, type Update } from '@tauri-apps/plugin-updater'

// shallowRef: el Update de Tauri guarda su id en campos privados y un Proxy de Vue los rompe (downloadAndInstall fallaría)
export const update = shallowRef<Update | null>(null)

/** Consulta GitHub Releases; deja la versión nueva en `update` (o null) y la devuelve. Lanza si no hay red o no hay releases. */
export async function checkNow() {
  update.value = await check()
  return update.value
}
