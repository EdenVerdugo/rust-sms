// Ejecutar la misma consulta en varios servidores/bases a la vez: lógica pura (se prueba con Node).
export interface Target { profileId: string; db: string }

export const targetKey = (t: Target) => `${t.profileId}::${t.db}`

/** Clave de la conexión de un destino dentro de una pestaña: "pestaña::perfil::base" (el backend cierra todas las que empiezan con "pestaña::"). */
export const connKey = (tabId: string, t: Target) => `${tabId}::${targetKey(t)}`

/** ¿Modifica datos o estructura? Solo para advertir antes de lanzar la consulta a varios destinos. */
export const looksDestructive = (sql: string) =>
  /\b(insert|update|delete|merge|drop|truncate|alter|create|exec|execute|sp_rename|grant|revoke)\b/i.test(sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))

/** Sin repetidos y en el orden dado. */
export function uniqueTargets(list: Target[]): Target[] {
  const seen = new Set<string>()
  return list.filter(t => { const k = targetKey(t); if (seen.has(k)) return false; seen.add(k); return true })
}

/** "3 correctos · 1 con error" para la barra de estado. */
export function summary(total: number, failed: number, cancelled = 0): string {
  const ok = total - failed - cancelled
  return [`${ok} de ${total} correctos`, failed ? `${failed} con error` : '', cancelled ? `${cancelled} cancelados` : ''].filter(Boolean).join(' · ')
}
