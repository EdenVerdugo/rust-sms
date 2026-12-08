/// <reference types="node" />
// Pruebas del linter de T-SQL. Ejecutar: npm test
import assert from 'node:assert/strict'
import { catalogDiags, exportLintConfig, levelOf, lint, nolintEdit, parseLintConfig, RULES, setLintLevels } from './lint.ts'

const ids = (sql: string, off: string[] = []) => lint(sql, off).map(d => d.rule)
const has = (sql: string, id: string) => assert.ok(ids(sql).includes(id), `debería avisar ${id}: ${sql}`)
const not = (sql: string, id: string) => assert.ok(!ids(sql).includes(id), `no debería avisar ${id}: ${sql}`)

// UPDATE / DELETE sin WHERE
has('UPDATE dbo.T SET a = 1', 'update-sin-where')
not('UPDATE dbo.T SET a = 1 WHERE b = 2', 'update-sin-where')
not('UPDATE t SET a = CASE WHEN b = 1 THEN 1 ELSE 2 END WHERE c = 3', 'update-sin-where')
not('UPDATE a SET x = b.y FROM dbo.A a JOIN dbo.B b ON b.id = a.id', 'update-sin-where') // el JOIN filtra
not('UPDATE #t SET a = 1', 'update-sin-where')
not('UPDATE @t SET a = 1', 'update-sin-where')
not('MERGE t USING s ON s.id = t.id WHEN MATCHED THEN UPDATE SET a = 1;', 'update-sin-where')
not('CREATE TRIGGER x ON t AFTER INSERT, UPDATE AS SELECT 1', 'update-sin-where')
has('UPDATE t SET a = 1\nSELECT 1 WHERE 1 = 1', 'update-sin-where') // el WHERE es de otra sentencia
has('DELETE FROM dbo.T', 'delete-sin-where')
has('DELETE dbo.T', 'delete-sin-where')
not('DELETE FROM dbo.T WHERE id = 1', 'delete-sin-where')
not('DELETE a FROM dbo.A a JOIN dbo.B b ON b.id = a.id', 'delete-sin-where')
not('DELETE FROM #tmp', 'delete-sin-where')
not('ALTER TABLE x ADD CONSTRAINT fk FOREIGN KEY (a) REFERENCES y (a) ON DELETE CASCADE', 'delete-sin-where')
not('MERGE t USING s ON s.id = t.id WHEN MATCHED THEN DELETE;', 'delete-sin-where')

// = NULL
has('SELECT * FROM t WHERE a = NULL', 'igual-null')
has('SELECT * FROM t WHERE a <> NULL', 'igual-null')
has('SELECT * FROM t WHERE (a = 1 OR b != NULL)', 'igual-null')
not('SELECT * FROM t WHERE a IS NULL', 'igual-null')
not('UPDATE t SET a = NULL WHERE b = 1', 'igual-null')
not('DECLARE @x INT = NULL', 'igual-null')
not('SELECT @x = NULL', 'igual-null')
not('SELECT * FROM t WHERE a = 1\nEXEC p @x = NULL', 'igual-null')

// transacciones (solo en rutinas)
has('CREATE PROCEDURE p AS BEGIN SET NOCOUNT ON; BEGIN TRAN; UPDATE t SET a = 1 WHERE b = 1; END', 'begin-tran-sin-cierre')
not('CREATE PROCEDURE p AS BEGIN SET NOCOUNT ON; BEGIN TRAN; UPDATE t SET a = 1 WHERE b = 1; COMMIT; END', 'begin-tran-sin-cierre')
not('BEGIN TRAN\nUPDATE t SET a = 1 WHERE b = 1', 'begin-tran-sin-cierre') // consulta suelta: la transacción abierta es intencional

// SELECT * (no en EXISTS ni COUNT(*); «TOP n *» suelto es exploración, en una rutina sí)
has('CREATE VIEW v AS SELECT * FROM t', 'select-star')
has('CREATE VIEW v AS SELECT t.* FROM t', 'select-star')
has('CREATE VIEW v AS SELECT TOP 10 * FROM t', 'select-star')
has('SELECT * FROM t', 'select-star')
has('SELECT a, t.* FROM t', 'select-star')
not('SELECT TOP 100 * FROM t', 'select-star')
not('SELECT 2 * 3', 'select-star')
not('CREATE VIEW v AS SELECT COUNT(*) AS n, 2 * 3 AS m FROM t', 'select-star')
not('CREATE VIEW v AS SELECT a FROM t WHERE EXISTS (SELECT * FROM u WHERE u.id = t.id)', 'select-star')

