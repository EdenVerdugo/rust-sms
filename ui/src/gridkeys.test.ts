/// <reference types="node" />
// Pruebas de la elección de llave para editar en la grilla. Ejecutar: npm test
import assert from 'node:assert/strict'
import { pickKeys } from './gridkeys.ts'

assert.deepEqual(pickKeys(['Id'], ['Otro'], ['X']), { names: ['Id'], kind: 'pk' }) // la primaria siempre manda
assert.deepEqual(pickKeys([], ['Id'], ['Codigo']), { names: ['Codigo'], kind: 'saved' }) // lo elegido gana sobre IDENTITY
assert.deepEqual(pickKeys([], ['Id'], []), { names: ['Id'], kind: 'identity' })
assert.equal(pickKeys([], [], []), null)

console.log('gridkeys: ok')
