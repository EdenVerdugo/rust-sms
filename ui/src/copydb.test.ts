/// <reference types="node" />
// Pruebas de copydb.ts (T-SQL para copiar una base entre conexiones). Ejecutar: npm test
import assert from 'node:assert/strict'
import { INSERT_ROWS, emptyTableSql, maxKeySql, pageBatches, resumeKey, seededRand, wrapPage, MAX_STMT_ROWS, PAGE, dropTableSql, fmtSize, columnHint, countSql, parseBatch, probeSql, sortTables, whereError, ensureSchema, insertSql, makeMasker, maskedColumns, orderModules, pageKey, pageSize, pageSql, rowChars } from './copydb.ts'
import { fmtClock, bulkEligible, fkLevels, diffKeys, hashCols, hashPageSql, lookupSql, rowsByKeySql, splitRows, tupleKey, updateBatches, updateSql } from './copydb.ts'
import { buildExtras, extrasSql, verifyProblem, verifySql } from './copydb.ts'
import type { TableDdl } from './scriptgen.ts'

const col = (name: string, type: string, o: Partial<TableDdl['columns'][0]> = {}) => ({ name, type, nullable: false, identity: null, computed: null, defaultName: null, defaultDef: null, collation: null, ...o })
const idx = (name: string, keys: string[], o: Partial<TableDdl['indexes'][0]> = {}) => ({ name, clustered: false, unique: false, primaryKey: false, uniqueConstraint: false, filter: null, keys: keys.map(k => ({ name: k, desc: false })), included: [], ...o })
const t: TableDdl = {
  schema: 'dbo', name: 'Cli',
  columns: [col('Id', 'int', { identity: { seed: '1', increment: '1' } }), col('Telefono', 'nvarchar(20)', { nullable: true }), col('Calc', 'int', { computed: '([Id]*2)' }), col('rv', 'timestamp'), col('Nota', 'xml', { nullable: true })],
  indexes: [idx('PK', ['Id'], { primaryKey: true, unique: true })], fks: [], checks: [],
}

// llave de paginación: PK; índice único con columnas NULL o filtrado no sirve
assert.deepEqual(pageKey(t), ['Id'])
assert.equal(pageKey({ ...t, indexes: [idx('U', ['Telefono'], { unique: true })] }), null)
assert.equal(pageKey({ ...t, indexes: [idx('U', ['Id'], { unique: true, filter: '[Id] > 1' })] }), null)
assert.deepEqual(pageKey({ ...t, indexes: [idx('U', ['Id'], { uniqueConstraint: true, unique: true })] }), ['Id'])

// páginas: sin calculadas ni rowversion; llave compuesta lexicográfica
assert.equal(pageSql(t, ['Id'], null, 2000), 'SELECT TOP (2000) [Id], [Telefono], [Nota] FROM [dbo].[Cli] ORDER BY [Id]')
assert.equal(pageSql(t, ['Id'], { values: [5], types: ['int'] }), 'SELECT [Id], [Telefono], [Nota] FROM [dbo].[Cli] WHERE ([Id] > 5) ORDER BY [Id]')
assert.ok(pageSql(t, ['Id', 'Telefono'], { values: [5, "a'b"], types: ['int', 'string'] }).includes("WHERE ([Id] > 5) OR ([Id] = 5 AND [Telefono] > N'a''b')"))
assert.equal(pageSql(t, null, null), 'SELECT [Id], [Telefono], [Nota] FROM [dbo].[Cli]')

// INSERT: partidos por filas (sin transacción: la agrega wrapPage)
const rows = Array.from({ length: INSERT_ROWS + 1 }, (_, i) => [i, null, '<a/>'])
const ins = insertSql(t, rows, ['int', 'string', 'xml'])
assert.equal(ins.length, 2)
assert.ok(ins[0].startsWith('INSERT INTO [dbo].[Cli] ([Id], [Telefono], [Nota]) VALUES') && ins[0].includes("(0, NULL, '<a/>')") && !ins[0].includes('TRAN'))
const plain = insertSql({ ...t, columns: [col('A', 'nvarchar(5)')] }, [['ñ']], ['string'])
assert.deepEqual(plain, ["INSERT INTO [dbo].[Cli] ([A]) VALUES\n(N'ñ');"])
assert.deepEqual(insertSql(t, [], []), [])

