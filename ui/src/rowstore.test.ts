/// <reference types="node" />
// Pruebas del almacén compacto de filas. Ejecutar: npm test
import assert from 'node:assert/strict'
import { arrayRows, ColumnarRows } from './rowstore.ts'
import type { Value } from './api.ts'

const types = ['int', 'string', 'bool', 'float', 'decimal', 'bigint']
const rows: Value[][] = [
  [1, 'hola', true, 1.5, '12.50', 7],
  [null, null, null, null, null, null],
  [-3, '', false, -0.25, '0.00', '9007199254740993'], // entero fuera del rango seguro de JS: llega como texto
  [2147483647, 'Ñandú – café ✓ 😀', true, 1e21, '99999999999999999999.99', -9007199254740991],
]

const s = new ColumnarRows(types)
s.append(rows.slice(0, 2))
s.append(rows.slice(2)) // en dos lotes
assert.equal(s.length, 4)
for (let r = 0; r < rows.length; r++) {
  assert.deepEqual(s.row(r), rows[r], `fila ${r}`)
  for (let c = 0; c < types.length; c++) assert.equal(s.get(r, c), rows[r][c], `celda ${r},${c}`)
}
assert.deepEqual(s.slice(1, 3), rows.slice(1, 3))
assert.deepEqual(s.slice(2, 99), rows.slice(2)) // el fin se recorta
assert.deepEqual(s.slice(5, 9), [])
assert.equal(s.get(2, 5), '9007199254740993') // sigue siendo texto, sin perder dígitos
assert.equal(s.get(1, 1), null) // NULL distinto de cadena vacía
assert.equal(s.get(2, 1), '')

// muchas filas: crece más allá de la capacidad inicial y conserva todo
const N = 50_000
const big = new ColumnarRows(['int', 'string', 'bool'])
const mk = (i: number): Value[] => [i % 7 === 0 ? null : i, i % 5 === 0 ? null : `valor ${i} ñ`, i % 3 === 0 ? null : i % 2 === 0]
for (let i = 0; i < N; i += 1000) big.append(Array.from({ length: Math.min(1000, N - i) }, (_, k) => mk(i + k)))
assert.equal(big.length, N)
for (const i of [0, 1, 6, 7, 999, 1000, 1023, 1024, 1025, 30_001, N - 1]) assert.deepEqual(big.row(i), mk(i), `fila ${i}`)
const antes = big.bytes()
big.finish() // recorta la capacidad sobrante sin cambiar nada
assert.ok(big.bytes() <= antes)
for (const i of [0, 7, 1024, N - 1]) assert.deepEqual(big.row(i), mk(i))

// un valor que no encaja en la columna (tipo inesperado) pasa a la genérica sin perder los anteriores
const raro = new ColumnarRows(['int', 'string'])
raro.append([[1, 'a'], [2, 'b']])
raro.append([['no soy un entero', 5]]) // número en columna de texto, texto en columna numérica
assert.deepEqual(raro.slice(0, 3), [[1, 'a'], [2, 'b'], ['no soy un entero', 5]])

// columnas con tipo desconocido van como texto; lotes vacíos y filas más cortas no rompen
const t2 = new ColumnarRows(['datetime', 'guid'])
t2.append([])
t2.append([['2026-12-01 10:00:00.123']])
assert.deepEqual(t2.row(0), ['2026-12-01 10:00:00.123', null])

// el almacén ocupa bastante menos que las filas como arreglos (estimación por tamaño de los arreglos tipados)
const sample = Array.from({ length: 20_000 }, (_, i): Value[] => [i, `objeto_${i % 50}`, 'SQL_STORED_PROCEDURE', '2026-01-15 10:20:30.123', i % 3 === 0, i * 1.5])
const cmp = new ColumnarRows(['int', 'string', 'string', 'datetime', 'bool', 'float'])
for (let i = 0; i < sample.length; i += 1000) cmp.append(sample.slice(i, i + 1000))
cmp.finish()
const arrayBytes = sample.length * 6 * 40 // ~40 B por celda como arreglo de JS
assert.ok(cmp.bytes() < arrayBytes * 0.5, `${cmp.bytes()} vs ${arrayBytes}`)

// enteros: Int32 mientras quepan; un real o un entero fuera de 32 bits pasa la columna a Float64 sin perder lo anterior
const ent = new ColumnarRows(['int'])
ent.append([[1], [-2147483648], [2147483647], [null]])
ent.append([[2147483648], [1.5], ['9007199254740993'], [-7]])
assert.deepEqual(ent.slice(0, 8).map(r => r[0]), [1, -2147483648, 2147483647, null, 2147483648, 1.5, '9007199254740993', -7])
const rea = new ColumnarRows(['float'])
rea.append([[0.1], [-0], [1e300], [null]])
assert.equal(Object.is(rea.get(1, 0), -0), true) // el cero negativo de un real se conserva
assert.deepEqual([rea.get(0, 0), rea.get(2, 0), rea.get(3, 0)], [0.1, 1e300, null])

// texto con diccionario: pocos valores distintos, luego más de 256 (índices de 2 bytes), luego texto plano
const poco = new ColumnarRows(['string'])
poco.append(Array.from({ length: 3000 }, (_, i): Value[] => [i % 3 === 0 ? null : ['a', 'b', 'ñ'][i % 3]]))
for (const i of [0, 1, 2, 2999]) assert.equal(poco.get(i, 0), i % 3 === 0 ? null : ['a', 'b', 'ñ'][i % 3])
assert.ok(poco.bytes() < 7000, 'índice de 1 byte por celda más la marca de NULL: ' + poco.bytes())
const medio = new ColumnarRows(['string'])
medio.append(Array.from({ length: 2000 }, (_, i): Value[] => ['v' + (i % 400)])) // 400 distintos: pasa a índices de 2 bytes
for (const i of [0, 255, 256, 257, 399, 400, 1999]) assert.equal(medio.get(i, 0), 'v' + (i % 400), 'v' + i)
const unico = new ColumnarRows(['datetime'])
unico.append(Array.from({ length: 12000 }, (_, i): Value[] => ['2026-01-01 00:00:' + i])) // todos distintos: el diccionario no compensa
for (const i of [0, 4095, 4096, 5000, 11999]) assert.equal(unico.get(i, 0), '2026-01-01 00:00:' + i)
unico.append([[null], ['x']])
assert.deepEqual([unico.get(12000, 0), unico.get(12001, 0)], [null, 'x'])
// el diccionario se llena (65.535 distintos) a mitad de camino: sigue funcionando
const lleno = new ColumnarRows(['string'])
for (let i = 0; i < 70000; i += 1000) lleno.append(Array.from({ length: 1000 }, (_, k): Value[] => ['u' + (i + k)]))
for (const i of [0, 65534, 65535, 65536, 69999]) assert.equal(lleno.get(i, 0), 'u' + i)

// arrayRows ofrece la misma interfaz sobre un arreglo
const a = arrayRows(rows)
assert.deepEqual([a.length, a.get(0, 1), a.row(2), a.slice(0, 1)], [4, 'hola', rows[2], [rows[0]]])

console.log('rowstore: ok')
