/// <reference types="node" />
// Prueba de humo del autocompletado y el hover. Ejecutar: npm test (Node con type stripping, sin frameworks).
import assert from 'node:assert/strict'
import { aliasFor, catalogIssues, complete, missingTables, nameAt, crossDbNames, detectDbRef, hover, type Catalog, type Col } from './intellisense.ts'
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

// SELECT ... INTO #tmp: columnas y tipos salen de la lista y de la tabla de origen
const into = 'SELECT v.Id, v.Total AS Monto, 1 X INTO #t FROM Ventas v;\nSELECT a.Monto FROM (SELECT t.Id FROM #t t) a'
const hi = hover(into, into.indexOf('t.Id') + 3, cat)
assert.deepEqual([hi?.kind, hi?.col?.name, hi?.table?.name], ['column', 'Id', '#t'])
assert.equal(hover(into, into.indexOf('t.Id') + 3, cat)?.col?.type, 'int')
console.log('into ok')

// CTE y tabla derivada: columnas desde su SELECT
const cte = 'WITH p AS (SELECT v.Id, v.Total T2 FROM Ventas v), q (X) AS (SELECT p.Id FROM p)\nSELECT * FROM p JOIN (SELECT c.Nombre, ROW_NUMBER() OVER (ORDER BY c.Id) RowNum FROM CatClientes c) a ON 1=1 JOIN q ON 1=1 WHERE p.T2 > 0 AND a.Nombre = q.X'
const hp = hover(cte, cte.indexOf('p.T2') + 3, cat)
assert.deepEqual([hp?.col?.name, hp?.col?.type, hp?.table?.kind], ['T2', 'decimal(10,2)', 'Derived'])
assert.equal(hover(cte, cte.indexOf('a.Nombre') + 3, cat)?.col?.type, 'varchar(50)')
assert.equal(hover(cte, cte.indexOf('a.Nombre') + 3, cat)?.table?.name, 'a')
assert.equal(hover(cte, cte.indexOf('q.X') + 2, cat)?.col?.type, 'int') // CTE sobre otro CTE, con lista de columnas
assert.equal(hover(cte, cte.indexOf('RowNum') + 2, cat)?.col?.name, 'RowNum')
console.log('cte ok')

// hover: tabla que no existe en el catálogo
{
  const h = (sql: string, word: string) => hover(sql, sql.indexOf(word) + 1, cat)
  assert.equal(h('SELECT * FROM dbo.NoExiste n', 'NoExiste')?.kind, 'missing')
  assert.equal(h('SELECT * FROM dbo.NoExiste n', 'NoExiste')?.full, 'dbo.NoExiste')
  assert.equal(h('SELECT * FROM dbo.Ventas v JOIN dbo.Fantasma f ON f.Id = v.Id', 'Fantasma')?.kind, 'missing')
  assert.equal(h('SELECT * FROM dbo.Ventas', 'Ventas')?.kind, 'table')
  assert.equal(h('SELECT * FROM Otra.dbo.Nada', 'Nada'), null) // otra base: no se sabe
  assert.equal(h('SELECT * INTO nueva FROM dbo.Ventas', 'nueva'), null) // SELECT INTO la crea
  assert.equal(h("SELECT TRIM('x' FROM Nombre) FROM dbo.Ventas", 'Nombre'), null)
  assert.equal(h('SELECT * FROM #t', '#t'), null)
  assert.equal(h('UPDATE v SET v.Total = 1 FROM dbo.Ventas v', 'v SET'), null) // alias de UPDATE
  assert.equal(h('INSERT INTO dbo.Fantasma (A) SELECT 1', 'Fantasma')?.kind, 'missing') // con lista de columnas
}

// missingTables: todas las tablas ausentes del texto
{
  const m = (sql: string) => missingTables(sql, cat).map(x => x.full)
  assert.deepEqual(m('SELECT * FROM dbo.Ventas v JOIN dbo.Fantasma f ON f.Id = v.Id; DELETE FROM dbo.Otra WHERE 1 = 1'), ['dbo.Fantasma', 'dbo.Otra'])
  assert.deepEqual(m('SELECT * FROM dbo.Ventas, dbo.Nada'), ['dbo.Nada'])
  assert.deepEqual(m('UPDATE v SET v.Total = 1 FROM dbo.Ventas v'), [])
  assert.deepEqual(m('SELECT * INTO #t FROM dbo.Ventas; SELECT * FROM #t'), [])
  assert.deepEqual(m('WITH c AS (SELECT 1 AS x) SELECT * FROM c'), [])
  assert.deepEqual(m('SELECT * FROM Otra.dbo.Nada'), [])
}