// tamaño de página: pocas filas con columnas grandes (imágenes, max, xml)
const LOB_PAGE = PAGE / 10
assert.equal(pageSize(t), LOB_PAGE) // t tiene una columna xml
assert.equal(pageSize({ ...t, columns: [col('A', 'int'), col('B', 'nvarchar(50)')] }), PAGE)
assert.equal(pageSize({ ...t, columns: [col('A', 'varbinary(max)')] }), LOB_PAGE)
assert.equal(pageSize({ ...t, columns: [col('A', 'image')] }), LOB_PAGE)
assert.equal(pageSize({ ...t, columns: [col('A', 'image')] }, 5000), 500) // la décima parte del lote elegido
assert.equal(pageSize({ ...t, columns: [col('A', 'image')] }, 20), 10) // con un mínimo
assert.equal(pageSize({ ...t, columns: [col('A', 'int')] }, 250), 250)
assert.equal(parseBatch('1000'), 1000); assert.equal(parseBatch(' 10 '), 10); assert.equal(parseBatch('9'), null); assert.equal(parseBatch('20001'), null); assert.equal(parseBatch('1e3'), null); assert.equal(parseBatch(''), null)
assert.deepEqual([fmtSize(0.25), fmtSize(0), fmtSize(340.4), fmtSize(1536), fmtSize(20480)], ['256 KB', '0 KB', '340 MB', '1.5 GB', '20 GB'])
assert.equal(insertSql(t, rows, ['int', 'string', 'xml'], 100).length, Math.ceil((INSERT_ROWS + 1) / 100)) // filas por INSERT elegidas
assert.equal(insertSql(t, rows, ['int', 'string', 'xml'], 99999).length, 2) // tope de VALUES
assert.ok(MAX_STMT_ROWS <= 1000)
assert.equal(rowChars([1, 'abc', null, '0x00ff']), 8 + 3 + 8 + 6)

// utilidades
assert.equal(ensureSchema('dbo'), '')
assert.ok(ensureSchema("a'b").includes("SCHEMA_ID(N'a''b')"))
assert.ok(dropTableSql(t).includes('DROP TABLE [dbo].[Cli]') && dropTableSql(t).includes('sys.foreign_keys'))
const mod = (group: 'view' | 'func' | 'proc' | 'trigger', name: string) => ({ schema: 'dbo', name, group, parent: null, definition: '' })
assert.deepEqual(orderModules([mod('trigger', 't'), mod('proc', 'p'), mod('view', 'v'), mod('func', 'f')]).map(m => m.name), ['v', 'f', 'p', 't'])

// máscara: columnas de texto por nombre; permutación estable, solo letras y dígitos
assert.deepEqual(maskedColumns(t, ' tel , mail'), [1]) // Nota (xml) y Id no son texto con ese nombre
assert.deepEqual(maskedColumns(t, ''), [])
const mask = makeMasker(() => 0.3)
const a = mask('Juan.Perez@mail.com 7777-1234') as string
assert.equal(a, mask('Juan.Perez@mail.com 7777-1234'))
assert.match(a, /^[A-Za-z]{4}\.[A-Za-z]{5}@[a-z]{4}\.[a-z]{3} \d{4}-\d{4}$/)
assert.notEqual(a, 'Juan.Perez@mail.com 7777-1234')
assert.equal(mask(null), null)
assert.equal(mask(42), 42)
assert.equal(mask('ñ'), 'x')
const m2 = makeMasker()
assert.equal(new Set([...'0123456789'].map(c => m2(c))).size, 10) // la permutación es biyectiva

