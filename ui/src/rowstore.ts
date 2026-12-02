// Almacén compacto de las filas de un result set, por columnas y con arrays tipados.
//
// Una fila como arreglo de valores de JavaScript cuesta unos 40 bytes por celda y obliga al recolector a recorrer millones de
// objetos. Aquí cada columna se guarda según su tipo: números en un Float64Array, booleanos en un Uint8Array y el texto codificado
// en UTF-8 en un solo búfer con una tabla de desplazamientos. Una celda se decodifica solo cuando se muestra o se copia.
// Puro y sin DOM, para poder probarlo con Node.
import type { Value } from './api.ts'

/** Lo que necesitan la grilla, la exportación y los generadores: acceso por posición, sin importar cómo se guarden las filas. */
export interface RowStore {
  readonly length: number
  get(r: number, c: number): Value
  row(r: number): Value[]
  /** Filas [a, b) como arreglos (b se recorta al total). */
  slice(a: number, b: number): Value[][]
  /** al terminar de cargar: libera la capacidad sobrante (solo el almacén compacto lo necesita) */
  finish?(): void
}

interface Col {
  readonly n: number
  /** false si el valor no cabe en la codificación de la columna (el almacén la cambia a una genérica). */
  push(v: Value): boolean
  get(i: number): Value
  /** recorta la capacidad sobrante al terminar de cargar */
  shrink(): void
  bytes(): number
}

const GROW = 1.5
const grown = (n: number, min: number) => Math.max(min, Math.floor(n * GROW))

function growU8(a: Uint8Array, cap: number) {
  const b = new Uint8Array(cap)
  b.set(a)
  return b
}

/** Marca de NULL por celda; se reserva recién cuando aparece el primer NULL de la columna. */
class Nulls {
  bits: Uint8Array | null = null
  set(i: number, cap: number) { (this.bits ??= new Uint8Array(cap))[i] = 1 }
  has(i: number) { return this.bits !== null && this.bits[i] === 1 }
  grow(cap: number) { if (this.bits) this.bits = growU8(this.bits, cap) }
  shrink(n: number) { if (this.bits) this.bits = this.bits.slice(0, n) }
  bytes() { return this.bits?.byteLength ?? 0 }
}

/**
 * Enteros y reales. Parte en Int32Array (4 bytes por celda) y pasa a Float64Array si aparece un real o un entero que no cabe.
 * Los enteros que no caben exactos en un double llegan como texto: quedan aparte, con NaN como marca.
 */
class NumCol implements Col {
  n = 0
  wide: boolean
  data: Int32Array | Float64Array
  nulls = new Nulls()
  big: Map<number, string> | null = null

  constructor(wide: boolean) {
    this.wide = wide
    this.data = wide ? new Float64Array(1024) : new Int32Array(1024)
  }

  private widen() {
    this.data = Float64Array.from(this.data)
    this.wide = true
  }

  push(v: Value) {
    const i = this.n
    if (i === this.data.length) {
      const cap = grown(i, i + 1024)
      const d = this.wide ? new Float64Array(cap) : new Int32Array(cap)
      d.set(this.data as never)
      this.data = d
      this.nulls.grow(cap)
    }
    if (typeof v === 'number') {
      if (!this.wide && !(Number.isInteger(v) && v >= -2147483648 && v <= 2147483647)) this.widen()
      this.data[i] = v
    } else if (v === null) { this.nulls.set(i, this.data.length); this.data[i] = 0 }
    else if (typeof v === 'string' && /^-?\d+$/.test(v)) {
      if (!this.wide) this.widen()
      this.data[i] = NaN
      ;(this.big ??= new Map()).set(i, v)
    } else return false
    this.n++
    return true
  }
  get(i: number): Value {
    if (this.nulls.has(i)) return null
    const v = this.data[i]
    return v !== v ? this.big!.get(i)! : v
  }
  shrink() { this.data = this.data.slice(0, this.n); this.nulls.shrink(this.n) }
  bytes() { return this.data.byteLength + this.nulls.bytes() }
}

