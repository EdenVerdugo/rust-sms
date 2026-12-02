// Decodifica TIFF (el WebView no lo muestra) con utif. Puro y sin DOM, para probarlo con Node.
import UTIF from 'utif'

export interface TiffPage { width: number; height: number; rgba: Uint8Array }

/** Abre un TIFF: lee solo las cabeceras de las páginas; los píxeles se decodifican al pedir cada una. Lanza si no es un TIFF válido. */
export function openTiff(bytes: Uint8Array) {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const ifds = UTIF.decode(buf).filter(i => i.t256 && i.t257) // páginas con tamaño; descarta entradas sueltas
  if (!ifds.length) throw new Error('El TIFF no tiene páginas')
  return {
    pages: ifds.length,
    /** Página `i` (desde 0) como RGBA de 8 bits. Lanza si usa una compresión que utif no soporta. */
    page(i: number): TiffPage {
      const ifd = ifds[i]
      UTIF.decodeImage(buf, ifd)
      return { width: ifd.width, height: ifd.height, rgba: UTIF.toRGBA8(ifd) }
    },
  }
}