// orden de la lista de tablas
const T = (schema: string, name: string, count: number, mb: number) => ({ ddl: { schema, name }, count, mb })
const lst = [T('dbo', 'b', 5, 1), T('dbo', 'A', 50, 1), T('ven', 'c', 5, 9), T('dbo', 'd', 0, 0)]
const names = (k: 'name' | 'rows' | 'mb', d: 1 | -1) => sortTables(lst, k, d).map(r => r.ddl.name).join('')
assert.equal(names('name', 1), 'Abdc'); assert.equal(names('name', -1), 'cdbA') // por esquema.tabla: dbo.a, dbo.b, dbo.d, ven.c
assert.equal(names('rows', -1), 'Abcd') // 50, luego 5 y 5 por nombre (b antes que c), y 0
assert.equal(names('rows', 1), 'dbcA')
assert.equal(names('mb', -1), 'cAbd') // 9, luego 1 y 1 por nombre (A antes que b)
assert.equal(lst[0].ddl.name, 'b') // no modifica la lista original

// filtro WHERE por tabla: se combina con la paginación y se valida
assert.equal(pageSql(t, ['Id'], null, 10, "Activo = 1"), 'SELECT TOP (10) [Id], [Telefono], [Nota] FROM [dbo].[Cli] WHERE (Activo = 1) ORDER BY [Id]')
assert.equal(pageSql(t, ['Id'], { values: [5], types: ['int'] }, 10, ' Activo = 1 '), 'SELECT TOP (10) [Id], [Telefono], [Nota] FROM [dbo].[Cli] WHERE (Activo = 1) AND (([Id] > 5)) ORDER BY [Id]')
assert.ok(pageSql(t, ['Id', 'Telefono'], { values: [5, 'a'], types: ['int', 'string'] }, 10, 'X = 1').includes("WHERE (X = 1) AND (([Id] > 5) OR ([Id] = 5 AND [Telefono] > N'a'))")) // la llave compuesta queda entre paréntesis
assert.equal(pageSql(t, null, null, undefined, 'A = 1'), 'SELECT [Id], [Telefono], [Nota] FROM [dbo].[Cli] WHERE (A = 1)')
assert.equal(pageSql(t, null, null, undefined, '  '), 'SELECT [Id], [Telefono], [Nota] FROM [dbo].[Cli]') // filtro vacío = sin filtro
assert.equal(countSql(t, ' A = 1 '), 'SELECT COUNT_BIG(*) FROM [dbo].[Cli] WHERE (A = 1)')
assert.equal(probeSql(t, 'A = 1'), 'SELECT TOP (0) 1 AS x FROM [dbo].[Cli] WHERE (A = 1)')
for (const ok of ['', '  ', "Alta >= '2026-01-01'", 'Id IN (SELECT Id FROM dbo.Cliente WHERE Activo = 1)', "Nombre = 'a;b' AND [c;d] = 1", "x = 'O''B' AND y = N'--z'", 'a = 1 OR (b = 2 AND (c = 3))', '[a]]b] = 1']) assert.equal(whereError(ok), null, ok)
for (const bad of ['x = 1; DROP TABLE t', 'x = 1 -- y', 'x = 1 /* y */', 'x = 1) OR (1 = 1', '(x = 1', "x = 'a", '[x = 1', 'x = (SELECT 1 INTO dbo.Nueva FROM a)', 'x IN (SELECT 1); DELETE t']) assert.ok(whereError(bad), bad)
// un filtro con «)» de más no puede romper el AND de la paginación
assert.ok(whereError('1 = 1) OR (1 = 1'))

// pista para «nombre de columna no válido»
const cols3 = ['Id', 'FechaFactura', 'Total']
assert.ok(columnHint("fechafactura >= '20261210'", cols3, true).startsWith('«fechafactura» se llama «FechaFactura»: esta base distingue mayúsculas'))
assert.ok(columnHint('fechafactura > 1', cols3, false).startsWith('«fechafactura» se llama «FechaFactura».'))
assert.equal(columnHint('Fecha > 1', cols3, true), 'Columnas de esta tabla en el origen: Id, FechaFactura, Total.') // no es cuestión de mayúsculas: se listan las columnas
assert.ok(!columnHint("Total = 'fechafactura'", cols3, true).includes('se llama')) // lo que está entre comillas es un valor, no una columna
assert.ok(columnHint('x = 1', Array.from({ length: 50 }, (_, i) => 'c' + i), false).includes('… (50)'))

