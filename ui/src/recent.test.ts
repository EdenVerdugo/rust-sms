/// <reference types="node" />
// Prueba de la lista de archivos recientes. Ejecutar: npm test
import assert from 'node:assert/strict'
import { addRecent, MAX_RECENT, removeRecent, shortDir } from './recent.ts'

assert.deepEqual(addRecent([], 'C:\\a.sql'), ['C:\\a.sql'])
assert.deepEqual(addRecent(['C:\\a.sql', 'C:\\b.sql'], 'C:\\b.sql'), ['C:\\b.sql', 'C:\\a.sql']) // el repetido sube al principio
assert.deepEqual(addRecent(['C:\\a.sql'], 'c:/A.SQL'), ['c:/A.SQL']) // mismas ruta en otra forma: no se duplica
const many = Array.from({ length: MAX_RECENT + 5 }, (_, i) => `C:\\f${i}.sql`)
assert.equal(addRecent(many, 'C:\\nuevo.sql').length, MAX_RECENT)
assert.equal(addRecent(many, 'C:\\nuevo.sql')[0], 'C:\\nuevo.sql')
assert.deepEqual(removeRecent(['C:\\a.sql', 'C:\\b.sql'], 'c:\\A.sql'), ['C:\\b.sql'])

assert.equal(shortDir('C:\\x\\y.sql'), 'C:\\x')
assert.equal(shortDir('C:\\work\\sql\\y.sql'), 'C:\\work\\sql')
assert.equal(shortDir('C:\\a\\b\\c\\d\\y.sql'), '…\\c\\d')
assert.equal(shortDir('y.sql'), '')

console.log('recent: ok')