// nameAt: nombre con puntos bajo el cursor
{
  const q = (sql: string) => nameAt(sql.replace('|', ''), sql.indexOf('|'))
  assert.deepEqual(q('SELECT * FROM dbo.Ven|tas'), ['dbo', 'Ventas'])
  assert.deepEqual(q('SELECT * FROM d|bo.Ventas'), ['dbo', 'Ventas'])
  assert.deepEqual(q('SELECT * FROM [Otra].[dbo].[Ve|ntas]'), ['Otra', 'dbo', 'Ventas'])
  assert.deepEqual(q('EXEC dbo.GetClien|te @Id = 1'), ['dbo', 'GetCliente'])
  assert.equal(q('SELECT 1 + |2'), null)
}

// cursores: FETCH … FROM cursor no es una tabla que falte, y el cursor muestra las columnas de su SELECT
{
  const miss = (sql: string) => missingTables(sql, cat).map(x => x.full)
  const decl = "DECLARE curCheques CURSOR LOCAL FAST_FORWARD FOR\n  SELECT Id, ClienteId AS Cte, Total FROM dbo.Ventas WHERE Total > 0\nOPEN curCheques\n"
  const fetch = 'FETCH NEXT FROM curCheques INTO @nOrden, @cFactura, @CteDoc'
  const at = (sql: string, word: string, from = 0) => hover(sql, sql.indexOf(word, from) + 2, cat)

  // el caso reportado: ni con el cursor declarado ni sin declarar (global, o de otro lote) se avisa de una tabla inexistente
  assert.deepEqual(miss(decl + fetch), [])
  assert.deepEqual(miss(fetch), [])
  assert.deepEqual(miss('FETCH PRIOR FROM cur INTO @a; FETCH ABSOLUTE 3 FROM cur INTO @a; FETCH RELATIVE -1 FROM cur INTO @a; FETCH LAST FROM cur INTO @a'), [])
  assert.deepEqual(miss(decl + 'WHILE @@FETCH_STATUS = 0\nBEGIN\n  UPDATE dbo.Ventas SET Total = 1 WHERE Id = @nOrden\n  ' + fetch + '\nEND\nCLOSE curCheques DEALLOCATE curCheques'), [])
  // otros FROM que no llevan una tabla
  assert.deepEqual(miss("RESTORE DATABASE Otra FROM DISK = N'C:\\b.bak'"), [])
  assert.deepEqual(miss('REVOKE SELECT ON dbo.Ventas FROM bob'), [])
  assert.deepEqual(miss('DENY SELECT ON dbo.Ventas FROM bob, ana'), [])
  // y lo que sí es una tabla inexistente se sigue avisando, también justo después de un FETCH
  assert.deepEqual(miss(fetch + '\nSELECT * FROM dbo.Fantasma'), ['dbo.Fantasma'])
  assert.deepEqual(miss('REVOKE SELECT ON dbo.Ventas FROM bob\nSELECT * FROM dbo.Fantasma'), ['dbo.Fantasma'])
  assert.deepEqual(miss('SELECT * FROM dbo.Fantasma\nFETCH NEXT FROM cur INTO @a'), ['dbo.Fantasma'])

  // vistas del sistema: el catálogo solo trae objetos de usuario, pero sys.*, INFORMATION_SCHEMA.* y sysobjects existen siempre
  assert.deepEqual(miss('SELECT name FROM sys.tables t JOIN SYS.schemas s ON s.schema_id = t.schema_id'), [])
  assert.deepEqual(miss('SELECT * FROM [sys].[objects] o, Information_Schema.COLUMNS c'), [])
  assert.deepEqual(miss('SELECT * FROM sysobjects o JOIN syscolumns c ON c.id = o.id'), [])
  assert.deepEqual(miss('SELECT * FROM sys.tables; SELECT * FROM dbo.Fantasma'), ['dbo.Fantasma'])
  assert.deepEqual(miss('SELECT * FROM sysnoexiste'), ['sysnoexiste']) // lo demás se sigue avisando

  // el tooltip del cursor: sus columnas, con nombre de alias y tipo cuando es una columna directa
  const h = at(decl + fetch, 'curCheques', decl.length)
  assert.equal(h?.kind, 'table')
  assert.equal(h?.table?.kind, 'Cursor')
  assert.deepEqual(h?.table?.cols.map(c => `${c.name}:${c.type}`), ['Id:int', 'Cte:int', 'Total:decimal(10,2)'])
  assert.ok(!at(fetch, 'curCheques'), 'sin DECLARE no hay columnas que mostrar (no se inventan)')
  // un cursor no se sugiere como tabla al escribir un FROM
  assert.ok(!complete(decl + 'SELECT * FROM |'.replace('|', ''), (decl + 'SELECT * FROM ').length, cat).some(i => i.label === 'curCheques'))
  // …y su SELECT sigue resolviendo bien las tablas de dentro (no se rompe el resto del análisis)
  assert.equal(at(decl + fetch, 'Ventas', 0)?.table?.name, 'Ventas')
}

