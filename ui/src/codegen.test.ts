/// <reference types="node" />
// Pruebas de los generadores de código/SQL y del formato de columnas. Ejecutar: npm test
import assert from 'node:assert/strict'
import { extractTableName, parseExecCall, parseTableRef, sqlLiteral, toCSharp, toDelete, toEndpoint, toInsert, toTypeScript, toUpdate, toZod, type Data } from './codegen.ts'
import { display, formatDate, formatNumber, suggestKind } from './colformat.ts'

const d: Data = {
  columns: ['Id', 'Nombre', 'Activo', 'Saldo', 'Alta', 'Notas'],
  types: ['int', 'string', 'bool', 'decimal', 'datetime', 'string'],
  rows: [[1, "O'Brien", true, '12.50', '2026-12-01 10:00:00', null], [2, 'Ñandú', false, '0.00', '2026-12-02 11:30:00', 'ok']],
}

// código
assert.equal(toTypeScript(d, 'Cliente'), 'interface Cliente {\n  Id: number\n  Nombre: string\n  Activo: boolean\n  Saldo: number\n  Alta: string\n  Notas: string | null\n}')
assert.ok(toCSharp(d, 'Cliente').includes('public decimal Saldo { get; set; }'))
assert.ok(toCSharp(d, 'Cliente').includes('public string? Notas { get; set; }'))
assert.ok(toCSharp(d, 'C').includes('public DateTime Alta'))
assert.ok(toZod(d, 'Cliente').includes('Alta: z.coerce.date(),') && toZod(d, 'Cliente').includes('Notas: z.string().nullable(),'))
// nombres raros
const weird: Data = { columns: ['Nombre completo', '1a'], types: ['string', 'int'], rows: [['x', 1]] }
assert.ok(toCSharp(weird, 'W').includes('public string Nombre_completo') && toCSharp(weird, 'W').includes('public int _1a'))
assert.ok(toTypeScript(weird, 'W').includes('"Nombre completo": string'))
// intn: int salvo que los valores no quepan en 32 bits
assert.ok(toCSharp({ columns: ['n'], types: ['intn'], rows: [[1], [null]] }, 'X').includes('public int? n'))
assert.ok(toCSharp({ columns: ['n'], types: ['intn'], rows: [[5000000000]] }, 'X').includes('public long n'))

// literales SQL
assert.equal(sqlLiteral(null), 'NULL')
assert.equal(sqlLiteral("O'Brien", 'string'), "'O''Brien'")
assert.equal(sqlLiteral('Ñandú', 'string'), "N'Ñandú'")
assert.equal(sqlLiteral('12.50', 'decimal'), '12.50')
assert.equal(sqlLiteral('9007199254740993', 'bigint'), '9007199254740993')
assert.equal(sqlLiteral('0xCAFE', 'binary'), '0xCAFE')
assert.equal(sqlLiteral('0xCAFE', 'string'), "'0xCAFE'")
assert.equal(sqlLiteral(true, 'bool'), '1')
assert.equal(sqlLiteral('12abc', 'decimal'), "'12abc'") // no numérico: se cita, no rompe el SQL

// tablas
assert.equal(extractTableName('SELECT * FROM [dbo].[Mi Tabla] t WHERE 1=1'), '[dbo].[Mi Tabla]')
assert.equal(extractTableName('select a from Otra..Cliente c'), 'Otra..Cliente')
assert.equal(extractTableName('SELECT 1'), null)
assert.deepEqual(parseTableRef('Otra..Cliente'), { database: 'Otra', schema: 'dbo', table: 'Cliente' })
assert.deepEqual(parseTableRef('[B].[sales].[Mi Tabla]'), { database: 'B', schema: 'sales', table: 'Mi Tabla' })
assert.deepEqual(parseTableRef('Cliente'), { database: null, schema: 'dbo', table: 'Cliente' })