class BoolCol implements Col {
  n = 0
  data = new Uint8Array(1024) // 0 = false, 1 = true, 2 = NULL
  push(v: Value) {
    const i = this.n
    if (i === this.data.length) this.data = growU8(this.data, grown(i, i + 1024))
    if (typeof v === 'boolean') this.data[i] = v ? 1 : 0
    else if (v === null) this.data[i] = 2
    else return false
    this.n++
    return true
  }
  get(i: number): Value { const v = this.data[i]; return v === 2 ? null : v === 1 }
  shrink() { this.data = this.data.slice(0, this.n) }
  bytes() { return this.data.byteLength }
}

const ENC = new TextEncoder()
const DEC = new TextDecoder()

/** Texto (también fechas, decimales, guid, hexadecimal…): UTF-8 en un búfer y la tabla de dónde empieza cada celda. */
class StrCol implements Col {
  n = 0
  buf = new Uint8Array(4096)
  used = 0
  off = new Uint32Array(1025) // la celda i ocupa buf[off[i] .. off[i + 1])
  nulls = new Nulls()

  push(v: Value) {
    const i = this.n
    if (i + 1 >= this.off.length) {
      const cap = grown(this.off.length, i + 1025)
      const o = new Uint32Array(cap)
      o.set(this.off)
      this.off = o
      this.nulls.grow(cap)
    }
    if (v === null) this.nulls.set(i, this.off.length)
    else if (typeof v === 'string') this.write(v)
    else return false
    this.off[i + 1] = this.used
    this.n++
    return true
  }

  private write(s: string) {
    const L = s.length
    // peor caso: 3 bytes por unidad UTF-16
    if (this.used + L * 3 > this.buf.length) {
      const b = new Uint8Array(grown(this.buf.length, this.used + L * 3))
      b.set(this.buf.subarray(0, this.used))
      this.buf = b
    }
    const b = this.buf
    let p = this.used
    for (let k = 0; k < L; k++) {
      const c = s.charCodeAt(k)
      if (c < 0x80) b[p++] = c // ASCII: el caso común, sin llamar a TextEncoder
      else { p += ENC.encodeInto(s.slice(k), b.subarray(p)).written; break }
    }
    this.used = p
  }

  get(i: number): Value {
    if (this.nulls.has(i)) return null
    const a = this.off[i], z = this.off[i + 1]
    if (z - a <= 24) {
      // celdas cortas y ASCII (códigos, números, fechas): más rápido que TextDecoder
      let s = ''
      for (let k = a; k < z; k++) {
        const c = this.buf[k]
        if (c >= 0x80) return DEC.decode(this.buf.subarray(a, z))
        s += String.fromCharCode(c)
      }
      return s
    }
    return DEC.decode(this.buf.subarray(a, z))
  }
  shrink() { this.buf = this.buf.slice(0, this.used); this.off = this.off.slice(0, this.n + 1); this.nulls.shrink(this.n) }
  bytes() { return this.buf.byteLength + this.off.byteLength + this.nulls.bytes() }
}

/** Texto con pocos valores distintos (estados, códigos, fechas sin hora): un diccionario y un índice de 1 o 2 bytes por celda. */
class DictCol implements Col {
  n = 0
  ids: Uint8Array | Uint16Array = new Uint8Array(1024)
  dict: string[] = []
  map = new Map<string, number>()
  nulls = new Nulls()
  full = false // el diccionario llegó a su tope (65.535 valores distintos)

  push(v: Value) {
    const i = this.n
    if (i === this.ids.length) {
      const cap = grown(i, i + 1024)
      const a = this.ids instanceof Uint8Array ? new Uint8Array(cap) : new Uint16Array(cap)
      a.set(this.ids as never)
      this.ids = a
      this.nulls.grow(cap)
    }
    if (v === null) { this.nulls.set(i, this.ids.length); this.ids[i] = 0 }
    else if (typeof v === 'string') {
      let id = this.map.get(v)
      if (id === undefined) {
        if (this.dict.length >= 65535) { this.full = true; return false }
        id = this.dict.length
        this.dict.push(v)
        this.map.set(v, id)
        if (id === 256 && this.ids instanceof Uint8Array) this.ids = Uint16Array.from(this.ids) // más de 256 valores: índices de 2 bytes
      }
      this.ids[i] = id
    } else return false
    this.n++
    return true
  }
  get(i: number): Value { return this.nulls.has(i) ? null : this.dict[this.ids[i]] }
  shrink() { this.ids = this.ids.slice(0, this.n); this.nulls.shrink(this.n) }
  bytes() { return this.ids.byteLength + this.nulls.bytes() + this.dict.reduce((a, s) => a + s.length + 24, 0) }
}

