/// <reference types="node" />
// Pruebas de copydb.ts (T-SQL para copiar una base entre conexiones). Ejecutar: npm test
import assert from 'node:assert/strict'
import { INSERT_ROWS, LOB_PAGE, PAGE, dropTableSql, ensureSchema, insertSql, makeMasker, maskedColumns, orderModules, pageKey, pageSize, pageSql, rowChars } from './copydb.ts'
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

// INSERT: partidos por filas, IDENTITY_INSERT protegido
const rows = Array.from({ length: INSERT_ROWS + 1 }, (_, i) => [i, null, '<a/>'])
const ins = insertSql(t, rows, ['int', 'string', 'xml'])
assert.equal(ins.length, 2)
assert.ok(ins[0].includes('SET IDENTITY_INSERT [dbo].[Cli] ON') && ins[0].includes('BEGIN CATCH') && ins[0].includes("(0, NULL, '<a/>')"))
const plain = insertSql({ ...t, columns: [col('A', 'nvarchar(5)')] }, [['ñ']], ['string'])
assert.deepEqual(plain, ["INSERT INTO [dbo].[Cli] ([A]) VALUES\n(N'ñ');"])
assert.deepEqual(insertSql(t, [], []), [])

// tamaño de página: pocas filas con columnas grandes (imágenes, max, xml)
assert.equal(pageSize(t), LOB_PAGE) // t tiene una columna xml
assert.equal(pageSize({ ...t, columns: [col('A', 'int'), col('B', 'nvarchar(50)')] }), PAGE)
assert.equal(pageSize({ ...t, columns: [col('A', 'varbinary(max)')] }), LOB_PAGE)
assert.equal(pageSize({ ...t, columns: [col('A', 'image')] }), LOB_PAGE)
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

console.log('copydb: ok')
