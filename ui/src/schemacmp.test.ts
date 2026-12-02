/// <reference types="node" />
// Pruebas de la comparación de esquemas. Ejecutar: npm test
import assert from 'node:assert/strict'
import { buildSnapshot, diffSchemas, normalize, schemaSql } from './schemacmp.ts'
import type { Value } from './api.ts'

const col = (t: string, c: string, type: string, len: number, nullable: boolean, def: [string, string] | null = null, extra: Value[] = []): Value[] =>
  ['dbo', t, c, type, len, 0, 0, nullable, null, null, null, def?.[0] ?? null, def?.[1] ?? null, null, ...extra]
const idx = (t: string, name: string, pk: boolean, unique: boolean, c: string, type = 1): Value[] => ['dbo', t, name, type, unique, pk, false, null, c, false, false]

const snap = (cols: Value[][], idxs: Value[][] = [], fks: Value[][] = [], checks: Value[][] = [], mods: Value[][] = []) =>
  buildSnapshot('db', [{ rows: cols }, { rows: idxs }, { rows: fks }, { rows: checks }, { rows: mods }])

// la consulta cubre los cinco result sets y filtra las tablas de sistema
const sql = schemaSql('mi]db')
assert.equal(sql.split(';').filter(s => s.trim().startsWith('SELECT')).length, 5)
assert.match(sql, /\[mi\]\]db\]\.sys\.tables/); assert.match(sql, /is_ms_shipped = 0/)

// origen y destino iguales: sin diferencias
const base = () => snap([col('Cli', 'Id', 'int', 4, false), col('Cli', 'Nombre', 'nvarchar', 100, true)], [idx('Cli', 'PK_Cli', true, true, 'Id')])
assert.deepEqual(diffSchemas(base(), base()), [])

// tabla que solo está en el origen → crear; solo en el destino → eliminar (al final)
const origen = snap([col('Cli', 'Id', 'int', 4, false), col('Nuevo', 'x', 'int', 4, true)])
const destino = snap([col('Cli', 'Id', 'int', 4, false), col('Viejo', 'y', 'int', 4, true)])
const d1 = diffSchemas(origen, destino)
assert.deepEqual(d1.map(d => `${d.change}:${d.name}`), ['create:dbo.Nuevo', 'drop:dbo.Viejo'])
assert.match(d1[0].script, /CREATE TABLE \[dbo\]\.\[Nuevo\]/); assert.match(d1[1].script, /DROP TABLE \[dbo\]\.\[Viejo\]/)
assert.equal(d1[0].dst, null); assert.equal(d1[1].src, null)

// columnas: agregar (NOT NULL sin default avisa), cambiar tipo y nulabilidad, eliminar
const o2 = snap([col('T', 'Id', 'int', 4, false), col('T', 'Nuevo', 'int', 4, false), col('T', 'Nombre', 'nvarchar', 200, false)])
const d2 = snap([col('T', 'Id', 'int', 4, false), col('T', 'Nombre', 'nvarchar', 100, true), col('T', 'Sobra', 'int', 4, true)])
const t2 = diffSchemas(o2, d2)
assert.equal(t2.length, 1); assert.equal(t2[0].change, 'alter')
assert.match(t2[0].script, /ALTER TABLE \[dbo\]\.\[T\] ADD \[Nuevo\] int NOT NULL;/)
assert.match(t2[0].script, /OJO: Nuevo es NOT NULL/)
assert.match(t2[0].script, /ALTER COLUMN \[Nombre\] nvarchar\(100\) NOT NULL;/)
assert.match(t2[0].script, /DROP COLUMN \[Sobra\];/)
assert.ok(t2[0].detail.some(l => l.startsWith('+ columna Nuevo')) && t2[0].detail.some(l => l.startsWith('~ columna Nombre')) && t2[0].detail.some(l => l.startsWith('- columna Sobra')))
// el orden: primero se quitan columnas, después se agregan o cambian
assert.ok(t2[0].script.indexOf('DROP COLUMN') < t2[0].script.indexOf('ADD [Nuevo]'))

// valor por defecto: se quita el anterior y se agrega el nuevo
const o3 = snap([col('T', 'a', 'int', 4, true, ['DF_a', '((5))'])])
const d3 = snap([col('T', 'a', 'int', 4, true, ['DF_old', '((1))'])])
const t3 = diffSchemas(o3, d3)[0]
assert.match(t3.script, /DROP CONSTRAINT \[DF_old\];\nALTER TABLE \[dbo\]\.\[T\] ADD CONSTRAINT \[DF_a\] DEFAULT \(\(5\)\) FOR \[a\];/)

