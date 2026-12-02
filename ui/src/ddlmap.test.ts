/// <reference types="node" />
// Prueba del mapeo de sys.* a TableDdl, con filas con la forma real que devuelve el servidor. Ejecutar: npm test
import assert from 'node:assert/strict'
import { buildTableDdl, ddlSql } from './ddlmap.ts'
import { scriptCreateTable } from './scriptgen.ts'

// columnas: nombre, tipo, max_length, precision, scale, nullable, seed, increment, calculada, nombre default, default, collation distinta
const cols = { rows: [
  ['Id', 'bigint', 8, 19, 0, false, '100', '5', null, null, null, null],
  ['Nombre', 'nvarchar', 120, 0, 0, true, null, null, null, 'DF_T_Nombre', "(N'x')", null],
  ['Total', 'decimal', 9, 10, 2, false, null, null, null, null, null, null],
  ['Doble', 'int', 4, 10, 0, true, null, null, '([Total]*(2))', null, null, null],
] }
// índices: nombre, tipo, único, PK, restricción única, filtro, columna, descendente, incluida
const idx = { rows: [
  ['PK_T', 1, true, true, false, null, 'Id', true, false],
  ['IX_T_Nombre', 2, false, false, false, '([Total]>(0))', 'Nombre', false, false],
  ['IX_T_Nombre', 2, false, false, false, '([Total]>(0))', 'Total', false, true],
] }
// claves foráneas: nombre, esquema y tabla referenciados, columna local, columna referenciada, acción al borrar, acción al actualizar
const fks = { rows: [
  ['FK_T_U', 'dbo', 'U', 'Nombre', 'Id', 1, 0],
  ['FK_T_U', 'dbo', 'U', 'Total', 'Otra', 1, 0], // clave compuesta: dos filas
] }
const checks = { rows: [['CK_T', '([Total]>=(0))']] }

const ddl = buildTableDdl('dbo', 'T', 'db', [cols, idx, fks, checks])
assert.deepEqual(ddl.columns.map(c => c.type), ['bigint', 'nvarchar(60)', 'decimal(10, 2)', 'int'])
assert.deepEqual(ddl.columns[0].identity, { seed: '100', increment: '5' })
assert.equal(ddl.columns[1].defaultDef, "(N'x')")
assert.equal(ddl.indexes.length, 2) // las filas de un mismo índice se agrupan
assert.deepEqual(ddl.indexes[1], { name: 'IX_T_Nombre', clustered: false, unique: false, primaryKey: false, uniqueConstraint: false, filter: '([Total]>(0))', keys: [{ name: 'Nombre', desc: false }], included: ['Total'] })
assert.deepEqual([ddl.fks.length, ddl.fks[0].cols, ddl.fks[0].refCols], [1, ['Nombre', 'Total'], ['Id', 'Otra']])
assert.equal(ddl.fks[0].onDelete, ' ON DELETE CASCADE')

const sql = scriptCreateTable(ddl)
assert.ok(sql.includes('[Id] bigint IDENTITY(100, 5) NOT NULL'))
assert.ok(sql.includes('CONSTRAINT [PK_T] PRIMARY KEY CLUSTERED ([Id] DESC)'))
assert.ok(sql.includes('FOREIGN KEY ([Nombre], [Total]) REFERENCES [dbo].[U] ([Id], [Otra]) ON DELETE CASCADE;'))

// tabla inexistente: sin columnas
assert.throws(() => buildTableDdl('dbo', 'No', 'db', [{ rows: [] }]), /No se encontró dbo\.No en db/)

// el SQL usa la base indicada en todas las tablas del catálogo y escapa los nombres
const text = ddlSql('mi]db', 'es', "o'k")
assert.ok(text.includes('[mi]]db].sys.columns') && text.includes("OBJECT_ID(N'[mi]]db].[es].[o''k]')"))

console.log('ddlmap: ok')
