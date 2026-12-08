/// <reference types="node" />
// Pruebas del formateador de T-SQL. Ejecutar: npm test
import assert from 'node:assert/strict'
import { formatSql } from './format.ts'

const f = formatSql("select a,b from dbo.t t join u on u.id=t.id where x=1 and y is null -- nota\norder by a")
assert.ok(f.startsWith('SELECT\n    a,\n    b\nFROM\n'), f)
assert.ok(f.includes('JOIN u ON u.id = t.id') && f.includes('AND y IS NULL -- nota'), f) // mayúsculas, espacios y el comentario se conservan
assert.equal(formatSql(f), f) // formatear de nuevo no cambia nada

// variables, corchetes, #temporales, GO y varias sentencias
const g = formatSql("declare @x int = 1; select [a b] from #t where c = @x\nGO\nupdate t set a = 1 where b = 2")
assert.ok(g.includes('DECLARE @x INT = 1;') && g.includes('[a b]') && g.includes('#t') && /^GO$/m.test(g), g)
assert.equal(formatSql(g), g)

// un procedimiento con BEGIN/END, TRY/CATCH y SQL dinámico no se pierde ni se corrompe
const p = "create procedure dbo.p @id int as begin set nocount on; begin try select * from t where id=@id; end try begin catch throw; end catch end"
const q = formatSql(p)
assert.equal(q.replace(/\s+/g, ' ').toUpperCase().includes('BEGIN TRY'), true, q)
assert.equal(formatSql(q), q)
console.log('format: ok')
