/// <reference types="node" />
// Pruebas de "Script como…". Ejecutar: npm test
import assert from 'node:assert/strict'
import { alterFromCreate, fkAction, formatType, scriptCreateTable, scriptDelete, scriptDrop, scriptExec, scriptFunctionCall, scriptInsert, scriptSelect, scriptUpdate, type TableDdl } from './scriptgen.ts'
import type { Routine, Table } from './sql/intellisense.ts'

const t: Table = {
  schema: 'dbo', name: 'Cliente', kind: 'Table',
  cols: [
    { name: 'Id', type: 'int', nullable: false, pk: true, identity: true },
    { name: 'Nombre', type: 'varchar(50)', nullable: true, pk: false },
    { name: 'Saldo', type: 'decimal(10,2)', nullable: false, pk: false },
    { name: 'Version', type: 'timestamp', nullable: false, pk: false },
  ],
}

assert.equal(scriptSelect(t, 1000), 'SELECT TOP (1000)\n    [Id],\n    [Nombre],\n    [Saldo],\n    [Version]\nFROM [dbo].[Cliente];')
assert.ok(!scriptSelect(t).includes('TOP'))
// INSERT sin IDENTITY ni rowversion; UPDATE sin la llave y filtrado por ella
assert.equal(scriptInsert(t), 'INSERT INTO [dbo].[Cliente]\n    ([Nombre], [Saldo])\nVALUES\n    (<Nombre, varchar(50),>, <Saldo, decimal(10,2),>);')
assert.equal(scriptUpdate(t), 'UPDATE [dbo].[Cliente]\nSET\n    [Nombre] = <Nombre, varchar(50),>,\n    [Saldo] = <Saldo, decimal(10,2),>\nWHERE [Id] = <Id, int,>;')
assert.equal(scriptDelete(t), 'DELETE FROM [dbo].[Cliente]\nWHERE [Id] = <Id, int,>;')
// sin llave primaria: marcador genérico
const heap: Table = { ...t, cols: t.cols.map(c => ({ ...c, pk: false })) }
assert.ok(scriptDelete(heap).endsWith('WHERE <Search Conditions,,>;'))
// nombres con corchetes
assert.equal(scriptSelect({ ...t, name: 'a]b', cols: [t.cols[1]] }), 'SELECT\n    [Nombre]\nFROM [dbo].[a]]b];')

// DROP compatible con SQL Server 2008 (sin DROP IF EXISTS)
assert.equal(scriptDrop('table', 'dbo', 'Cliente'), "IF OBJECT_ID(N'[dbo].[Cliente]', N'U') IS NOT NULL\n    DROP TABLE [dbo].[Cliente];")
assert.equal(scriptDrop('proc', 'dbo', "o'k"), "IF OBJECT_ID(N'[dbo].[o''k]', N'P') IS NOT NULL\n    DROP PROCEDURE [dbo].[o'k];")
assert.ok(scriptDrop('func', 'dbo', 'f').includes("N'TF'") && scriptDrop('func', 'dbo', 'f').includes('DROP FUNCTION [dbo].[f];'))

// ALTER a partir de la definición
assert.equal(alterFromCreate('CREATE PROCEDURE dbo.P AS SELECT 1'), 'ALTER PROCEDURE dbo.P AS SELECT 1')
assert.equal(alterFromCreate('create  proc dbo.P\nAS SELECT 1'), 'ALTER proc dbo.P\nAS SELECT 1')
assert.equal(alterFromCreate('CREATE OR ALTER VIEW v AS SELECT 1'), 'ALTER VIEW v AS SELECT 1')
assert.equal(alterFromCreate('/* CREATE VIEW falso */\nCREATE VIEW v AS SELECT 1'), '/* CREATE VIEW falso */\nALTER VIEW v AS SELECT 1') // el CREATE del comentario no cuenta
assert.equal(alterFromCreate('SELECT 1'), 'SELECT 1')

// EXEC y llamada a función
const r: Routine = { schema: 'dbo', name: 'GetCliente', kind: 'Procedure', params: [{ name: '@Id', type: 'int', out: false }, { name: '@Total', type: 'int', out: true }] }
assert.equal(scriptExec(r), 'DECLARE @Total int;\n\nEXEC [dbo].[GetCliente]\n    @Id = <Id, int,>,\n    @Total = @Total OUTPUT;')
assert.equal(scriptExec({ ...r, params: [] }), 'EXEC [dbo].[GetCliente];')
assert.equal(scriptFunctionCall({ ...r, kind: 'Function', name: 'fn', params: [r.params[0]] }), 'SELECT [dbo].[fn](<Id, int,>);')

