/// <reference types="node" />
// Pruebas de la edición de datos en la grilla. Ejecutar: npm test
import assert from 'node:assert/strict'
import { buildScript, isEditableType, literal, parseInput, sameValue } from './gridedit.ts'

const ok = (t: string, c: string) => { const r = parseInput(t, c); assert.ok(r.ok, `${c} «${t}» debía ser válido`); return (r as { value: unknown }).value }
const no = (t: string, c: string) => assert.ok(!parseInput(t, c).ok, `${c} «${t}» debía fallar`)

// enteros
assert.equal(ok(' 42 ', 'int'), 42); assert.equal(ok('-7', 'int'), -7); assert.equal(ok('+5', 'int'), 5)
assert.equal(ok('9007199254740993', 'bigint'), '9007199254740993') // fuera del rango seguro: texto
assert.equal(ok('', 'int'), null)
no('4.5', 'int'); no('abc', 'int'); no('1e3', 'bigint')
// reales y decimales
assert.equal(ok('1.5', 'float'), 1.5); assert.equal(ok('1e3', 'float'), 1000); assert.equal(ok('.5', 'float'), 0.5)
assert.equal(ok('12.50', 'decimal'), '12.50') // el decimal conserva lo escrito
assert.equal(ok('3', 'money'), '3')
no('1,5', 'decimal'); no('x', 'float')
// bit
assert.equal(ok('1', 'bool'), true); assert.equal(ok('False', 'bool'), false); assert.equal(ok('sí', 'bool'), true); assert.equal(ok('', 'bool'), null)
no('2', 'bool'); no('quizá', 'bool')
// fechas y GUID
assert.equal(ok('2026-12-01', 'date'), '2026-12-01')
assert.equal(ok('2026-12-01T10:20:30', 'datetime'), '2026-12-01 10:20:30') // T → espacio al guardarlo en la celda
assert.equal(ok('2026-12-01', 'datetime'), '2026-12-01')
assert.equal(ok('10:20', 'time'), '10:20')
no('01/12/2026', 'date'); no('2026-12-01 25', 'datetime'); no('10', 'time')
assert.ok(ok('2026-12-01 10:00:00 +02:00', 'datetimeoffset'))
assert.equal(literal('2026-12-01 10:00:00.5 +02:00', 'datetimeoffset'), "'2026-12-01T10:00:00.5+02:00'") // con T, SQL Server no admite el espacio antes de la zona
assert.equal(literal('2026-12-01 10:00:00.123', 'datetime'), "'2026-12-01T10:00:00.123'")
assert.equal(ok('6F9619FF-8B86-D011-B42D-00C04FC964FF', 'guid'), '6F9619FF-8B86-D011-B42D-00C04FC964FF'); no('123', 'guid')
// texto: lo escrito tal cual, vacío incluido (no es NULL)
assert.equal(ok('', 'string'), ''); assert.equal(ok('  hola ', 'string'), '  hola ')
// tipos que no se editan
assert.ok(!isEditableType('binary') && !isEditableType('xml') && isEditableType('string') && isEditableType('intn'))
no('x', 'binary')

assert.ok(sameValue(5, '5') && sameValue(null, undefined) && !sameValue(null, '') && !sameValue(1, 2) && sameValue(true, true))

// script: UPDATE por llave con verificación de 1 fila, DELETE, y todo en una transacción
const keys = [{ name: 'Id', type: 'int' }]
const name = { name: 'Nombre', type: 'string' }, fecha = { name: 'Fecha', type: 'datetime' }, activo = { name: 'Activo', type: 'bool' }
const script = buildScript('[dbo].[Clientes]', keys, [
  { key: [5], set: [{ col: name, value: "O'Brien" }, { col: fecha, value: '2026-12-01 10:00:00' }, { col: activo, value: true }] },
  { key: [6], set: [{ col: name, value: null }] },
], [[9]])
assert.ok(script.startsWith('SET XACT_ABORT ON;'))
assert.match(script, /BEGIN TRAN;/); assert.match(script, /COMMIT TRAN;\s*$/)
assert.match(script, /UPDATE \[dbo\]\.\[Clientes\] SET \[Nombre\] = N'O''Brien', \[Fecha\] = '2026-12-01T10:00:00', \[Activo\] = 1 WHERE \[Id\] = 5; SET @n = @@ROWCOUNT;/)
assert.match(script, /SET \[Nombre\] = NULL WHERE \[Id\] = 6;/)
assert.match(script, /DELETE FROM \[dbo\]\.\[Clientes\] WHERE \[Id\] = 9; SET @n = @@ROWCOUNT;/)
assert.equal(script.match(/IF @n <> 1 BEGIN ROLLBACK TRAN;/g)!.length, 3) // una verificación por sentencia
assert.match(script, /RAISERROR\(N'El UPDATE \(Id = 5\) afectó %d filas en vez de 1: se revirtió todo\.', 16, 1, @n\)/)

// llave compuesta y valores con % o comillas en el mensaje de error
const compuesta = buildScript('[t]', [{ name: 'A', type: 'int' }, { name: 'B', type: 'string' }], [{ key: [1, '50% off'], set: [{ col: name, value: 'x' }] }], [])
assert.match(compuesta, /WHERE \[A\] = 1 AND \[B\] = N'50% off'/)
assert.match(compuesta, /\(A = 1, B = 50%% off\)/) // % escapado dentro del RAISERROR

// filas nuevas: solo las columnas con valor; sin ninguna, DEFAULT VALUES; van después de los UPDATE y los DELETE
const ins = buildScript('[dbo].[T]', keys, [{ key: [1], set: [{ col: name, value: 'x' }] }], [[2]], [
  { cols: [{ col: name, value: "O'Hara" }, { col: activo, value: false }] },
  { cols: [] },
])
assert.match(ins, /INSERT INTO \[dbo\]\.\[T\] \(\[Nombre\], \[Activo\]\) VALUES \(N'O''Hara', 0\); SET @n = @@ROWCOUNT;/)
assert.match(ins, /INSERT INTO \[dbo\]\.\[T\] DEFAULT VALUES; SET @n = @@ROWCOUNT;/)
assert.ok(ins.indexOf('UPDATE ') < ins.indexOf('DELETE FROM') && ins.indexOf('DELETE FROM') < ins.indexOf('INSERT INTO'))
assert.equal(ins.match(/IF @n <> 1 BEGIN ROLLBACK TRAN;/g)!.length, 4) // DELETE, UPDATE y dos INSERT
assert.match(ins, /RAISERROR\(N'El INSERT afectó %d filas en vez de 1/)
// sin inserts el script es el de siempre
assert.ok(!buildScript('[t]', keys, [], [[1]]).includes('INSERT'))

// IDENTITY con valor explícito: IDENTITY_INSERT se enciende y se apaga alrededor de ese INSERT, y solo de ese
const idIns = buildScript('[dbo].[T]', keys, [], [], [{ cols: [{ col: { name: 'Id', type: 'int', identity: true }, value: 7 }, { col: { name: 'A', type: 'string' }, value: 'x' }] }, { cols: [{ col: { name: 'A', type: 'string' }, value: 'y' }] }])
assert.match(idIns, /SET IDENTITY_INSERT \[dbo\]\.\[T\] ON; INSERT INTO \[dbo\]\.\[T\] \(\[Id\], \[A\]\) VALUES \(7, N'x'\); SET @n = @@ROWCOUNT; SET IDENTITY_INSERT \[dbo\]\.\[T\] OFF;/)
assert.equal(idIns.match(/IDENTITY_INSERT/g)!.length, 2)

console.log('gridedit: ok')
