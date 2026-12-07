/// <reference types="node" />
// Pruebas de los snippets propios. Ejecutar: npm test
import assert from 'node:assert/strict'
import { exportSnippets, mergeImport, expand, filterSnippets, parseSnippets, parseVars, parseVarsText, serializeSnippets, toPlain, today, validate, varsToText, type Snippet } from './snippets.ts'

const d = new Date(2026, 11, 2) // 2 de diciembre de 2026
assert.equal(today(d), '2026-12-02')

// expand: $DATE y selección en el primer tabstop
assert.equal(expand("SELECT '$DATE'", '', d), "SELECT '2026-12-02'")
assert.equal(expand('SELECT * FROM $1 WHERE $2', 'Clientes', d), 'SELECT * FROM Clientes WHERE $2') // solo $1
assert.equal(expand('SELECT * FROM ${1:tabla} WHERE ${2:1=1}', 'Clientes', d), 'SELECT * FROM Clientes WHERE ${2:1=1}')
assert.equal(expand('SELECT $10', 'x', d), 'SELECT $10') // $10 no es $1
assert.equal(expand('SELECT * FROM $1', 'a$b}c', d), 'SELECT * FROM a\\$b\\}c') // la selección no se interpreta como sintaxis
assert.equal(expand('SELECT * FROM $1', '', d), 'SELECT * FROM $1') // sin selección queda el tabstop

// toPlain
assert.equal(toPlain('SELECT * FROM ${1:tabla} WHERE $2 -- $DATE$0', d), 'SELECT * FROM tabla WHERE  -- 2026-12-02')


// $TIME y variables propias
const v = { USUARIO: 'Eden $1}' }
const t = new Date(2026, 11, 2, 9, 5)
assert.equal(expand('-- $TIME $USUARIO', '', t, v), '-- 09:05 Eden \\$1\\}') // el valor no se interpreta como tabstop
assert.equal(toPlain('-- $USUARIO $DESCONOCIDO', t, v), '-- Eden $1} $DESCONOCIDO') // desconocida: se deja
assert.equal(expand('$USUARIOX', '', t, v), '$USUARIOX') // nombre completo, no prefijo
assert.deepEqual(parseVarsText('USUARIO = Eden\n\nX=a=b'), { USUARIO: 'Eden', X: 'a=b' })
assert.match(parseVarsText('sin igual') as string, /no válida/)
assert.match(parseVarsText('DATE = x') as string, /ya existe/)
assert.deepEqual(parseVarsText(varsToText(v)), v)
assert.deepEqual(parseVars(serializeSnippets([], v)), v)
assert.deepEqual(parseVars('{no es json'), {})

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

// importar / exportar
{
  const own: Snippet[] = [{ id: 'a', name: 'Uno', prefix: 'u', sql: 'SELECT 1' }]
  const file = exportSnippets([
    { id: 'x', name: 'Uno', prefix: 'u', sql: 'SELECT 1' }, // repetido
    { id: 'y', name: 'Otro', prefix: 'U', sql: 'SELECT 2' }, // prefijo en uso
    { id: 'z', name: 'Tres', prefix: 't', sql: 'SELECT 3' },
  ], { USUARIO: 'Eden' })
  const r = mergeImport(own, { OTRA: 'x' }, file)!
  assert.deepEqual([r.added, r.skipped, r.noPrefix, r.addedVars], [2, 1, 1, 1])
  assert.equal(r.list.length, 3)
  assert.equal(r.list[1].prefix, '')
  assert.deepEqual(r.vars, { OTRA: 'x', USUARIO: 'Eden' })
  assert.equal(mergeImport(own, {}, 'basura'), null)
}