// tipos
assert.equal(formatType('varchar', 50, 0, 0), 'varchar(50)')
assert.equal(formatType('nvarchar', 100, 0, 0), 'nvarchar(50)') // max_length cuenta bytes
assert.equal(formatType('nvarchar', -1, 0, 0), 'nvarchar(max)')
assert.equal(formatType('decimal', 9, 10, 2), 'decimal(10, 2)')
assert.equal(formatType('datetime2', 8, 27, 7), 'datetime2(7)')
assert.equal(formatType('int', 4, 10, 0), 'int')
assert.equal(fkAction(1, 'DELETE'), ' ON DELETE CASCADE')
assert.equal(fkAction(2, 'UPDATE'), ' ON UPDATE SET NULL')
assert.equal(fkAction(0, 'DELETE'), '')

// CREATE TABLE completo
const ddl: TableDdl = {
  schema: 'dbo', name: 'Pedido',
  columns: [
    { name: 'Id', type: 'int', nullable: false, identity: { seed: '1', increment: '1' }, computed: null, defaultName: null, defaultDef: null, collation: null },
    { name: 'ClienteId', type: 'int', nullable: false, identity: null, computed: null, defaultName: null, defaultDef: null, collation: null },
    { name: 'Estado', type: 'varchar(10)', nullable: true, identity: null, computed: null, defaultName: 'DF_Pedido_Estado', defaultDef: "('nuevo')", collation: null },
    { name: 'Total', type: 'decimal(10, 2)', nullable: false, identity: null, computed: null, defaultName: null, defaultDef: null, collation: null },
    { name: 'Doble', type: 'int', nullable: true, identity: null, computed: '([Total]*(2))', defaultName: null, defaultDef: null, collation: null },
  ],
  indexes: [
    { name: 'PK_Pedido', clustered: true, unique: true, primaryKey: true, uniqueConstraint: false, filter: null, keys: [{ name: 'Id', desc: false }], included: [] },
    { name: 'UQ_Pedido_Estado', clustered: false, unique: true, primaryKey: false, uniqueConstraint: true, filter: null, keys: [{ name: 'Estado', desc: false }], included: [] },
    { name: 'IX_Pedido_Cliente', clustered: false, unique: false, primaryKey: false, uniqueConstraint: false, filter: '([Total]>(0))', keys: [{ name: 'ClienteId', desc: true }], included: ['Total'] },
  ],
  fks: [{ name: 'FK_Pedido_Cliente', refSchema: 'dbo', refTable: 'Cliente', cols: ['ClienteId'], refCols: ['Id'], onDelete: ' ON DELETE CASCADE', onUpdate: '' }],
  checks: [{ name: 'CK_Pedido_Total', definition: '([Total]>=(0))' }],
}
assert.equal(
  scriptCreateTable(ddl),
  [
    'CREATE TABLE [dbo].[Pedido] (',
    '    [Id] int IDENTITY(1, 1) NOT NULL,',
    '    [ClienteId] int NOT NULL,',
    "    [Estado] varchar(10) NULL CONSTRAINT [DF_Pedido_Estado] DEFAULT ('nuevo'),",
    '    [Total] decimal(10, 2) NOT NULL,',
    '    [Doble] AS ([Total]*(2)),',
    '    CONSTRAINT [PK_Pedido] PRIMARY KEY CLUSTERED ([Id] ASC),',
    '    CONSTRAINT [UQ_Pedido_Estado] UNIQUE NONCLUSTERED ([Estado] ASC)',
    ');',
    '',
    'CREATE NONCLUSTERED INDEX [IX_Pedido_Cliente] ON [dbo].[Pedido] ([ClienteId] DESC) INCLUDE ([Total]) WHERE ([Total]>(0));',
    '',
    'ALTER TABLE [dbo].[Pedido] ADD CONSTRAINT [FK_Pedido_Cliente] FOREIGN KEY ([ClienteId]) REFERENCES [dbo].[Cliente] ([Id]) ON DELETE CASCADE;',
    '',
    'ALTER TABLE [dbo].[Pedido] ADD CONSTRAINT [CK_Pedido_Total] CHECK ([Total]>=(0));',
  ].join('\n'),
)

console.log('scriptgen: ok')
