/// <reference types="node" />
// Pruebas de las guardas contra sentencias destructivas. Ejecutar: npm test
import assert from 'node:assert/strict'
import { describe, findDestructive, needsConfirmation, severe } from './guard.ts'

const kinds = (sql: string) => findDestructive(sql).map(f => `${f.kind}${f.noWhere ? '!' : ''}${f.target ? ':' + f.target : ''}`)

// DELETE y UPDATE: con y sin WHERE
assert.deepEqual(kinds('DELETE FROM dbo.Clientes'), ['delete!:dbo.Clientes'])
assert.deepEqual(kinds('DELETE FROM dbo.Clientes WHERE id = 5'), ['delete:dbo.Clientes'])
assert.deepEqual(kinds('delete dbo.Clientes where id = 5'), ['delete:dbo.Clientes'])
assert.deepEqual(kinds('UPDATE t SET a = 1'), ['update!:t'])
assert.deepEqual(kinds('UPDATE [dbo].[Mi Tabla] SET a = 1 WHERE b = 2'), ['update:dbo.Mi Tabla'])
assert.deepEqual(kinds('UPDATE TOP (10) t SET a = 1'), ['update!:t'])
assert.deepEqual(kinds('DELETE TOP (5) FROM t WHERE x = 1'), ['delete:t'])
assert.deepEqual(kinds('UPDATE a SET x = b.x FROM a JOIN b ON a.id = b.id WHERE b.ok = 1'), ['update:a'])
assert.deepEqual(kinds('UPDATE a SET x = b.x FROM a JOIN b ON a.id = b.id'), ['update!:a'])

// el WHERE de una subconsulta no cuenta como filtro de la sentencia
assert.deepEqual(kinds('UPDATE t SET a = (SELECT MAX(x) FROM u WHERE u.id = 1)'), ['update!:t'])
assert.deepEqual(kinds('DELETE FROM t WHERE id IN (SELECT id FROM u)'), ['delete:t'])

// varias sentencias: cada una se evalúa por separado y el WHERE de una no tapa a la otra
assert.deepEqual(kinds('DELETE FROM a; DELETE FROM b WHERE x = 1'), ['delete!:a', 'delete:b'])
assert.deepEqual(kinds('DELETE FROM a\nSELECT * FROM b WHERE x = 1'), ['delete!:a'])
assert.deepEqual(kinds('BEGIN TRAN\nUPDATE t SET a = 1\nWHERE id = 2\nCOMMIT'), ['update:t'])
assert.deepEqual(kinds('IF 1 = 1 BEGIN DELETE FROM t END'), ['delete!:t'])

// TRUNCATE, DROP, MERGE
assert.deepEqual(kinds('TRUNCATE TABLE dbo.Log'), ['truncate:dbo.Log'])
assert.deepEqual(kinds('DROP TABLE IF EXISTS dbo.Viejo'), ['drop:dbo.Viejo'])
assert.deepEqual(kinds('DROP PROCEDURE dbo.p'), ['drop:dbo.p'])
assert.deepEqual(kinds('MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = 1;'), ['merge:t'])

// tablas temporales y variables de tabla no se avisan
assert.deepEqual(kinds('DROP TABLE #tmp'), [])
assert.deepEqual(kinds('DELETE FROM #tmp'), [])
assert.deepEqual(kinds('TRUNCATE TABLE #tmp'), [])
assert.deepEqual(kinds('UPDATE @t SET a = 1'), [])

// no son sentencias: texto, comentarios, cascadas, triggers, UPDATE STATISTICS, UPDATE(col)
assert.deepEqual(kinds("SELECT 'DELETE FROM t'"), [])
assert.deepEqual(kinds('-- DELETE FROM t\nSELECT 1'), [])
assert.deepEqual(kinds('/* DROP TABLE x */ SELECT 1'), [])
assert.deepEqual(kinds('ALTER TABLE a ADD CONSTRAINT fk FOREIGN KEY (x) REFERENCES b(id) ON DELETE CASCADE ON UPDATE CASCADE'), [])
assert.deepEqual(kinds('UPDATE STATISTICS dbo.t'), [])
assert.deepEqual(kinds('SELECT * FROM t WHERE c = 1'), [])
assert.deepEqual(kinds('SELECT [delete], [drop] FROM t'), [])

