// Estado compartido de las actualizaciones: lo usan el botón de la barra superior (App) y "Buscar actualizaciones" (Opciones).
import { ref } from 'vue'
import { check, type Update } from '@tauri-apps/plugin-updater'

export const update = ref<Update | null>(null)

/** Consulta GitHub Releases; deja la versión nueva en `update` (o null) y la devuelve. Lanza si no hay red o no hay releases. */
export async function checkNow() {
  update.value = await check()
  return update.value
}