// carga transaccional: una página es atómica y con IDENTITY se deja en OFF aunque falle
const wp = wrapPage(t, ins)
assert.ok(wp.startsWith('SET XACT_ABORT ON;\nBEGIN TRY\nBEGIN TRAN;\nSET IDENTITY_INSERT [dbo].[Cli] ON;\nINSERT INTO'))
assert.ok(wp.includes('COMMIT TRAN;\nEND TRY\nBEGIN CATCH\nIF @@TRANCOUNT > 0 ROLLBACK TRAN;\nSET IDENTITY_INSERT [dbo].[Cli] OFF;') && wp.endsWith('SET XACT_ABORT OFF;'))
assert.ok(!wrapPage({ ...t, columns: [col('A', 'int')] }, ['x']).includes('IDENTITY_INSERT')) // sin IDENTITY no se toca
const pb = pageBatches(t, rows, ['int', 'string', 'xml'])
assert.equal(pb.length, 1) // las 2 sentencias caben en una transacción
assert.equal((pb[0].match(/BEGIN TRAN;/g) ?? []).length, 1)
assert.equal(pageBatches(t, rows, ['int', 'string', 'xml'], INSERT_ROWS, 100).length, 2) // tope de tamaño: una transacción por sentencia, en orden
assert.deepEqual(pageBatches(t, [], []), [])
// retomar: llave máxima del destino y vaciado
assert.equal(maxKeySql(t, ['Id', 'Telefono']), 'SELECT TOP (1) [Id], [Telefono] FROM [dbo].[Cli] ORDER BY [Id] DESC, [Telefono] DESC')
assert.ok(emptyTableSql(t).includes('TRUNCATE TABLE [dbo].[Cli]') && emptyTableSql(t).includes('DELETE FROM [dbo].[Cli]'))
assert.deepEqual(resumeKey(t, new Set()), ['Id']) // PK int: se puede retomar
assert.equal(resumeKey(t, new Set(['Id'])), null) // llave enmascarada: no
const txt = { ...t, columns: [col('Cod', 'varchar(10)')], indexes: [idx('PK', ['Cod'], { primaryKey: true, unique: true })] }
assert.equal(resumeKey(txt, new Set()), null) // llave de texto: el orden depende de la colación del destino
assert.equal(resumeKey({ ...t, indexes: [] }, new Set()), null) // sin llave
// semilla: misma semilla, misma secuencia; el enmascarado retomado coincide con el ya copiado
const ra = seededRand(7), rb = seededRand(7), rc = seededRand(8)
const seqA = [ra(), ra(), ra()], seqB = [rb(), rb(), rb()]
assert.deepEqual(seqA, seqB); assert.notDeepEqual(seqA, [rc(), rc(), rc()]); assert.ok(seqA.every(x => x >= 0 && x < 1))
assert.equal(makeMasker(seededRand(42))('Juan 555-1234'), makeMasker(seededRand(42))('Juan 555-1234'))
assert.notEqual(makeMasker(seededRand(42))('Juan 555-1234'), makeMasker(seededRand(43))('Juan 555-1234'))

// tipos, secuencias y sinónimos: alias antes que tipos de tabla; cada uno se omite si ya existe
const ex = buildExtras([
  { rows: [['dbo', 'Tel', 'varchar', 20, 0, 0, 1]] },
  { rows: [['dbo', 'Lista', 'Id', 'int', 4, 10, 0, 0], ['dbo', 'Lista', 'Nombre', 'nvarchar', 100, 0, 0, 1]] },
  { rows: [['dbo', 'SeqFolio', 'bigint', 19, 0, '120', '1', '1', '9223372036854775807', 0, 1, null]] },
  { rows: [['rep', 'Cli', '[otra].[dbo].[Cliente]']] },
])
assert.deepEqual(ex.map(e => `${e.kind}:${e.name}`), ['type:Tel', 'type:Lista', 'sequence:SeqFolio', 'synonym:Cli'])
assert.equal(ex[0].sql, "IF TYPE_ID(N'[dbo].[Tel]') IS NULL CREATE TYPE [dbo].[Tel] FROM varchar(20) NULL;")
assert.equal(ex[1].sql, "IF TYPE_ID(N'[dbo].[Lista]') IS NULL CREATE TYPE [dbo].[Lista] AS TABLE ([Id] int NOT NULL, [Nombre] nvarchar(50) NULL);")
assert.ok(ex[2].sql.includes('CREATE SEQUENCE [dbo].[SeqFolio] AS bigint START WITH 121 INCREMENT BY 1') && ex[2].sql.endsWith('NO CYCLE CACHE;'))
assert.equal(ex[3].sql, "IF OBJECT_ID(N'[rep].[Cli]', N'SN') IS NULL CREATE SYNONYM [rep].[Cli] FOR [otra].[dbo].[Cliente];")
assert.deepEqual(buildExtras([]), [])
assert.ok(extrasSql('d]b').includes('[d]]b].sys.sequences'))