// crear o modificar un procedimiento, función, trigger o vista no ejecuta lo que lleva dentro
assert.deepEqual(kinds('CREATE PROCEDURE p AS BEGIN DELETE FROM t END'), [])
assert.deepEqual(kinds('ALTER PROC p AS UPDATE t SET a = 1'), [])
assert.deepEqual(kinds('CREATE TRIGGER tr ON t AFTER INSERT, UPDATE, DELETE AS DELETE FROM x'), [])
assert.deepEqual(kinds('CREATE OR ALTER VIEW v AS SELECT 1 AS a'), [])

// modos
const fs = findDestructive('DELETE FROM a WHERE id = 1; DELETE FROM b; DROP TABLE c')
assert.equal(needsConfirmation(fs, 'off').length, 0)
assert.equal(needsConfirmation(fs, 'all').length, 3)
assert.deepEqual(needsConfirmation(fs, 'unfiltered').map(f => f.target), ['b', 'c'])
assert.equal(needsConfirmation(findDestructive('UPDATE t SET a = 1 WHERE id = 1'), 'unfiltered').length, 0)
assert.ok(severe(fs)); assert.ok(!severe(findDestructive('DELETE FROM t WHERE id = 1')))

assert.match(describe(findDestructive('DELETE FROM t')[0]), /DELETE sin WHERE en t: afecta TODAS/)
assert.match(describe(findDestructive('DROP TABLE t')[0]), /DROP en t/)

// SQL dinámico con texto literal
assert.deepEqual(kinds("EXEC('DELETE FROM t')"), ['delete!:t'])
assert.deepEqual(kinds("EXEC ('DELETE FROM ' + 't WHERE id = 1')"), ['delete:t'])
assert.deepEqual(kinds("EXEC sp_executesql N'UPDATE t SET a = ''x'' WHERE id = 1'"), ['update:t'])
assert.deepEqual(kinds('EXEC(@sql)'), []) // texto desconocido: no se puede ver
assert.ok(findDestructive("EXEC('DROP TABLE x')")[0].dynamic)
assert.match(describe(findDestructive("EXEC('DELETE FROM t')")[0]), /SQL dinámico/)

// consulta de conteo: solo para UPDATE/DELETE simples
const cnt = (sql: string) => findDestructive(sql)[0].countSql
assert.equal(cnt('DELETE FROM dbo.Clientes'), 'SELECT COUNT_BIG(*) FROM [dbo].[Clientes]')
assert.equal(cnt("DELETE FROM dbo.Clientes WHERE id = 5 AND n = 'a;b'"), "SELECT COUNT_BIG(*) FROM [dbo].[Clientes] WHERE id = 5 AND n = 'a;b'")
assert.equal(cnt('UPDATE [Mi Tabla] SET a = 1 WHERE b = 2; SELECT 1'), 'SELECT COUNT_BIG(*) FROM [Mi Tabla] WHERE b = 2')
assert.equal(cnt('UPDATE a SET x = 1 FROM a JOIN b ON a.id = b.id'), undefined)
assert.equal(cnt('DELETE TOP (5) FROM t'), undefined)
assert.equal(cnt('DELETE FROM t OUTPUT deleted.* WHERE x = 1'), undefined)
assert.match(describe(findDestructive('DELETE FROM t')[0], 12345), /TODAS las filas \(12.345 filas ahora\)/)

console.log('guard: ok')

// CASE … END dentro del SET no corta la sentencia: el WHERE posterior cuenta
{
  const f = findDestructive("UPDATE t SET a = CASE WHEN b IN ('x') THEN GETDATE() ELSE a END WHERE id = 1")
  assert.equal(f.length, 1)
  assert.equal(f[0].noWhere, false)
}

// ALTER PROCEDURE en un lote posterior a un GO: lo de dentro no se ejecuta
assert.deepEqual(kinds("SELECT 1\nGO\nALTER PROCEDURE p AS BEGIN UPDATE t SET a = 1 WHERE b = 2 END\nGO\n"), [])