// catalogIssues: reglas del linter que usan el catálogo
{
  const iss = (sql: string) => catalogIssues(sql, cat).map(x => `${x.rule}:${sql.slice(x.s, x.e)}`)
  // columna inexistente (alias.columna) con sugerencia
  assert.deepEqual(iss('SELECT c.Nombre, c.Nmbre FROM dbo.CatClientes c'), ['columna-inexistente:Nmbre'])
  assert.equal(catalogIssues('SELECT c.Nmbre FROM dbo.CatClientes c', cat)[0].fix?.text, 'Nombre')
  assert.deepEqual(iss('SELECT c.Id FROM dbo.CatClientes c'), [])
  assert.deepEqual(iss('SELECT v.Id FROM dbo.Ventas v JOIN dbo.CatClientes c ON c.Id = v.ClienteId WHERE c.Total > 1'), ['columna-inexistente:Total'])
  assert.deepEqual(iss('SELECT 1 FROM (SELECT a.Id FROM dbo.CatClientes a) x, dbo.Ventas a WHERE a.Total > 1'), []) // alias repetido: alguna tabla la tiene
  assert.deepEqual(iss('SELECT x.Foo FROM (SELECT 1 AS Foo) x'), [])
  assert.deepEqual(iss('SELECT dbo.fnTotal(1), Otra.dbo.Tabla FROM dbo.Ventas'), [])
  // INSERT: columnas inexistentes y conteo
  assert.deepEqual(iss("INSERT INTO dbo.CatClientes (Id, Nmbre) VALUES (1, 'a')"), ['columna-inexistente:Nmbre'])
  assert.deepEqual(iss('INSERT INTO dbo.CatClientes (Id, Nombre) VALUES (1)'), ['insert-columnas:(1)'])
  assert.deepEqual(iss("INSERT INTO dbo.CatClientes (Id, Nombre) VALUES (1, 'a'), (2, 'b', 3)"), ["insert-columnas:(2, 'b', 3)"])
  assert.deepEqual(iss("INSERT INTO dbo.CatClientes (Id, Nombre) SELECT 1, 'a', 2"), ["insert-columnas:SELECT 1, 'a', 2"])
  assert.deepEqual(iss('INSERT INTO dbo.CatClientes (Id, Nombre) SELECT * FROM dbo.Ventas'), []) // con * no se sabe cuántas
  assert.deepEqual(iss("INSERT INTO dbo.CatClientes (Id, Nombre) SELECT Id, 'a' FROM dbo.Ventas"), [])
  assert.deepEqual(iss("INSERT INTO dbo.CatClientes VALUES (1, 'a')"), ["insert-columnas:(1, 'a')"]) // la tabla tiene 3 columnas
  assert.deepEqual(iss("INSERT INTO dbo.CatClientes VALUES (1, 'a', 1)"), [])
  // EXEC
  assert.deepEqual(iss('EXEC dbo.GetCliente @Id = 1, @Foo = 2'), ['exec-parametro:@Foo'])
  assert.deepEqual(iss('EXEC dbo.GetCliente @Id = 1, @Total = 0 OUTPUT'), [])
  assert.deepEqual(iss('EXEC dbo.GetCliente 1, 2, 3'), ['exec-parametro:3'])
  assert.deepEqual(iss('EXEC dbo.GetCliente @Id = 1\nSELECT 1'), [])
  assert.equal(catalogIssues('EXEC dbo.GetCliente @Idd = 1', cat)[0].fix?.text, '@Id')
  assert.deepEqual(iss('EXEC dbo.NoExiste @a = 1'), []) // procedimiento desconocido: no se sabe
  // conversión implícita de la columna
  assert.deepEqual(iss('SELECT 1 FROM dbo.CatClientes c WHERE c.Nombre = 5').map(x => x.split(':')[0]), ['conversion-implicita'])
  assert.deepEqual(iss("SELECT 1 FROM dbo.CatClientes WHERE Nombre = N'x'").map(x => x.split(':')[0]), ['conversion-implicita'])
  assert.deepEqual(iss('DECLARE @n INT = 1; SELECT 1 FROM dbo.CatClientes WHERE Nombre = @n').map(x => x.split(':')[0]), ['conversion-implicita'])
  assert.deepEqual(iss('SELECT 1 FROM dbo.CatClientes WHERE 5 = Nombre').map(x => x.split(':')[0]), ['conversion-implicita'])
  assert.deepEqual(iss("SELECT 1 FROM dbo.CatClientes WHERE Nombre = 'x'"), [])
  assert.deepEqual(iss("SELECT 1 FROM dbo.CatClientes c WHERE c.Id = '5' AND c.Id = 5"), [])
  assert.deepEqual(iss('SELECT 1 FROM dbo.CatClientes WHERE Id = 5 AND Activo = 1'), [])
}