// NOLOCK, INSERT, SET NOCOUNT
has('SELECT a FROM t WITH (NOLOCK)', 'nolock')
has('SELECT a FROM t (NOLOCK)', 'nolock')
has('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED', 'nolock')
has('INSERT INTO t VALUES (1, 2)', 'insert-sin-columnas')
has('INSERT dbo.T SELECT 1, 2', 'insert-sin-columnas')
not('INSERT INTO t (a, b) VALUES (1, 2)', 'insert-sin-columnas')
not('INSERT INTO #t SELECT 1', 'insert-sin-columnas')
not('INSERT INTO t DEFAULT VALUES', 'insert-sin-columnas')
not('CREATE TRIGGER x ON t AFTER INSERT AS SELECT 1', 'insert-sin-columnas')
has('CREATE PROCEDURE dbo.p AS SELECT 1', 'set-nocount')
not('CREATE PROCEDURE dbo.p AS BEGIN SET NOCOUNT ON; SELECT 1 END', 'set-nocount')
not('CREATE FUNCTION dbo.f() RETURNS INT AS BEGIN RETURN 1 END', 'set-nocount')

// funciones sobre columnas
has('SELECT 1 FROM t WHERE YEAR(Fecha) = 2026', 'funcion-en-columna')
has('SELECT 1 FROM t WHERE CONVERT(date, t.Fecha) = @d', 'funcion-en-columna')
has('SELECT 1 FROM t WHERE CAST(Fecha AS date) = @d', 'funcion-en-columna')
has('SELECT 1 FROM t JOIN u ON UPPER(t.n) = u.n', 'funcion-en-columna')
not('SELECT 1 FROM t WHERE Fecha = CONVERT(date, @d)', 'funcion-en-columna')
not('SELECT 1 FROM t WHERE Fecha >= DATEADD(day, -1, GETDATE())', 'funcion-en-columna')
not('SELECT YEAR(Fecha) FROM t', 'funcion-en-columna')
not('SELECT 1 FROM t WHERE a IN (SELECT YEAR(b) FROM u)', 'funcion-en-columna')
has('SELECT 1 FROM t WHERE a IN (SELECT 1 FROM u) AND LEN(n) > 3', 'funcion-en-columna') // vuelve a la cláusula de fuera

not("SELECT 1 FROM t WHERE ISNULL((SELECT TOP 1 a FROM u WHERE u.id = t.id), '') = 'x'", 'funcion-en-columna')

// otras
has('SELECT @@IDENTITY', 'identity')
has("EXEC ('SELECT ' + @c)", 'exec-dinamico')
not('EXEC dbo.p @x = 1', 'exec-dinamico')
has('DECLARE @a VARCHAR', 'tipo-sin-longitud')
has('SELECT CAST(a AS VARCHAR) FROM t', 'tipo-sin-longitud')
not('DECLARE @a VARCHAR(50), @b NVARCHAR(MAX)', 'tipo-sin-longitud')
has("SELECT 1 FROM t WHERE n LIKE '%abc'", 'like-comodin-inicial')
not("SELECT 1 FROM t WHERE n LIKE 'abc%'", 'like-comodin-inicial')
has('DECLARE c CURSOR FOR SELECT 1', 'cursor')
has('SELECT a FROM t ORDER BY 1', 'order-by-numero')
not('SELECT a FROM t ORDER BY a', 'order-by-numero')
has('SELECT 1 UNION SELECT 2', 'union-all')
not('SELECT 1 UNION ALL SELECT 2', 'union-all')
has('CREATE PROCEDURE sp_hacer AS SELECT 1', 'prefijo-sp')
not('CREATE PROCEDURE usp_hacer AS SELECT 1', 'prefijo-sp')

// desactivar: por regla y con -- nolint
assert.deepEqual(ids('DELETE FROM t', ['delete-sin-where']), [])
assert.deepEqual(ids('DELETE FROM t -- nolint'), [])
assert.deepEqual(ids('DELETE FROM t -- nolint: delete-sin-where'), [])
assert.deepEqual(ids('-- nolint: delete-sin-where\nDELETE FROM t'), [])
assert.deepEqual(ids('DELETE FROM t -- nolint: nolock'), ['delete-sin-where']) // otra regla: no silencia
assert.deepEqual(ids('SELECT 1\nDELETE FROM t'), ['delete-sin-where']) // sin comentario no hay silencio

