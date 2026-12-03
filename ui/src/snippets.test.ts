/// <reference types="node" />
// Pruebas de los snippets propios. Ejecutar: npm test
import assert from 'node:assert/strict'
import { expand, filterSnippets, parseSnippets, serializeSnippets, toPlain, today, validate, type Snippet } from './snippets.ts'

const d = new Date(2026, 11, 2) // 2 de diciembre de 2026
assert.equal(today(d), '2026-12-02')

// expand: $DATE y selección en el primer tabstop
assert.equal(expand("SELECT '$DATE'", '', d), "SELECT '2026-12-02'")
assert.equal(expand('SELECT * FROM $1 WHERE $2', 'Clientes', d), 'SELECT * FROM Clientes WHERE $2') // solo $1
assert.equal(expand('SELECT * FROM ${1:tabla} WHERE ${2:1=1}', 'Clientes', d), 'SELECT * FROM Clientes WHERE ${2:1=1}')
assert.equal(expand('SELECT $10', 'x', d), 'SELECT $10') // $10 no es $1
assert.equal(expand('SELECT * FROM $1', 'a$b}c', d), 'SELECT * FROM a\$b\}c') // la selección no se interpreta como sintaxis
assert.equal(expand('SELECT * FROM $1', '', d), 'SELECT * FROM $1') // sin selección queda el tabstop

// toPlain
assert.equal(toPlain('SELECT * FROM ${1:tabla} WHERE $2 -- $DATE$0', d), 'SELECT * FROM tabla WHERE  -- 2026-12-02')

// validate
const a: Snippet = { id: '1', name: 'Duplicados', prefix: 'dup', sql: 'SELECT 1' }
assert.equal(validate([a], { ...a, name: ' ' }), 'Escribe un nombre.')
assert.equal(validate([a], { ...a, sql: '' }), 'Escribe el SQL.')
assert.match(validate([a], { ...a, prefix: 'a b' })!, /espacios/)
assert.match(validate([a], { id: '2', name: 'Otro', prefix: 'DUP', sql: 'x' })!, /ya lo usa/) // sin distinguir mayúsculas
assert.equal(validate([a], { ...a, name: 'Editado' }), null) // el mismo snippet puede conservar su prefijo
assert.equal(validate([a], { id: '2', name: 'Otro', prefix: '', sql: 'x' }), null) // sin prefijo no choca

// filtro
assert.deepEqual(filterSnippets([a], 'dupl SELECT').map(s => s.id), ['1'])
assert.deepEqual(filterSnippets([a], 'zzz'), [])

// guardado
assert.deepEqual(parseSnippets(serializeSnippets([a])), [a])
assert.deepEqual(parseSnippets('{no es json'), [])
assert.deepEqual(parseSnippets(null), [])

console.log('snippets: ok')
