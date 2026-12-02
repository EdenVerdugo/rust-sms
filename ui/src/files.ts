// Archivos .sql y sesión (pestañas abiertas) vía los comandos de Tauri.
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'

/** Codificaciones que maneja el backend; las de archivos existentes se conservan al guardar. */
export type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'windows-1252'
export interface TextFile { text: string; encoding: Encoding }

export const readTextFile = (path: string) => invoke<TextFile>('read_text_file', { path })
/** Devuelve la codificación realmente usada (puede cambiar si la pedida no admite algún carácter). */
export const writeTextFile = (path: string, text: string, encoding: string) => invoke<Encoding>('write_text_file', { path, text, encoding })

export const basename = (p: string) => p.split(/[\\/]/).pop() || p

const FILTERS = [{ name: 'Scripts SQL', extensions: ['sql'] }, { name: 'Todos los archivos', extensions: ['*'] }]

export async function pickFiles(): Promise<string[]> {
  const r = await open({ multiple: true, filters: FILTERS })
  return r === null ? [] : Array.isArray(r) ? r : [r]
}
export const pickSavePath = (defaultPath: string) => save({ defaultPath, filters: FILTERS })

/** Nombre de archivo sugerido para una pestaña: sin caracteres inválidos en Windows y con la extensión según su lenguaje. */
export function suggestedName(title: string, language: string) {
  const ext = language === 'json' ? 'json' : language === 'xml' ? 'xml' : language === 'csharp' ? 'cs' : 'sql'
  const clean = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'consulta'
  return /\.[A-Za-z0-9]{1,5}$/.test(clean) ? clean : `${clean}.${ext}`
}

// ---------- sesión ----------

export interface SavedTab {
  title: string
  lang: string
  text: string
  path: string | null
  encoding: Encoding
  dirty: boolean // true = el texto guardado aquí difiere del archivo (o no hay archivo)
  db: string
  view: unknown // estado de vista de Monaco (cursor, selección, scroll)
}
export interface Session { v: 1; profileId: string | null; active: number; tabs: SavedTab[] }

export async function loadSession(): Promise<Session | null> {
  try {
    const raw = await invoke<string | null>('session_load')
    const s = raw ? JSON.parse(raw) : null
    return s && s.v === 1 && Array.isArray(s.tabs) ? (s as Session) : null // un archivo dañado no impide arrancar
  } catch {
    return null
  }
}
export const saveSession = (s: Session) => invoke<void>('session_save', { json: JSON.stringify(s) })
