/// <reference types="node" />
// Prueba de humo del autocompletado y el hover. Ejecutar: npm test (Node con type stripping, sin frameworks).
import assert from 'node:assert/strict'
import { aliasFor, complete, crossDbNames, detectDbRef, hover, type Catalog, type Col } from './intellisense.ts'
import { inCommentOrString } from './lexer.ts'

const col = (name: string, type: string, nullable = true, pk = false): Col => ({ name, type, nullable, pk })
const cat: Catalog = {
  tables: [
    { schema: 'dbo', name: 'CatClientes', kind: 'Table', cols: [col('Id', 'int', false, true), col('Nombre', 'varchar(50)'), col('Activo', 'bit', false)] },
    { schema: 'dbo', name: 'Ventas', kind: 'Table', cols: [col('Id', 'int', false, true), col('ClienteId', 'int'), col('Total', 'decimal(10,2)')] },
    { schema: 'sales', name: 'Orders', kind: 'View', cols: [col('OrderId', 'int')] },
  ],
  routines: [
    { schema: 'dbo', name: 'GetCliente', kind: 'Procedure', params: [{ name: '@Id', type: 'int', out: false }, { name: '@Total', type: 'int', out: true }] },
    { schema: 'dbo', name: 'fnTotal', kind: 'Function', params: [{ name: '@x', type: 'int', out: false }] },
  ],
  databases: ['Otra', 'master'],
}

/** "|" marca el cursor */
const at = (sqlWithCursor: string) => {
  const i = sqlWithCursor.indexOf('|')
  return complete(sqlWithCursor.replace('|', ''), i, cat)
}
const labels = (items: { label: string }[]) => items.map(i => i.label)
const has = (items: { label: string }[], ...ls: string[]) => ls.forEach(l => assert.ok(labels(items).includes(l), `falta "${l}" en [${labels(items).slice(0, 12)}]`))
const lacks = (items: { label: string }[], ...ls: string[]) => ls.forEach(l => assert.ok(!labels(items).includes(l), `sobra "${l}"`))

