/// <reference types="node" />
// Pruebas de la comparación de filas. Ejecutar: npm test
import assert from 'node:assert/strict'
import { diffRows, sameCell, type Source } from './rowdiff.ts'
import type { Value } from './api.ts'

const src = (columns: string[], rows: Value[][]): Source => ({ columns, length: rows.length, get: (r, c) => rows[r][c] })

// celdas: números y texto equivalentes, NULL, booleanos
assert.ok(sameCell(1, '1') && sameCell('1.0', 1) && sameCell(null, undefined) && sameCell('x', 'x') && sameCell(true, 1) && sameCell('9007199254740993', '9007199254740993'))
assert.ok(!sameCell(null, '') && !sameCell(null, 0) && !sameCell('a', 'b') && !sameCell(1, 2) && !sameCell('9007199254740993', '9007199254740992'))

// texto que parece número: con tipos, '001' y '1' son distintos (llave y celda); en columnas numéricas siguen siendo iguales
const T = (types: string[], rows: Value[][]): Source => ({ columns: ['k', 'v'], types, length: rows.length, get: (r, c) => rows[r][c] })
const tx = diffRows(T(['string', 'string'], [['001', 'a'], ['1', 'b']]), T(['string', 'string'], [['001', 'a'], ['1', 'z']]), ['k'])
assert.equal(tx.same, 1); assert.equal(tx.changed.length, 1); assert.equal(tx.duplicateKeysA, 0)
assert.equal(diffRows(T(['int', 'decimal'], [[1, '1.50']]), T(['int', 'decimal'], [['1', '1.5']]), ['k']).same, 1)
assert.equal(diffRows(T(['string', 'string'], [[1, '007']]), T(['string', 'string'], [[1, '7']]), ['k']).changed.length, 1)

// con llave: iguales, cambiadas, solo en un lado; las columnas se emparejan por nombre sin importar mayúsculas ni orden
const A = src(['Id', 'Nombre', 'Saldo', 'SoloA'], [[1, 'Ana', 10, 'x'], [2, 'Beto', 20, 'x'], [3, 'Carla', 30, 'x'], [4, 'Dani', null, 'x']])
const B = src(['saldo', 'ID', 'nombre', 'SoloB'], [[10, 1, 'Ana', 'y'], [25, 2, 'Beto', 'y'], [40, 5, 'Eva', 'y'], [null, 4, 'Dani', 'y']])
const d = diffRows(A, B, ['id'])
assert.deepEqual(d.cols.map(c => c.name), ['Id', 'Nombre', 'Saldo'])
assert.deepEqual([d.onlyColsA, d.onlyColsB], [['SoloA'], ['SoloB']])
assert.equal(d.same, 2) // Ana (igual) y Dani (NULL = NULL)
assert.deepEqual(d.changed.map(c => [c.a, c.b, c.cols.map(i => d.cols[i].name)]), [[1, 1, ['Saldo']]])
assert.deepEqual(d.onlyA, [2]); assert.deepEqual(d.onlyB, [2])

// llave compuesta
const C = diffRows(src(['a', 'b', 'v'], [[1, 'x', 1], [1, 'y', 2]]), src(['a', 'b', 'v'], [[1, 'y', 2], [1, 'x', 9]]), ['a', 'b'])
assert.equal(C.same, 1); assert.equal(C.changed.length, 1); assert.deepEqual(C.changed[0].cols, [2])

// llaves repetidas: se compara la primera y se cuenta el resto
const R = diffRows(src(['id', 'v'], [[1, 'a'], [1, 'b']]), src(['id', 'v'], [[1, 'a'], [1, 'z']]), ['id'])
assert.equal(R.same, 1); assert.equal(R.duplicateKeysA, 1); assert.equal(R.duplicateKeysB, 1)

// sin llave: conjuntos de filas completas, con cantidades
const S = diffRows(src(['a', 'b'], [[1, 'x'], [1, 'x'], [2, 'y'], [3, 'z']]), src(['a', 'b'], [[1, 'x'], [2, 'y'], [2, 'y'], [4, 'w']]), [])
assert.equal(S.same, 2); assert.deepEqual(S.onlyA, [1, 3]); assert.deepEqual(S.onlyB, [2, 3]); assert.equal(S.changed.length, 0)
// la misma tabla comparada consigo misma: todo igual
assert.equal(diffRows(A, A, []).same, 4)
assert.equal(diffRows(A, A, ['Id']).same, 4)
// llave que no existe en el resultado: se compara sin llave
assert.deepEqual(diffRows(A, A, ['nada']).keys, [])
// vacíos
assert.deepEqual(diffRows(src(['a'], []), src(['a'], [[1]]), ['a']).onlyB, [0])

console.log('rowdiff: ok')
