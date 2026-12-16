// Archivos .sql y sesión (pestañas abiertas) vía los comandos de Tauri.
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { openPath } from '@tauri-apps/plugin-opener'
import { parseHistory, serializeHistory, type Entry } from './history'

/** Codificaciones que maneja el backend; las de archivos existentes se conservan al guardar. */
export type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'windows-1252'
/** Marca de un archivo en disco (fecha de modificación en ms y tamaño): si cambia, otro programa lo modificó. */
export interface Stamp { mtime: number; size: number }
export interface TextFile { text: string; encoding: Encoding; stamp: Stamp }
export interface Written { encoding: Encoding; stamp: Stamp }

export const readTextFile = (path: string) => invoke<TextFile>('read_text_file', { path })
/** Devuelve la codificación realmente usada (puede cambiar si la pedida no admite algún carácter) y la marca nueva del archivo. */
export const writeTextFile = (path: string, text: string, encoding: string) => invoke<Written>('write_text_file', { path, text, encoding })
/** Marcas actuales de varios archivos; null = ya no existe. */
export const fileStamps = (paths: string[]) => invoke<(Stamp | null)[]>('file_stamps', { paths })
/** Archivos con los que se lanzó la app (doble clic en un .sql con la app asociada). */
export const startupFiles = () => invoke<string[]>('startup_files')
/** Registro de la app para abrir .sql: 'status' consulta, 'register' y 'remove' lo cambian; devuelve si queda registrada. */
export const fileAssociation = (action: 'status' | 'register' | 'remove') => invoke<boolean>('file_association', { action })

export const basename = (p: string) => p.split(/[\\/]/).pop() || p

const FILTERS = [{ name: 'Scripts SQL', extensions: ['sql'] }, { name: 'Todos los archivos', extensions: ['*'] }]

export async function pickFiles(): Promise<string[]> {
  const r = await open({ multiple: true, filters: FILTERS })
  return r === null ? [] : Array.isArray(r) ? r : [r]
}
const JSON_FILTER = [{ name: 'JSON', extensions: ['json'] }]
export const pickJsonOpen = async () => { const r = await open({ filters: JSON_FILTER }); return Array.isArray(r) ? r[0] ?? null : r }
export const pickJsonSave = (defaultPath: string) => save({ defaultPath, filters: JSON_FILTER })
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
  stamp: Stamp | null // marca del archivo cuando se leyó o guardó: permite avisar si cambió mientras la app estaba cerrada
  db: string
  multi?: { profileId: string; db: string }[] | null // destinos de «varios servidores»
  server?: string | null // perfil en el que ejecuta la pestaña (null/ausente = el servidor activo)
  note?: string // nota personal de la pestaña
  view: unknown // estado de vista de Monaco (cursor, selección, scroll)
}
export interface Session { v: 1; profileId: string | null; active: number; tabs: SavedTab[]; servers?: string[] /* servidores agregados al explorador */ }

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

import { parseSnippets, parseVars, serializeSnippets, type Snippet, type Vars } from './snippets'
export const loadSnippets = () => invoke<string | null>('snippets_load').then(r => ({ snippets: parseSnippets(r), vars: parseVars(r) })).catch(() => ({ snippets: [] as Snippet[], vars: {} as Vars }))
export const saveSnippets = (s: Snippet[], vars: Vars) => invoke<void>('snippets_save', { json: serializeSnippets(s, vars) })

export interface Note { id: string; text: string; rich?: boolean /* text es HTML (si no, texto plano de versiones anteriores) */ }
export const loadNotes = () => invoke<string | null>('notes_load').then(r => (r ? (JSON.parse(r) as Note[]) : [])).catch(() => [] as Note[])
export const saveNotes = (n: Note[]) => invoke<void>('notes_save', { json: JSON.stringify(n) })

import { parseBinVars, serializeBinVars, type BinVar } from './binvars'
export const loadBinVars = () => invoke<string | null>('binvars_load').then(parseBinVars).catch(() => [] as BinVar[])
export const saveBinVars = (v: BinVar[]) => invoke<void>('binvars_save', { json: serializeBinVars(v) })
/** Contenido de un archivo como literal `0x…` de T-SQL. */
export const readHex = (path: string) => invoke<string>('read_hex', { path })
/** Abre el archivo con el programa asociado del sistema (visor de imágenes, PDF…). */
export const openFile = (path: string) => openPath(path)
/** Un archivo cualquiera (imagen, PDF…): sin el filtro de .sql. null = canceló. */
export const pickAnyFile = async () => { const r = await open({ multiple: false }); return Array.isArray(r) ? (r[0] ?? null) : r }

export const loadHistory =() => invoke<string | null>('history_load').then(parseHistory).catch(() => [] as Entry[])
export const saveHistory = (e: Entry[]) => invoke<void>('history_save', { json: serializeHistory(e) })
