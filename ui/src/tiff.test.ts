/// <reference types="node" />
// Prueba del decodificador de TIFF con un archivo mínimo armado a mano. Ejecutar: npm test
import assert from 'node:assert/strict'
import { openTiff } from './tiff.ts'

/** TIFF little-endian de 2×2 píxeles en escala de grises de 8 bits, sin compresión. */
function grayTiff(pixels: number[]): Uint8Array {
  const entries: [tag: number, type: number, count: number, value: number][] = [
    [256, 3, 1, 2], // ImageWidth
    [257, 3, 1, 2], // ImageLength
    [258, 3, 1, 8], // BitsPerSample
    [259, 3, 1, 1], // Compression: ninguna
    [262, 3, 1, 1], // Photometric: BlackIsZero
    [273, 4, 1, 8 + 2 + 9 * 12 + 4], // StripOffsets: justo tras el IFD
    [277, 3, 1, 1], // SamplesPerPixel
    [278, 3, 1, 2], // RowsPerStrip
    [279, 4, 1, 4], // StripByteCounts
  ]
  const ifdSize = 2 + entries.length * 12 + 4
  const out = new Uint8Array(8 + ifdSize + 4)
  const v = new DataView(out.buffer)
  out.set([0x49, 0x49]) // "II"
  v.setUint16(2, 42, true)
  v.setUint32(4, 8, true)
  v.setUint16(8, entries.length, true)
  entries.forEach(([tag, type, count, value], i) => {
    const o = 10 + i * 12
    v.setUint16(o, tag, true)
    v.setUint16(o + 2, type, true)
    v.setUint32(o + 4, count, true)
    if (type === 3) v.setUint16(o + 8, value, true)
    else v.setUint32(o + 8, value, true)
  })
  out.set(pixels, 8 + ifdSize)
  return out
}

const t = openTiff(grayTiff([0, 85, 170, 255]))
assert.equal(t.pages, 1)
const p = t.page(0)
assert.deepEqual([p.width, p.height], [2, 2])
assert.deepEqual([...p.rgba.slice(0, 8)], [0, 0, 0, 255, 85, 85, 85, 255]) // gris → RGBA opaco
assert.deepEqual([...p.rgba.slice(12, 16)], [255, 255, 255, 255])
assert.throws(() => openTiff(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])))

console.log('tiff: ok')