// alias. → columnas de esa tabla
has(at('SELECT cc.| FROM CatClientes cc'), 'Id', 'Nombre', 'Activo')
lacks(at('SELECT cc.| FROM CatClientes cc'), 'Total', 'FROM')
// con JOIN, "c." solo ofrece las columnas de c, y sin calificar van calificadas por alias
has(at('SELECT * FROM CatClientes c JOIN Ventas v ON c.|'), 'Nombre')
lacks(at('SELECT * FROM CatClientes c JOIN Ventas v ON c.|'), 'Total')
const joined = at('SELECT | FROM CatClientes c JOIN Ventas v ON c.Id = v.ClienteId')
assert.equal(joined.find(i => i.label === 'Nombre' && i.detail?.startsWith('CatClientes'))?.insert, 'c.Nombre')
// una sola tabla: sin calificar; SELECT ofrece sus keywords
const single = at('SELECT | FROM CatClientes')
assert.equal(single.find(i => i.label === 'Nombre')?.insert, undefined)
has(single, 'DISTINCT', 'TOP')
// FROM → tablas con alias corto, y bases de datos
const from = at('SELECT * FROM |')
assert.equal(from.find(i => i.label === 'dbo.CatClientes')?.insert, 'CatClientes cc')
assert.equal(from.find(i => i.label === 'sales.Orders')?.insert, 'sales.Orders ord')
assert.equal(from.find(i => i.label === 'Otra')?.insert, 'Otra..')
// UPDATE no admite alias pegado al nombre
assert.equal(at('UPDATE |').find(i => i.label === 'dbo.CatClientes')?.insert, 'CatClientes')
// palabra a medio escribir: el contexto es el de su inicio
has(at('SELECT * FROM CatClientes WHE|'), 'WHERE', 'JOIN')
has(at('SELECT * FROM CatClientes c JOIN Ventas v |'), 'ON')
// después de una tabla completa
has(at('SELECT * FROM CatClientes |'), 'JOIN', 'WHERE', 'GROUP BY')
lacks(at('DELETE FROM CatClientes |'), 'GROUP BY')
// DELETE / INSERT / TRUNCATE
assert.deepEqual(labels(at('DELETE |')), ['FROM'])
assert.deepEqual(labels(at('INSERT |')), ['INTO'])
has(at('TRUNCATE TABLE |'), 'dbo.CatClientes')
// INSERT INTO tabla → snippet; con paréntesis → columnas
const ins = at('INSERT INTO CatClientes |')
assert.equal(ins[0].kind, 'snippet')
assert.ok(ins[0].insert?.includes('VALUES') && ins[0].insert.includes("'${2}'"), ins[0].insert)
has(at('INSERT INTO CatClientes (|'), 'Id', 'Nombre')
// UPDATE ... SET → snippet y columnas con "col = valor"
const set = at('UPDATE CatClientes SET |')
assert.equal(set[0].kind, 'snippet')
assert.equal(set.find(i => i.label === 'Activo')?.insert, 'Activo = ${1:0}')
// EXEC
has(at('EXEC |'), 'dbo.GetCliente')
lacks(at('EXEC |'), 'dbo.fnTotal')
const exec = at('EXEC GetCliente |')
assert.equal(exec[0].kind, 'snippet')
assert.equal(exec[0].insert, '@Id = ${1:0},\n    @Total = @Total OUTPUT')
assert.equal(exec[0].leading, 'DECLARE @Total int\n\n')
// función: parámetros en orden, sin duplicar el ")" que el editor ya cerró
assert.equal(at('SELECT dbo.fnTotal(|').find(i => i.kind === 'snippet')?.insert, '${1:0})')
assert.equal(at('SELECT dbo.fnTotal(|)').find(i => i.kind === 'snippet')?.insert, '${1:0}')
// SELECT * y alias.* se expanden
assert.equal(at('SELECT *| FROM CatClientes').find(i => i.kind === 'snippet')?.insert, 'Id,\n    Nombre,\n    Activo')
assert.equal(at('SELECT c.*| FROM CatClientes c JOIN Ventas v ON c.Id = v.ClienteId')[0].insert, 'c.Id,\n    c.Nombre,\n    c.Activo')
// WHERE ofrece condiciones completas por tipo
const where = at('SELECT * FROM CatClientes WHERE |')
has(where, 'Nombre', 'Nombre = ...', "Nombre LIKE '%...%'", 'Nombre IS NULL')
lacks(where, 'Id IS NULL') // Id no es nullable
// variables y parámetros declarados en el script
has(at('DECLARE @x INT, @n VARCHAR(10)\nSELECT @|'), '@x', '@n')
has(at('CREATE PROCEDURE p @a INT = 1, @b VARCHAR(5) AS SELECT @|'), '@a', '@b')
// tablas declaradas en el script se tratan como tablas más
has(at('DECLARE @t TABLE (A INT, B VARCHAR(5))\nSELECT t.| FROM @t t'), 'A', 'B')
has(at('CREATE TABLE #tmp (X INT NOT NULL, Y INT)\nSELECT | FROM #tmp'), 'X', 'Y')
// sentencias separadas: lo de la anterior no cuenta
lacks(at('SELECT * FROM Ventas;\nSELECT | FROM CatClientes'), 'Total')
lacks(at('SELECT * FROM Ventas\nGO\nSELECT | FROM CatClientes'), 'Total')
// referencias a otras bases
assert.deepEqual(detectDbRef('SELECT * FROM Otra..', 20), { db: 'Otra', schema: 'dbo' })
assert.deepEqual(detectDbRef('SELECT * FROM Otra.sales.', 25), { db: 'Otra', schema: 'sales' })
assert.equal(detectDbRef('SELECT cc.', 10), null)
assert.deepEqual(crossDbNames('SELECT * FROM Otra..Cliente c JOIN B.sales.X x ON 1=1'), ['Otra', 'B'])
assert.equal(aliasFor('CatClientes'), 'cc')
assert.equal(aliasFor('CLIENTES'), 'cl')
assert.equal(aliasFor('AgentesSucursales'), 'asu') // "as" es reservada
assert.equal(aliasFor('tbl_user_roles'), 'tur')
// comentarios y cadenas
assert.ok(inCommentOrString('SELECT 1 -- hola', 16))
assert.ok(inCommentOrString("SELECT 'ab", 10))
assert.ok(inCommentOrString('SELECT /* x', 11))
assert.ok(!inCommentOrString("SELECT 'ab' ", 12))
assert.ok(!inCommentOrString('-- a\nSELECT ', 12))

// hover
const hv = (s: string) => hover(s.replace('|', ''), s.indexOf('|'), cat)
const sql = 'SELECT cc.Nombre, Total FROM CatClientes cc JOIN Ventas v ON cc.Id = v.ClienteId'
assert.equal(hover(sql, sql.indexOf('CatClientes') + 2, cat)?.table?.name, 'CatClientes')
assert.equal(hover(sql, sql.indexOf(' cc ') + 1, cat)?.kind, 'table') // el alias muestra la tabla
const hc = hover(sql, sql.indexOf('Nombre') + 1, cat)
assert.deepEqual([hc?.kind, hc?.col?.name, hc?.qualifier, hc?.col?.type], ['column', 'Nombre', 'cc', 'varchar(50)'])
assert.equal(hover(sql, sql.indexOf('Total') + 1, cat)?.table?.name, 'Ventas') // sin calificar pero inequívoca
assert.equal(hover(sql, sql.indexOf('SELECT') + 1, cat), null) // keyword
assert.equal(hover('SELECT Id FROM CatClientes c JOIN Ventas v ON 1=1', 8, cat), null) // ambigua entre dos tablas
assert.equal(hv('EXEC dbo.GetCli|ente @Id = 1')?.routine?.name, 'GetCliente')
assert.equal(hv('EXEC GetCliente @I|d = 1')?.param?.name, '@Id')
assert.equal(hv('SELECT dbo.fnT|otal(1)')?.routine?.kind, 'Function')
assert.equal(hv('DECLARE @x INT\nSELECT @|x')?.col?.type, 'INT')
assert.equal(hv('DECLARE @t TABLE (A INT)\nSELECT * FROM @|t')?.table?.cols[0].name, 'A')

console.log('intellisense: ok')
