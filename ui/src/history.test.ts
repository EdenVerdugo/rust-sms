/// <reference types="node" />
// Pruebas del historial de consultas. Ejecutar: npm test
import assert from 'node:assert/strict'
import { addEntry, filterEntries, MAX_ENTRIES, MAX_SQL, parseHistory, preview, serializeHistory, when, type Entry } from './history.ts'

const e = (sql: string, extra: Partial<Entry> = {}): Entry => ({ sql, at: 1, server: 'Local', db: 'master', ms: 5, rows: 1, ...extra })

// lo más reciente primero; repetir la misma consulta seguida no duplica
let l: Entry[] = []
l = addEntry(l, e('SELECT 1'))
l = addEntry(l, e('SELECT 2'))
l = addEntry(l, e('SELECT 2', { at: 9, ms: 7 }))
assert.deepEqual(l.map(x => x.sql), ['SELECT 2', 'SELECT 1'])
assert.equal(l[0].at, 9)
l = addEntry(l, e('SELECT 2', { db: 'otra' })) // otra base: es otra entrada
assert.equal(l.length, 3)
l = addEntry(l, e('SELECT 1')) // no es la inmediata anterior: se repite
assert.equal(l.length, 4)

// tope de entradas y de tamaño
let g: Entry[] = []
for (let i = 0; i < MAX_ENTRIES + 20; i++) g = addEntry(g, e('SELECT ' + i))
assert.equal(g.length, MAX_ENTRIES)
assert.equal(g[0].sql, 'SELECT ' + (MAX_ENTRIES + 19))
assert.equal(addEntry([], e('x'.repeat(MAX_SQL + 10)))[0].sql.length, MAX_SQL)

// búsqueda: todas las palabras, sin mayúsculas, también en base y servidor
const h = [e('SELECT * FROM Clientes'), e('UPDATE Ventas SET a=1', { db: 'PVGI' }), e('select 1', { server: 'Prod' })]
assert.equal(filterEntries(h, '').length, 3)
assert.deepEqual(filterEntries(h, 'clientes select').map(x => x.sql), ['SELECT * FROM Clientes'])
assert.deepEqual(filterEntries(h, 'pvgi').map(x => x.sql), ['UPDATE Ventas SET a=1'])
assert.deepEqual(filterEntries(h, 'PROD').map(x => x.sql), ['select 1'])
assert.equal(filterEntries(h, 'zzz').length, 0)

// vista previa y fechas
assert.equal(preview('\n  \n  SELECT 1\nFROM t'), 'SELECT 1')
assert.equal(preview('a'.repeat(200)).length, 121)
const now = new Date(2026, 11, 2, 15, 0).getTime()
assert.match(when(new Date(2026, 11, 2, 9, 5).getTime(), now), /^hoy 09:05$/)
assert.match(when(new Date(2026, 11, 1, 23, 59).getTime(), now), /^ayer 23:59$/)
assert.match(when(new Date(2026, 10, 20, 8, 0).getTime(), now), /2026/)

// guardado: ida y vuelta, y un archivo dañado no rompe
assert.deepEqual(parseHistory(serializeHistory(h)), h)
assert.deepEqual(parseHistory('{no es json'), [])
assert.deepEqual(parseHistory(null), [])
assert.deepEqual(parseHistory('{"v":2,"entries":[]}'), [])

console.log('history: ok')
