/// <reference types="node" />
// Pruebas de los metadatos de tabla (índices, claves foráneas…). Ejecutar: npm test
import assert from 'node:assert/strict'
import { applyStats, formatTableMeta, parseTableMeta, tableMetaSql, tableStatsSql } from './tablemeta.ts'

// las consultas: base, esquema y tabla entre corchetes y con las comillas escapadas
const sql = tableMetaSql('Mi]Base', 'dbo', "Ta'bla")
assert.ok(sql.includes("OBJECT_ID(N'[Mi]]Base].[dbo].[Ta''bla]')"), sql.slice(0, 200))
for (const frag of ['sys.indexes', 'sys.foreign_keys', 'sys.check_constraints', 'sys.default_constraints', 'sys.triggers', 'filter_definition', 'is_included_column']) assert.ok(sql.includes(frag), frag)
assert.equal(sql.split(';').filter(x => /^\s*SELECT/.test(x)).length, 5) // cinco result sets: índices, claves que salen, claves que llegan, restricciones, triggers
const st = tableStatsSql('B', 'dbo', 'T')
assert.ok(st.includes('dm_db_partition_stats') && st.includes('dm_db_index_usage_stats') && st.includes("DB_ID(N'B')"))

// los result sets → estructura
const sets = [
  { rows: [['PK_Ventas', 'CLUSTERED', 1, 1, 0, 0, '', 'Id', ''], ['IX_Ventas_Cli', 'NONCLUSTERED', 0, 0, 0, 0, '([Activo]=(1))', 'ClienteId, Fecha DESC', 'Total, Estado'], ['IX_Off', 'NONCLUSTERED', 1, 0, 1, 1, '', 'Codigo', '']] },
  { rows: [['FK_Ventas_Cli', 'dbo.CatClientes', 'ClienteId', 'Id', 'CASCADE', 'NO_ACTION', 0, 1], ['FK_Ventas_Suc', 'dbo.Sucursales', 'SucId', 'Id', 'NO_ACTION', 'NO_ACTION', 1, 0]] },
  { rows: [['FK_Det_Ventas', 'dbo.VentasDet', 'VentaId', 'Id']] },
  { rows: [['CHECK', 'CK_Total', '([Total]>=(0))', ''], ['DEFAULT', 'DF_Fecha', '(getdate())', 'Fecha'], ['DEFAULT', 'DF_Estado', "('A')", 'Estado']] },
  { rows: [['trAud', 0, 0], ['trIns', 1, 1]] },
]
const m = parseTableMeta(sets)
assert.equal(m.indexes.length, 3)
assert.deepEqual(m.indexes[1], { name: 'IX_Ventas_Cli', type: 'NONCLUSTERED', unique: false, pk: false, uq: false, disabled: false, filter: '([Activo]=(1))', keys: 'ClienteId, Fecha DESC', include: 'Total, Estado' })
assert.equal(m.indexes[0].pk, true)
assert.equal(m.indexes[2].disabled, true)
assert.deepEqual(m.fks.map(f => [f.name, f.onDelete, f.disabled, f.untrusted]), [['FK_Ventas_Cli', 'CASCADE', false, true], ['FK_Ventas_Suc', 'NO_ACTION', true, false]])
assert.deepEqual(m.referencedBy, [{ name: 'FK_Det_Ventas', table: 'dbo.VentasDet', cols: 'VentaId', refCols: 'Id' }])
assert.deepEqual(m.checks, [{ name: 'CK_Total', def: '([Total]>=(0))' }])
assert.deepEqual(m.defaults.map(d => [d.col, d.def]), [['Fecha', '(getdate())'], ['Estado', "('A')"]])
assert.deepEqual(m.triggers, [{ name: 'trAud', disabled: false, insteadOf: false }, { name: 'trIns', disabled: true, insteadOf: true }])
assert.deepEqual(parseTableMeta([]), { indexes: [], fks: [], referencedBy: [], checks: [], defaults: [], triggers: [] }) // sin nada: no revienta
assert.equal(parseTableMeta([undefined, undefined]).indexes.length, 0)

// filas estimadas y uso de los índices
applyStats(m, [{ rows: [[1234567]] }, { rows: [['PK_Ventas', 100, 5, 2, 900], ['IX_Ventas_Cli', 0, 0, 0, 900], ['Fantasma', 1, 1, 1, 1]] }])
assert.equal(m.rows, 1234567)
assert.deepEqual(m.indexes[0].usage, { seeks: 100, scans: 5, lookups: 2, updates: 900 })
assert.deepEqual(m.indexes[1].usage, { seeks: 0, scans: 0, lookups: 0, updates: 900 }) // sin lecturas: candidato a sobrar
assert.equal(m.indexes[2].usage, undefined)

// el texto para el asistente
const t = formatTableMeta(m)
assert.ok(t.includes('Filas (estimadas por el catálogo): 1.234.567') || t.includes('Filas (estimadas por el catálogo): 1,234,567'), t)
assert.ok(t.includes('- PK_Ventas · clustered · PK · (Id) · uso desde el último reinicio: 100 búsquedas, 5 escaneos, 2 lookups, 900 actualizaciones'), t)
assert.ok(t.includes('- IX_Ventas_Cli · nonclustered · (ClienteId, Fecha DESC) INCLUDE (Total, Estado) WHERE ([Activo]=(1))'), t)
assert.ok(t.includes('DESHABILITADO'))
assert.ok(t.includes('- FK_Ventas_Cli: (ClienteId) → dbo.CatClientes (Id) · ON DELETE CASCADE · sin confiar (no validada)'), t)
assert.ok(t.includes('· DESHABILITADA'))
assert.ok(t.includes('Claves foráneas que llegan a la tabla (1):\n- dbo.VentasDet.FK_Det_Ventas: (VentaId) → (Id)'), t)
assert.ok(t.includes('- CHECK CK_Total: ([Total]>=(0))') && t.includes("- DEFAULT Estado = ('A')"))
assert.ok(t.includes('Triggers: trAud, trIns (INSTEAD OF) (deshabilitado)'))
assert.ok(formatTableMeta({ indexes: [], fks: [], referencedBy: [], checks: [], defaults: [], triggers: [] }).includes('es un montón')) // sin índices: se dice
assert.ok(!formatTableMeta({ indexes: [], fks: [], referencedBy: [], checks: [], defaults: [], triggers: [] }).includes('Claves foráneas'))
console.log('tablemeta: ok')
