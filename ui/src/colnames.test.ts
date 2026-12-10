/// <reference types="node" />
import assert from 'node:assert/strict'
import { NO_NAME, nameColumns } from './colnames.ts'

const run = nameColumns

// el caso real: variables sin alias, y la sentencia siguiente sin «;» no entra en la lista
assert.deepEqual(run("DECLARE @r BIT, @m VARCHAR(300)\nEXEC p 'a', 'b', @r OUTPUT, @m OUTPUT\nSELECT @r, @m", [['', '']]), [['@r', '@m']])
assert.deepEqual(run('SELECT @r\nEXEC p 1, 2', [['']]), [['@r']])
// alias del servidor se respetan; expresiones sin alias quedan sin nombre; mezcla
assert.deepEqual(run('SELECT @r AS ok, @m, 1, @a + 1 FROM t', [['ok', '', '', '', '']]), [['ok', NO_NAME, NO_NAME, NO_NAME, NO_NAME]]) // columnas ≠ items: no se infiere
// un EXEC devolvió su propio result set además del SELECT: no se infiere
assert.deepEqual(run('EXEC p\nSELECT @r', [['', ''], ['']]), [[NO_NAME, NO_NAME], [NO_NAME]])
assert.deepEqual(run('SELECT @r AS ok, @m, 1, @a + 1 FROM t', [['ok', '', '', '']]), [['ok', '@m', NO_NAME, NO_NAME]])
// cadenas/comentarios/subconsultas no engañan; dos result sets en orden
assert.deepEqual(run("SELECT (SELECT @x, @y), 'a,b' -- @z\nSELECT @q, COUNT(*) FROM t", [['', ''], ['', '']]), [[NO_NAME, NO_NAME], [NO_NAME, NO_NAME]]) // varios SELECT/result sets: no se infiere
assert.deepEqual(run('SELECT 1', [['']]), [[NO_NAME]])
console.log('colnames: ok')
