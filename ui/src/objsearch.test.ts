/// <reference types="node" />
// Pruebas de la búsqueda de objetos. Ejecutar: npm test
import assert from 'node:assert/strict'
import { kindOf, likePattern, searchSql, toHit } from './objsearch.ts'

// el texto se busca literal: comodines de LIKE y comillas escapados
assert.equal(likePattern('a%b_c[d]\\e'), "N'%a\\%b\\_c\\[d]\\\\e%'")
assert.equal(likePattern("o'brien"), "N'%o''brien%'")

assert.equal(searchSql('db', '   ', []), null)
const all = searchSql('mi]db', 'cliente', [])!
assert.match(all, /\[mi\]\]db\]\.sys\.objects/)
assert.match(all, /'Name'/); assert.match(all, /'Column'/); assert.match(all, /'Body'/)
assert.match(all, /TOP 500/)
assert.match(all, /o\.type IN \('U','V','P','FN','IF','TF'\)/)

// por tipo: un procedimiento no tiene columnas; una tabla no tiene cuerpo
const proc = searchSql('db', 'x', ['Procedure'])!
assert.ok(!proc.includes("'Column'")); assert.match(proc, /'Body'/)
const tab = searchSql('db', 'x', ['Table'])!
assert.ok(!tab.includes("'Body'")); assert.match(tab, /'Column'/)
assert.match(searchSql('db', 'x', ['Function'])!, /IN \('FN','IF','TF'\)/)

assert.deepEqual(toHit(['dbo', 'Clientes', 'U ', 'Column', 'Nombre']), { schema: 'dbo', name: 'Clientes', kind: 'Table', match: 'Column', detail: 'Nombre' })
assert.equal(toHit(['dbo', 'f', 'TF', 'Body', null]).kind, 'Function')
assert.equal(kindOf('IF'), 'Function')

console.log('objsearch: ok')
