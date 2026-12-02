// Utilidades para valores binarios (llegan como texto "0x…"): bytes, tipo por firma, volcado hexadecimal y tamaño.
// Puro y sin DOM, para poder probarlo con Node.

export interface Sniffed {
  kind: 'image' | 'tiff' | 'pdf' | 'file' | 'unknown'
  mime: string
  ext: string
  label: string
}

// null = cualquier byte. kind 'image' se muestra tal cual; 'tiff' se decodifica aparte (el WebView no lo soporta); 'pdf' va a un visor; 'file' solo se puede guardar.
const SIGS: { sig: (number | null)[]; s: Sniffed }[] = [
  { sig: [0xff, 0xd8, 0xff], s: { kind: 'image', mime: 'image/jpeg', ext: 'jpg', label: 'Imagen JPEG' } },
  { sig: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], s: { kind: 'image', mime: 'image/png', ext: 'png', label: 'Imagen PNG' } },
  { sig: [0x47, 0x49, 0x46, 0x38], s: { kind: 'image', mime: 'image/gif', ext: 'gif', label: 'Imagen GIF' } },
  { sig: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50], s: { kind: 'image', mime: 'image/webp', ext: 'webp', label: 'Imagen WEBP' } },
  { sig: [0x42, 0x4d], s: { kind: 'image', mime: 'image/bmp', ext: 'bmp', label: 'Imagen BMP' } },
  { sig: [0x00, 0x00, 0x01, 0x00], s: { kind: 'image', mime: 'image/x-icon', ext: 'ico', label: 'Icono' } },
  { sig: [0x49, 0x49, 0x2a, 0x00], s: { kind: 'tiff', mime: 'image/tiff', ext: 'tif', label: 'Imagen TIFF' } },
  { sig: [0x4d, 0x4d, 0x00, 0x2a], s: { kind: 'tiff', mime: 'image/tiff', ext: 'tif', label: 'Imagen TIFF' } },
  { sig: [0x25, 0x50, 0x44, 0x46], s: { kind: 'pdf', mime: 'application/pdf', ext: 'pdf', label: 'Documento PDF' } },
  { sig: [0x50, 0x4b, 0x03, 0x04], s: { kind: 'file', mime: 'application/zip', ext: 'zip', label: 'ZIP (o docx, xlsx, pptx…)' } },
  { sig: [0x1f, 0x8b], s: { kind: 'file', mime: 'application/gzip', ext: 'gz', label: 'GZIP' } },
  { sig: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], s: { kind: 'file', mime: 'application/x-7z-compressed', ext: '7z', label: '7-Zip' } },
  { sig: [0x52, 0x61, 0x72, 0x21], s: { kind: 'file', mime: 'application/vnd.rar', ext: 'rar', label: 'RAR' } },
  { sig: [0x4d, 0x5a], s: { kind: 'file', mime: 'application/octet-stream', ext: 'exe', label: 'Ejecutable de Windows' } },
]

export const UNKNOWN: Sniffed = { kind: 'unknown', mime: 'application/octet-stream', ext: 'bin', label: 'Datos binarios' }

/** Tipo de archivo por los primeros bytes (como hace SSMS: no depende del nombre ni del tipo de columna). */
export function sniff(bytes: Uint8Array): Sniffed {
  for (const { sig, s } of SIGS) {
    if (bytes.length >= sig.length && sig.every((b, i) => b === null || bytes[i] === b)) return s
  }
  return UNKNOWN
}

/** ¿Es un literal binario "0x…" con un número par de dígitos hexadecimales? Solo mira el inicio para no recorrer un blob de MB. */
export const isHex = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 2 && v.startsWith('0x') && v.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(v.slice(2, 130))

export function hexToBytes(hex: string): Uint8Array {
  const n = (hex.length - 2) >> 1
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) out[i] = parseInt(hex.substr(2 + i * 2, 2), 16)
  return out
}

/** Solo los primeros bytes: para detectar el tipo sin decodificar todo el valor. */
export const headBytes = (hex: string, n = 16) => hexToBytes(hex.slice(0, 2 + n * 2))

export function humanSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

/** Volcado clásico: desplazamiento, 16 bytes en hexadecimal y su texto ASCII. Corta en `max` bytes. */
export function hexDump(bytes: Uint8Array, max = 4096): string {
  const lines: string[] = []
  const n = Math.min(bytes.length, max)
  for (let off = 0; off < n; off += 16) {
    const row = bytes.slice(off, Math.min(off + 16, n))
    const hex = [...row].map(b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ')
    const ascii = [...row].map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')
    lines.push(`${off.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`)
  }
  if (bytes.length > max) lines.push(`… ${humanSize(bytes.length - max)} más`)
  return lines.join('\n')
}

// ---------- estadísticas de la selección ----------

const NUMERIC = new Set(['int', 'intn', 'bigint', 'decimal', 'money', 'float'])

/** Suma y cantidad de valores numéricos de una lista de [valor, tipo de columna]; el resto se ignora. */
export function numericStats(cells: Iterable<[unknown, string]>): { count: number; sum: number } {
  let count = 0
  let sum = 0
  for (const [v, t] of cells) {
    if (!NUMERIC.has(t) || v === null || v === undefined) continue
    const n = typeof v === 'number' ? v : Number(v)
    if (Number.isFinite(n)) { count++; sum += n }
  }
  return { count, sum }
}
