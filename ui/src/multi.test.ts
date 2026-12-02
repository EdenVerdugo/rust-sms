/// <reference types="node" />
// Pruebas de la ejecución en varios servidores. Ejecutar: npm test
import assert from 'node:assert/strict'
import { connKey, summary, targetKey, uniqueTargets } from './multi.ts'

assert.equal(targetKey({ profileId: 'p1', db: 'ventas' }), 'p1::ventas')
assert.equal(connKey('t3', { profileId: 'p1', db: 'ventas' }), 't3::p1::ventas')
assert.ok(connKey('t3', { profileId: 'p', db: 'd' }).startsWith('t3::')) // el backend cierra por este prefijo

assert.deepEqual(uniqueTargets([{ profileId: 'a', db: 'x' }, { profileId: 'b', db: 'x' }, { profileId: 'a', db: 'x' }]).map(targetKey), ['a::x', 'b::x'])


assert.equal(summary(3, 0), '3 de 3 correctos')
assert.equal(summary(4, 1, 1), '2 de 4 correctos · 1 con error · 1 cancelados')

console.log('multi: ok')