// índices y llave primaria: faltante, distinto y sobrante; las mayúsculas no cuentan
const oi = snap([col('T', 'a', 'int', 4, false), col('T', 'b', 'int', 4, true)], [idx('T', 'PK_T', true, true, 'a'), idx('T', 'IX_b', false, false, 'b', 2)])
const di = snap([col('T', 'A', 'int', 4, false), col('T', 'b', 'int', 4, true)], [idx('T', 'pk_t', true, true, 'a'), idx('T', 'IX_viejo', false, false, 'b', 2)])
const ti = diffSchemas(oi, di)[0]
assert.match(ti.script, /DROP INDEX \[IX_viejo\] ON/); assert.match(ti.script, /CREATE NONCLUSTERED INDEX \[IX_b\] ON \[dbo\]\.\[T\] \(\[b\] ASC\)/)
assert.ok(!/PRIMARY KEY/.test(ti.script)) // la PK es la misma aunque cambie el uso de mayúsculas

// restricciones con nombre autogenerado (PK__t__3213E83F…): el nombre cambia entre bases y no es una diferencia
const op = snap([col('T', 'a', 'int', 4, false)], [idx('T', 'PK__T__3213E83F9F36DA8B', true, true, 'a')])
const dp = snap([col('T', 'a', 'int', 4, false)], [idx('T', 'PK__T__3213E83F7465BFA1', true, true, 'a')])
assert.deepEqual(diffSchemas(op, dp), [])
// pero si la llave cambia de columnas sí se detecta, aunque el nombre sea distinto
const dp2 = snap([col('T', 'a', 'int', 4, false), col('T', 'b', 'int', 4, false)], [idx('T', 'PK__T__3213E83F7465BFA1', true, true, 'b')])
const tp2 = diffSchemas(op, dp2)[0]
assert.match(tp2.script, /DROP CONSTRAINT \[PK__T__3213E83F7465BFA1\]/); assert.match(tp2.script, /ADD CONSTRAINT \[PK__T__3213E83F9F36DA8B\] PRIMARY KEY/)

// claves foráneas y CHECK
const fk = (name: string, delAct = 0): Value[] => ['dbo', 'H', name, 'dbo', 'P', 'pid', 'id', delAct, 0]
const oh = snap([col('H', 'pid', 'int', 4, true)], [], [fk('FK_H_P', 1)], [['dbo', 'H', 'CK1', '([pid]>(0))']])
const dh = snap([col('H', 'pid', 'int', 4, true)], [], [fk('FK_H_P', 0)], [['dbo', 'H', 'CK1', '([pid]>(1))']])
const th = diffSchemas(oh, dh)[0]
assert.match(th.script, /DROP CONSTRAINT \[FK_H_P\];/); assert.match(th.script, /ADD CONSTRAINT \[FK_H_P\] FOREIGN KEY \(\[pid\]\) REFERENCES \[dbo\]\.\[P\] \(\[id\]\) ON DELETE CASCADE/)
assert.match(th.script, /ADD CONSTRAINT \[CK1\] CHECK \(\[pid\]>\(0\)\)/)
assert.ok(th.script.indexOf('DROP CONSTRAINT [FK_H_P]') < th.script.indexOf('ADD CONSTRAINT [FK_H_P]'))

// vistas, procedimientos, funciones y triggers: crear, modificar (se ignoran espacios y saltos de línea) y eliminar
const mod = (n: string, type: string, def: string, parent: string | null = null): Value[] => ['dbo', n, type, parent, def]
const om = snap([], [], [], [], [mod('v1', 'V', 'CREATE VIEW dbo.v1 AS SELECT 1 AS a'), mod('p1', 'P', 'CREATE PROCEDURE dbo.p1 AS SELECT 2'), mod('p2', 'P', 'CREATE PROCEDURE dbo.p2 AS SELECT 1'), mod('f1', 'FN', 'CREATE FUNCTION dbo.f1() RETURNS int AS BEGIN RETURN 1 END')])
const dm = snap([], [], [], [], [mod('p1', 'P', 'CREATE PROCEDURE dbo.p1 AS SELECT 99'), mod('p2', 'P', 'CREATE PROCEDURE dbo.p2 AS SELECT 1  \r\n'), mod('viejo', 'P', 'CREATE PROCEDURE dbo.viejo AS SELECT 0'), mod('tr1', 'TR', 'CREATE TRIGGER dbo.tr1 ON dbo.T AFTER INSERT AS SELECT 1', 'T')])
const tm = diffSchemas(om, dm)
assert.deepEqual(tm.map(d => `${d.change}:${d.group}:${d.name}`), ['create:view:dbo.v1', 'create:func:dbo.f1', 'alter:proc:dbo.p1', 'drop:trigger:dbo.tr1', 'drop:proc:dbo.viejo'])
assert.match(tm[0].script, /^CREATE VIEW/); assert.match(tm[2].script, /^ALTER PROCEDURE dbo\.p1/) // modificar = ALTER con la definición del origen
assert.match(tm[3].script, /DROP TRIGGER \[dbo\]\.\[tr1\]/); assert.match(tm[4].script, /DROP PROCEDURE \[dbo\]\.\[viejo\]/)
assert.equal(normalize('a  \r\nb\r\n\r\n'), 'a\nb')

console.log('schemacmp: ok')