/** Empieza con diccionario y pasa a texto plano si los valores casi no se repiten (nombres, observaciones, fechas con hora). */
class StrAuto implements Col {
  inner: DictCol | StrCol = new DictCol()
  get n() { return this.inner.n }

  push(v: Value) {
    const d = this.inner
    if (!(d instanceof DictCol)) return d.push(v)
    const ok = d.push(v)
    if (!ok && d.full) { this.toPlain(); return this.inner.push(v) }
    // pasada la muestra inicial, si más de una de cada cuatro celdas es un valor nuevo, el diccionario no compensa
    if (ok && d.n >= 4096 && (d.n & 1023) === 0 && d.dict.length * 4 > d.n) this.toPlain()
    return ok
  }
  private toPlain() {
    const d = this.inner as DictCol
    const p = new StrCol()
    for (let i = 0; i < d.n; i++) p.push(d.get(i))
    this.inner = p
  }
  get(i: number) { return this.inner.get(i) }
  shrink() { this.inner.shrink() }
  bytes() { return this.inner.bytes() }
}

/** Respaldo para valores que no encajan en la codificación de su columna: guarda los valores tal cual. */
class AnyCol implements Col {
  vals: Value[]
  constructor(vals: Value[] = []) { this.vals = vals }
  get n() { return this.vals.length }
  push(v: Value) { this.vals.push(v); return true }
  get(i: number) { return this.vals[i] }
  shrink() {}
  bytes() { return this.vals.length * 16 }
}

const ints = new Set(['int', 'intn', 'bigint'])

/** Columna según la categoría de tipo que manda el servidor. */
function colFor(type: string): Col {
  if (type === 'bool') return new BoolCol()
  if (type === 'float') return new NumCol(true) // los reales van directo en Float64Array
  if (ints.has(type)) return new NumCol(false)
  return new StrAuto()
}

export class ColumnarRows implements RowStore {
  length = 0
  private cols: Col[]

  constructor(types: string[]) {
    this.cols = types.map(colFor)
  }

  /** Añade un lote de filas (un arreglo por fila, en el orden de las columnas). */
  append(batch: Value[][]) {
    for (let c = 0; c < this.cols.length; c++) {
      let col = this.cols[c]
      for (let r = 0; r < batch.length; r++) {
        const v = batch[r][c] ?? null
        if (!col.push(v)) {
          // un valor que la columna no puede guardar (tipo inesperado): pasa a la genérica sin perder nada
          col = this.cols[c] = new AnyCol(Array.from({ length: col.n }, (_, i) => col.get(i)))
          col.push(v)
        }
      }
    }
    this.length += batch.length
  }

  get(r: number, c: number): Value {
    return this.cols[c].get(r)
  }

  row(r: number): Value[] {
    return this.cols.map(col => col.get(r))
  }

  slice(a: number, b: number): Value[][] {
    const end = Math.min(b, this.length)
    const out: Value[][] = []
    for (let r = Math.max(0, a); r < end; r++) out.push(this.row(r))
    return out
  }

  /** Al terminar de cargar: libera la capacidad sobrante de los arreglos. */
  finish() {
    for (const c of this.cols) c.shrink()
  }

  /** Bytes que ocupan los arreglos tipados (los valores sueltos de la columna genérica se cuentan a ojo). */
  bytes() {
    return this.cols.reduce((a, c) => a + c.bytes(), 0)
  }
}

/** Un arreglo de filas ya armado, visto como RowStore (para exportar recortes y selecciones). */
export function arrayRows(rows: Value[][]): RowStore {
  return {
    get length() { return rows.length },
    get: (r, c) => rows[r][c],
    row: r => rows[r],
    slice: (a, b) => rows.slice(a, b),
  }
}
