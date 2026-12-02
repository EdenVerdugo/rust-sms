/// <reference types="node" />
// Pruebas del script de sincronización de datos. Ejecutar: npm test
import assert from 'node:assert/strict'
import { buildDataScript, statementCount } from './datacmp.ts'

const id = { name: 'Id', type: 'int' }, nombre = { name: 'Nombre', type: 'string' }, fecha = { name: 'Fecha', type: 'datetime' }
const T = '[db].[dbo].[Clientes]'

const s = buildDataScript(T, [id], [id, nombre, fecha], {
  deletes: [[7]],
  updates: [{ key: [2], set: [{ col: nombre, value: "O'Neil" }, { col: fecha, value: null }] }],
  inserts: [[9, 'Nueva', '2026-12-02 10:00:00']],
})
assert.ok(s.startsWith('SET XACT_ABORT ON;')); assert.match(s, /COMMIT TRAN;$/)
assert.match(s, /DELETE FROM \[db\]\.\[dbo\]\.\[Clientes\] WHERE \[Id\] = 7; SET @n = @@ROWCOUNT;/)
assert.match(s, /UPDATE \[db\]\.\[dbo\]\.\[Clientes\] SET \[Nombre\] = N'O''Neil', \[Fecha\] = NULL WHERE \[Id\] = 2;/)
assert.match(s, /INSERT INTO \[db\]\.\[dbo\]\.\[Clientes\] \(\[Id\], \[Nombre\], \[Fecha\]\) VALUES \(9, N'Nueva', '2026-12-02T10:00:00'\);/)
// orden: DELETE, UPDATE, INSERT, y una verificación por sentencia
assert.ok(s.indexOf('DELETE FROM') < s.indexOf('UPDATE ') && s.indexOf('UPDATE ') < s.indexOf('INSERT INTO'))
assert.equal(s.match(/IF @n <> 1 BEGIN ROLLBACK TRAN;/g)!.length, 3)
assert.match(s, /El INSERT \(Id = 9\) afectó %d filas/)
assert.equal(statementCount({ deletes: [[1]], updates: [], inserts: [[2]] }), 2)

// IDENTITY: los INSERT van entre SET IDENTITY_INSERT ON y OFF, solo si hay inserts
const idc = { name: 'Id', type: 'int', identity: true }
const withId = buildDataScript(T, [idc], [idc, nombre], { deletes: [], updates: [], inserts: [[1, 'a']] })
assert.ok(withId.indexOf('IDENTITY_INSERT [db].[dbo].[Clientes] ON') < withId.indexOf('INSERT INTO') && withId.indexOf('INSERT INTO') < withId.indexOf('IDENTITY_INSERT [db].[dbo].[Clientes] OFF'))
assert.ok(!buildDataScript(T, [idc], [idc, nombre], { deletes: [[1]], updates: [], inserts: [] }).includes('IDENTITY_INSERT'))

// llave compuesta, con NULL y con % en el mensaje
const a = { name: 'A', type: 'int' }, b = { name: 'B', type: 'string' }
const c = buildDataScript('[t]', [a, b], [a, b, nombre], { deletes: [[1, null]], updates: [{ key: [1, '50% off'], set: [{ col: nombre, value: 'x' }] }], inserts: [] })
assert.match(c, /WHERE \[A\] = 1 AND \[B\] IS NULL;/)
assert.match(c, /WHERE \[A\] = 1 AND \[B\] = N'50% off'/)
assert.match(c, /\(A = 1, B = 50%% off\)/)

console.log('datacmp: ok')