// INSERT / UPDATE / DELETE
const ins = toInsert({ ...d, rows: [d.rows[0]] }, '[dbo].[Cliente]')
assert.equal(ins, "INSERT INTO [dbo].[Cliente] ([Id], [Nombre], [Activo], [Saldo], [Alta], [Notas]) VALUES (1, 'O''Brien', 1, 12.50, '2026-12-01 10:00:00', NULL);")
const upd = toUpdate(d.columns, d.types, d.rows[0], [0, 1, 3], '[dbo].[Cliente]', ['Id'])
assert.equal(upd, "UPDATE [dbo].[Cliente]\nSET [Nombre] = 'O''Brien',\n    [Saldo] = 12.50\nWHERE [Id] = 1;") // la llave no va en el SET
assert.equal(toUpdate(d.columns, d.types, d.rows[0], [0], '[t]', ['Id']), null) // solo la llave: nada que actualizar
assert.equal(toUpdate(d.columns, d.types, d.rows[0], [1], '[t]', ['Otra']), null) // la llave no está en el resultado
assert.equal(toDelete(d.columns, d.types, d.rows, [0, 1], '[dbo].[Cliente]', ['Id']), 'BEGIN TRAN\n\nDELETE FROM [dbo].[Cliente]\nWHERE [Id] IN (1, 2);\n\n-- COMMIT TRAN')
assert.ok(toDelete(d.columns, d.types, d.rows, [0, 1], '[t]', ['Id', 'Nombre'])!.split('DELETE FROM').length === 3) // compuesta: una por fila

// endpoint
assert.deepEqual(parseExecCall('EXEC dbo.GetCliente @Id = 5'), { schema: 'dbo', name: 'GetCliente' })
assert.equal(parseExecCall('SELECT 1'), null)
const ep = toEndpoint(
  { columns: ['Id'], types: ['int'], rows: [[1]] },
  'EXEC dbo.GetCliente @Id = 5',
  { schema: 'dbo', name: 'GetCliente', kind: 'Procedure', params: [{ name: '@Id', type: 'int', out: false }, { name: '@Total', type: 'decimal(10,2)', out: true }] },
)
assert.equal(ep.title, 'Endpoint — GetCliente')
assert.ok(ep.code.includes('public class GetClienteResult'))
assert.ok(ep.code.includes('cmd.CommandType = CommandType.StoredProcedure;'))
assert.ok(ep.code.includes('new SqlParameter("@Total", SqlDbType.Decimal)'))
assert.ok(ep.code.includes('app.MapGet("/api/get-cliente", async (SqlConnection conn, int id, CancellationToken ct)'))
const plain = toEndpoint({ columns: ['Id'], types: ['int'], rows: [[1]] }, 'SELECT Id FROM dbo.Cliente')
assert.equal(plain.title, 'Endpoint — GetCliente')
assert.ok(plain.code.includes('public class ClienteDto') && plain.code.includes('new SqlCommand("SELECT Id FROM dbo.Cliente", conn)'))

// formato de columnas
assert.equal(formatNumber('1234567.891', { thousands: true, decimals: 2 }), '1,234,567.89')
assert.equal(formatNumber(1234, { thousands: true, decimals: null }), '1,234')
assert.equal(formatNumber('abc', { thousands: true, decimals: null }), null)
assert.equal(formatDate('2026-12-01 21:07:11.843', 'DD/MM/YYYY hh:mm A'), '01/12/2026 09:07 PM')
assert.equal(formatDate('2026-12-01', 'DD MMM YY'), '01 Dic 26')
assert.equal(formatDate('hola', 'YYYY'), null)
assert.equal(display('2026-12-01', { kind: 'date', pattern: 'DD MMM' }), '01 Dic')
assert.equal(display(null), 'NULL')
assert.equal(display('x', { kind: 'number', thousands: true, decimals: null }), 'x') // no aplica: valor tal cual
assert.equal(suggestKind('decimal'), 'number')
assert.equal(suggestKind('datetime'), 'date')
assert.equal(suggestKind('string'), null)

console.log('codegen: ok')