// verificación: suma sin columnas enmascaradas ni tipos que CHECKSUM no admite; filtro solo del lado del origen
assert.equal(verifySql(t, '', true), 'SELECT COUNT_BIG(*), CHECKSUM_AGG(CHECKSUM([Id], [Telefono])) FROM [dbo].[Cli]') // sin Nota (xml), Calc ni rv
assert.equal(verifySql(t, ' Id > 3 ', true, new Set(['Telefono'])), 'SELECT COUNT_BIG(*), CHECKSUM_AGG(CHECKSUM([Id])) FROM [dbo].[Cli] WHERE (Id > 3)')
assert.equal(verifySql(t, '', false), 'SELECT COUNT_BIG(*), NULL FROM [dbo].[Cli]')
assert.equal(verifyProblem([10, 5], [10, 5], Infinity, true), null)
assert.equal(verifyProblem([10, 5], [3, 5], 3, true), null) // con tope de filas
assert.ok(verifyProblem([10, 5], [9, 5], Infinity, true)?.includes('se esperaban 10'))
assert.ok(verifyProblem([10, 5], [10, 6], Infinity, true)?.includes('contenido'))
assert.equal(verifyProblem([10, 5], [10, 6], Infinity, false), null) // sin comparar la suma
assert.equal(verifyProblem([0, null], [0, null], Infinity, true), null)

// sincronizar: hash por llave, comparación y UPDATE
const noMask = new Set<string>()
assert.deepEqual(hashCols(t, ['Id'], noMask).map(c => c.name), ['Telefono']) // sin llave, calculadas, rowversion ni xml
assert.deepEqual(hashCols(t, ['Id'], new Set(['Telefono'])).map(c => c.name), [])
assert.equal(hashPageSql(t, ['Id'], null, 500, '', noMask), 'SELECT TOP (500) [Id], BINARY_CHECKSUM([Telefono]) FROM [dbo].[Cli] ORDER BY [Id]')
assert.equal(hashPageSql(t, ['Id'], { values: [5], types: ['int'] }, 500, ' A = 1 ', new Set(['Telefono'])), 'SELECT TOP (500) [Id], 0 FROM [dbo].[Cli] WHERE (A = 1) AND (([Id] > 5)) ORDER BY [Id]')
assert.equal(lookupSql(t, ['Id'], [[1], [2]], ['int'], noMask), 'SELECT [Id], BINARY_CHECKSUM([Telefono]) FROM [dbo].[Cli] WHERE [Id] IN (1, 2)')
assert.equal(lookupSql(t, ['Id', 'Telefono'], [[1, 'a'], [2, 'b']], ['int', 'string'], noMask).split('WHERE ')[1], "([Id] = 1 AND [Telefono] = N'a') OR ([Id] = 2 AND [Telefono] = N'b')")
assert.equal(rowsByKeySql(t, ['Id'], [[7]], ['int']), 'SELECT [Id], [Telefono], [Nota] FROM [dbo].[Cli] WHERE [Id] IN (7)')
assert.equal(tupleKey(['AbC  ', 1]), tupleKey(['abc', 1])) // texto: sin mayúsculas ni espacios finales
assert.notEqual(tupleKey([1, 2]), tupleKey([12]))
assert.deepEqual(diffKeys([[1, 10], [2, 20], [3, 30]], [[1, 10], [2, 99]], 1), { missing: [[3]], changed: [[2]] })
assert.deepEqual(diffKeys([['A', 5]], [['a', 5]], 1), { missing: [], changed: [] }) // misma llave aunque cambie la mayúscula
assert.deepEqual(diffKeys([], [[1, 1]], 1), { missing: [], changed: [] }) // lo que sobra en el destino no se toca
assert.deepEqual(splitRows([[1, 'x', null], [2, 'y', null]], [0], [[2]]), { inserts: [[2, 'y', null]], updates: [[1, 'x', null]] })
// UPDATE: sin llave ni IDENTITY; columnas en el orden de copyCols (Id, Telefono, Nota)
assert.equal(updateSql(t, ['Id'], [1, "o'k", '<a/>'], ['int', 'string', 'xml']), "UPDATE [dbo].[Cli] SET [Telefono] = N'o''k', [Nota] = '<a/>' WHERE [Id] = 1;")
assert.equal(updateSql({ ...t, columns: [col('Id', 'int')] }, ['Id'], [1], ['int']), null) // solo llave: nada que actualizar
const ub = updateBatches(t, ['Id'], [[1, 'a', null], [2, 'b', null], [3, 'c', null]], ['int', 'string', 'xml'], 2)
assert.equal(ub.length, 2); assert.ok(ub[0].includes('BEGIN TRAN') && ub[0].includes('[Id] = 1') && ub[0].includes('[Id] = 2') && ub[1].includes('[Id] = 3'))
assert.equal(verifyProblem([10, 5], [12, 5], Infinity, false, true), null) // sincronizar no borra: el destino puede tener de más
assert.ok(verifyProblem([10, 5], [9, 5], Infinity, false, true)?.includes('al menos 10'))

