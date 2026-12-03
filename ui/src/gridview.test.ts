/// <reference types="node" />
// Pruebas del orden y filtro de la grilla. Ejecutar: npm test
import assert from 'node:assert/strict'
import { buildOrder, viewRows } from './gridview.ts'
import { arrayRows } from './rowstore.ts'

const types = ['int', 'string']
const rows = arrayRows([[3, 'b'], [null, 'a'], [10, 'C'], [2, null]])
const ids = (o: Int32Array | null) => (o ? [...o] : null)

assert.equal(buildOrder(rows, 4, types, null, ''), null) // sin filtro ni orden: se muestra el original
assert.deepEqual(ids(buildOrder(rows, 4, types, { c: 0, desc: false }, '')), [1, 3, 0, 2]) // numérico (10 después de 3) y NULL primero
assert.deepEqual(ids(buildOrder(rows, 4, types, { c: 0, desc: true }, '')), [2, 0, 3, 1]) // al descender el NULL queda al final
assert.deepEqual(ids(buildOrder(rows, 4, types, { c: 1, desc: false }, '')), [3, 1, 0, 2]) // texto sin distinguir mayúsculas: a, b, C
assert.deepEqual(ids(buildOrder(rows, 4, types, null, 'C')), [2]) // filtro: contiene, sin distinguir mayúsculas
assert.deepEqual(ids(buildOrder(rows, 4, types, null, '10')), [2]) // también busca en columnas numéricas
assert.deepEqual(ids(buildOrder(rows, 4, types, null, 'zzz')), [])
assert.deepEqual(ids(buildOrder(rows, 4, types, { c: 0, desc: false }, 'b')), [0]) // filtro y orden juntos

const v = viewRows(rows, buildOrder(rows, 4, types, { c: 0, desc: true }, '')!)
assert.equal(v.length, 4)
assert.deepEqual(v.row(0), [10, 'C'])
assert.equal(v.get(1, 1), 'b')
assert.deepEqual(v.slice(2, 9), [[2, null], [null, 'a']])

console.log('gridview: ok')