// el mensaje explica y dice cómo silenciar; el rango cae sobre el código
{
  const sql = 'SELECT 1\nDELETE FROM dbo.T'
  const [d] = lint(sql)
  assert.equal(sql.slice(d.s, d.e), 'DELETE FROM dbo.T')
  assert.ok(d.message.includes('-- nolint: delete-sin-where') && d.message.includes('Borra todas'))
  assert.equal(d.level, 'error')
}
assert.equal(new Set(RULES.map(r => r.id)).size, RULES.length)


// ISNULL(col) <> ISNULL(col): no hay índice que usar, no se avisa; con = y una constante sí
not('SELECT 1 FROM t WHERE ISNULL(a, 0) <> ISNULL(b, 0)', 'funcion-en-columna')
not('SELECT 1 FROM t WHERE ISNULL(a, 0) != 1', 'funcion-en-columna')
has('SELECT 1 FROM t WHERE ISNULL(a, 0) = 0', 'funcion-en-columna')


// correcciones automáticas: se aplican los cambios del primer arreglo y se compara el texto resultante
{
  const apply = (sql: string, rule: string, pick = 0) => {
    const d = lint(sql).find(x => x.rule === rule)
    assert.ok(d?.fixes?.[pick], `sin arreglo para ${rule}: ${sql}`)
    return [...d!.fixes![pick].edits].sort((a, b) => b.s - a.s).reduce((s, e) => s.slice(0, e.s) + e.text + s.slice(e.e), sql)
  }
  assert.equal(apply('SELECT * FROM t WHERE a = NULL', 'igual-null'), 'SELECT * FROM t WHERE a IS NULL')
  assert.equal(apply('SELECT * FROM t WHERE a <> NULL AND b = 1', 'igual-null'), 'SELECT * FROM t WHERE a IS NOT NULL AND b = 1')
  assert.equal(apply('SELECT * FROM t WHERE a != NULL', 'igual-null'), 'SELECT * FROM t WHERE a IS NOT NULL')
  assert.equal(apply('SELECT 1 UNION SELECT 2', 'union-all'), 'SELECT 1 UNION ALL SELECT 2')
  assert.equal(apply('SELECT a FROM t WITH (NOLOCK) WHERE b = 1', 'nolock'), 'SELECT a FROM t WHERE b = 1')
  assert.equal(apply('SELECT a FROM t (NOLOCK)', 'nolock'), 'SELECT a FROM t')
  assert.equal(apply('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED', 'nolock'), 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
  assert.equal(apply('SELECT @@IDENTITY', 'identity'), 'SELECT SCOPE_IDENTITY()')
  assert.equal(apply('DECLARE @a VARCHAR', 'tipo-sin-longitud'), 'DECLARE @a VARCHAR(50)')
  assert.equal(apply('DECLARE @a VARCHAR', 'tipo-sin-longitud', 1), 'DECLARE @a VARCHAR(MAX)')
  assert.equal(apply('SELECT CAST(a AS CHAR) FROM t', 'tipo-sin-longitud'), 'SELECT CAST(a AS CHAR(50)) FROM t')
  assert.equal(apply('CREATE PROCEDURE dbo.p AS SELECT 1', 'set-nocount'), 'CREATE PROCEDURE dbo.p AS\n    SET NOCOUNT ON; SELECT 1')
  assert.equal(apply('CREATE PROCEDURE dbo.p @x AS INT, @y INT AS BEGIN SELECT 1 END', 'set-nocount'), 'CREATE PROCEDURE dbo.p @x AS INT, @y INT AS BEGIN\n        SET NOCOUNT ON; SELECT 1 END')
  assert.equal(apply('SELECT 1 FROM t WHERE ISNULL(a, 0) = 0', 'funcion-en-columna'), 'SELECT 1 FROM t WHERE (a = 0 OR a IS NULL)')
  assert.equal(apply('SELECT 1 FROM t WHERE ISNULL(t.a, 0) = 1 AND b = 2', 'funcion-en-columna'), 'SELECT 1 FROM t WHERE t.a = 1 AND b = 2')
  assert.equal(apply("SELECT 1 FROM t WHERE ISNULL(a, '') = ''", 'funcion-en-columna'), "SELECT 1 FROM t WHERE (a = '' OR a IS NULL)")
  assert.equal(lint('SELECT 1 FROM t WHERE YEAR(a) = 2026').find(d => d.rule === 'funcion-en-columna')?.fixes, undefined) // sin arreglo automático
}

// silenciar desde el arreglo: agrega el comentario o amplía la lista
{
  const ap = (sql: string, at: number, id: string) => { const e = nolintEdit(sql, at, id); return e ? sql.slice(0, e.s) + e.text + sql.slice(e.e) : null }
  assert.equal(ap('SELECT 1\nDELETE FROM t\nSELECT 2', 12, 'delete-sin-where'), 'SELECT 1\nDELETE FROM t -- nolint: delete-sin-where\nSELECT 2')
  assert.equal(ap('DELETE FROM t -- nolint: nolock\r\nSELECT 2', 3, 'delete-sin-where'), 'DELETE FROM t -- nolint: nolock, delete-sin-where\r\nSELECT 2')
  assert.equal(ap('DELETE FROM t -- nolint', 3, 'delete-sin-where'), null)
}
// reglas con catálogo: nivel, tooltip, arreglo, nolint y desactivar
{
  const col = (name: string, type: string) => ({ name, type, nullable: true, pk: false })
  const cat = { tables: [{ schema: 'dbo', name: 'T', kind: 'Table' as const, cols: [col('Id', 'int'), col('Nombre', 'varchar(50)')] }], routines: [], databases: [] }
  const sql = 'SELECT t.Nmbre FROM dbo.T t JOIN dbo.Fantasma f ON f.Id = t.Id'
  const ds = catalogDiags(sql, cat, 'Base')
  assert.deepEqual(ds.map(d => `${d.rule}:${d.level}`).sort(), ['columna-inexistente:error', 'tabla-inexistente:error'])
  const col1 = ds.find(d => d.rule === 'columna-inexistente')!
  assert.ok(col1.message.includes('¿Quisiste decir «Nombre»?') && col1.message.includes('-- nolint: columna-inexistente'))
  assert.deepEqual(col1.fixes?.[0].edits, [{ s: col1.s, e: col1.e, text: 'Nombre' }])
  assert.deepEqual(catalogDiags(sql, cat, 'Base', ['tabla-inexistente']).map(d => d.rule), ['columna-inexistente'])
  assert.deepEqual(catalogDiags(sql + ' -- nolint', cat, 'Base'), [])
  assert.ok(catalogDiags("SELECT 1 FROM dbo.T WHERE Nombre = 5", cat, 'Base').some(d => d.rule === 'conversion-implicita' && d.level === 'warning'))
}
// nivel propio por regla y configuración compartida
{
  const sql = 'CREATE VIEW v AS SELECT * FROM t'
  assert.equal(lint(sql).find(d => d.rule === 'select-star')!.level, 'warning')
  setLintLevels({ 'select-star': 'error', nolock: 'info' })
  assert.equal(lint(sql).find(d => d.rule === 'select-star')!.level, 'error') // sube a error
  assert.equal(lint('SELECT a FROM t WITH (NOLOCK)').find(d => d.rule === 'nolock')!.level, 'info') // baja a sugerencia
  assert.equal(levelOf('delete-sin-where'), 'error') // sin override: el de fábrica
  const cat = { tables: [{ schema: 'dbo', name: 'T', kind: 'Table' as const, cols: [{ name: 'Id', type: 'int', nullable: true, pk: false }] }], routines: [], databases: [] }
  setLintLevels({ 'columna-inexistente': 'warning' })
  assert.equal(catalogDiags('SELECT t.Nope FROM dbo.T t', cat, 'B')[0].level, 'warning') // también las reglas con catálogo
  setLintLevels({})
  assert.equal(lint(sql).find(d => d.rule === 'select-star')!.level, 'warning')

  // ida y vuelta del archivo de configuración
  const cfg = { lint: true, off: ['nolock', 'cursor'], levels: { 'select-star': 'error' as const } }
  assert.deepEqual(parseLintConfig(exportLintConfig(cfg)), { ...cfg, ignored: 0 })
  // lo desconocido o inválido se ignora y se cuenta; lo que coincide con el nivel de fábrica no se guarda
  const raw = JSON.stringify({ v: 1, lint: false, off: ['nolock', 'regla-que-no-existe', 7], levels: { 'select-star': 'bogus', 'delete-sin-where': 'error', 'union-all': 'warning', fantasma: 'error' } })
  assert.deepEqual(parseLintConfig(raw), { lint: false, off: ['nolock'], levels: { 'union-all': 'warning' }, ignored: 3 })
  assert.equal(parseLintConfig('basura'), null)
  assert.equal(parseLintConfig('{"v":2,"off":[]}'), null)
  assert.equal(parseLintConfig('{"v":1}'), null) // sin nada de configuración: no es de este tipo
  assert.deepEqual(parseLintConfig('{"v":1,"off":[]}'), { lint: true, off: [], levels: {}, ignored: 0 })
}
console.log('lint: ok')