// niveles por claves foráneas: padres antes que hijos; ciclos y autorreferencias no bloquean
const tb = (schema: string, name: string, refs: [string, string][] = []) => ({ ddl: { ...t, schema, name, fks: refs.map(([s, n]) => ({ name: 'fk', cols: ['x'], refSchema: s, refTable: n, refCols: ['y'], onDelete: '', onUpdate: '' })) } })
const [cli, ped, lin, otra] = [tb('dbo', 'Cliente'), tb('ven', 'Pedido', [['dbo', 'cliente']]), tb('ven', 'Linea', [['ven', 'Pedido'], ['dbo', 'Cliente']]), tb('dbo', 'Otra', [['dbo', 'Otra'], ['x', 'FueraDeLaLista']])]
assert.deepEqual(fkLevels([lin, ped, cli, otra]).map(l => l.map(x => x.ddl.name)), [['Cliente', 'Otra'], ['Pedido'], ['Linea']])
const cA = tb('dbo', 'A', [['dbo', 'B']]), cB = tb('dbo', 'B', [['dbo', 'A']])
assert.deepEqual(fkLevels([cA, cB]).map(l => l.length), [2]) // ciclo: juntas
assert.deepEqual(fkLevels([]), [])

// carga masiva: solo si todos los tipos que se copian los admite el backend
const bt = (...types: string[]) => ({ ...t, columns: types.map((x, i) => col('c' + i, x)) })
assert.ok(bulkEligible(bt('int', 'varchar(50)', 'nvarchar(max)', 'decimal(12, 3)', 'datetime2(5)', 'time(4)', 'datetimeoffset(3)', 'varbinary(max)', 'uniqueidentifier', 'bit', 'float', 'real', 'date', 'smalldatetime', 'datetime', 'char(5)', 'nchar(4)', 'binary(4)', 'bigint', 'tinyint', 'smallint', 'numeric(5, 2)')))
for (const x of ['money', 'smallmoney', 'xml', 'text', 'ntext', 'image', 'sql_variant', 'geography', 'hierarchyid', 'MiTipo']) assert.ok(!bulkEligible(bt('int', x)), x)
assert.ok(bulkEligible({ ...t, columns: [col('Id', 'int'), col('Calc', 'money', { computed: '(1)' }), col('rv', 'timestamp')] })) // las calculadas y rowversion no se copian

assert.deepEqual([fmtClock(0), fmtClock(45_000), fmtClock(125_900), fmtClock(3_725_000), fmtClock(-5)], ['0:00', '0:45', '2:05', '1:02:05', '0:00'])

console.log('copydb: ok')
