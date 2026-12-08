/// <reference types="node" />
// Pruebas del modo solo lectura. Ejecutar: npm test
import assert from 'node:assert/strict'
import { ReadOnlyGuard, writeFindings } from './readonly.ts'

const writes = (sql: string) => writeFindings(sql).map(h => h.what)
const ok = (sql: string) => assert.deepEqual(writes(sql), [], `debería poder ejecutarse: ${sql}`)
const blocked = (sql: string, what: string) => assert.ok(writes(sql).some(x => x.startsWith(what)), `debería bloquear «${what}»: ${sql} → ${writes(sql)}`)

// lecturas
ok('SELECT * FROM dbo.T WHERE a = 1')
ok('SELECT a, b FROM t JOIN u ON u.id = t.id ORDER BY 1')
ok('WITH c AS (SELECT 1 AS x) SELECT * FROM c')
ok('SET STATISTICS IO ON; SET SHOWPLAN_XML ON; USE master; DECLARE @a INT = 1')
ok('SELECT * FROM sys.objects; SELECT @@VERSION')
ok('EXEC sp_help N\'dbo.T\'')
ok('EXEC dbo.sp_who2')
ok('EXEC @rc = sp_helptext \'dbo.p\'')
ok('BEGIN TRAN; SELECT 1; ROLLBACK')

// escrituras
blocked('INSERT INTO dbo.T (a) VALUES (1)', 'INSERT en dbo.T')
blocked('INSERT dbo.T SELECT 1', 'INSERT en dbo.T')
blocked('UPDATE dbo.T SET a = 1', 'UPDATE de dbo.T')
blocked('UPDATE TOP (10) t SET a = 1 WHERE b = 2', 'UPDATE de t')
blocked('DELETE FROM dbo.T WHERE a = 1', 'DELETE de dbo.T')
blocked('DELETE TOP (5) FROM [dbo].[T]', 'DELETE de [dbo].[T]')
blocked('MERGE dbo.T AS x USING s ON s.id = x.id WHEN MATCHED THEN UPDATE SET a = 1;', 'MERGE en dbo.T')
blocked('TRUNCATE TABLE dbo.T', 'TRUNCATE de dbo.T')
blocked('DROP TABLE dbo.T', 'DROP TABLE')
blocked('CREATE TABLE dbo.T (a INT)', 'CREATE TABLE')
blocked('ALTER TABLE dbo.T ADD b INT', 'ALTER TABLE')
blocked('CREATE OR ALTER PROCEDURE dbo.p AS SELECT 1', 'CREATE')
blocked('CREATE INDEX ix ON dbo.T (a)', 'CREATE INDEX')
blocked('SELECT a INTO dbo.Copia FROM dbo.T', 'SELECT … INTO dbo.Copia')
blocked('GRANT SELECT ON dbo.T TO x', 'GRANT')
blocked('\nDBCC CHECKDB', 'DBCC')
blocked('EXEC dbo.usp_Procesar @a = 1', 'EXEC dbo.usp_Procesar')
blocked("EXEC ('DELETE FROM t')", 'EXEC (cadena)')
blocked('EXEC @sql', 'EXEC @sql')
blocked('EXEC sp_executesql N\'DELETE FROM t\'', 'EXEC sp_executesql')
blocked('SELECT 1; DELETE FROM t', 'DELETE de t') // una escritura escondida entre lecturas

// no son escrituras: #temporales, variables tabla, eventos de trigger, ON DELETE CASCADE, palabras como columnas
ok('CREATE TABLE #t (a INT); INSERT INTO #t VALUES (1); UPDATE #t SET a = 2; DELETE FROM #t; DROP TABLE #t')
ok('DROP TABLE IF EXISTS #t; SELECT a INTO #t FROM dbo.T; TRUNCATE TABLE #t')
ok('DECLARE @t TABLE (a INT); INSERT INTO @t VALUES (1); DELETE FROM @t')
ok('SELECT 1 FROM dbo.T WHERE Backup = 1')
ok('EXECUTE AS USER = \'x\'')
assert.deepEqual(writes('CREATE TRIGGER x ON t AFTER INSERT, UPDATE, DELETE AS SELECT 1').filter(x => !x.startsWith('CREATE')), [])
assert.deepEqual(writes('ALTER TABLE x ADD CONSTRAINT fk FOREIGN KEY (a) REFERENCES y (a) ON DELETE CASCADE ON UPDATE CASCADE').filter(x => !x.startsWith('ALTER')), [])

// el guardián decide por perfil: explícito, el de la pestaña o el activo
const g = new ReadOnlyGuard()
g.setProfiles([{ id: 'prod', name: 'Difarmer-Web', read_only: true }, { id: 'dev', name: 'Local' }])
g.setPrimary('prod')
assert.equal(g.check('t1', 'SELECT 1'), null)
assert.match(g.check('t1', 'DELETE FROM t')!, /«Difarmer-Web» de solo lectura: no se permite DELETE de t/)
assert.equal(g.check('t1', 'DELETE FROM t', 'dev'), null) // perfil explícito distinto
g.setTab('t2', 'dev')
assert.equal(g.check('t2', 'DELETE FROM t'), null) // la pestaña usa otro servidor
g.setTab('t2', null)
assert.ok(g.check('t2', 'DELETE FROM t')) // vuelve al activo
g.setPrimary('dev')
assert.equal(g.check('t1', 'DELETE FROM t'), null)
assert.equal(new ReadOnlyGuard().check('x', 'DROP TABLE t'), null) // sin perfiles marcados no se bloquea nada
console.log('readonly: ok')
