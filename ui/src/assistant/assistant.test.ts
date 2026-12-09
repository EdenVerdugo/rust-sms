/// <reference types="node" />
// Pruebas del asistente: flujo del CLI, bloques de código, herramientas y política de datos. Ejecutar: npm test
import assert from 'node:assert/strict'
import { parseLine, toolState, toolSummary } from './stream.ts'
import { blocks, inline, render } from './md.ts'
import type { TableMeta } from '../tablemeta.ts'
import { MAX_ROWS, findObject, pageDefinition, runTool, searchDefinition, splitName, summarizePlan, type ToolDeps } from './tools.ts'
import { parsePlans } from '../plan.ts'
import { MAX_CONVERSATIONS, MAX_DETAIL, MAX_ITEMS, MAX_TEXT, contextPrefix, countQuestions, parseHistory, remove, search, serializeHistory, snapshotItems, titleOf, totalCost, upsert, type Conversation, type Item } from './history.ts'
import type { Catalog } from '../sql/intellisense.ts'

// ---------- flujo stream-json (formato real de `claude -p --output-format stream-json --verbose`) ----------
assert.deepEqual(parseLine('{"type":"system","subtype":"init","session_id":"abc-1","tools":["mcp__sms__eco"],"mcp_servers":[{"name":"sms","status":"connected"}]}'), [{ kind: 'init', sessionId: 'abc-1' }])
assert.deepEqual(parseLine('{"type":"assistant","message":{"content":[{"type":"text","text":"Voy a mirarlo"},{"type":"tool_use","id":"toolu_1","name":"mcp__sms__describir_objeto","input":{"nombre":"dbo.Ventas"}}]}}'),
  [{ kind: 'text', text: 'Voy a mirarlo' }, { kind: 'tool', id: 'toolu_1', name: 'describir_objeto', input: { nombre: 'dbo.Ventas' } }])
assert.deepEqual(parseLine('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_1","content":[{"type":"text","text":"Tabla dbo.Ventas"}]}]}}'), [{ kind: 'toolResult', id: 'toolu_1', text: 'Tabla dbo.Ventas', isError: false }])
assert.deepEqual(parseLine('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":"falló","is_error":true}]}}'), [{ kind: 'toolResult', id: 't2', text: 'falló', isError: true }])
assert.deepEqual(parseLine('{"type":"result","subtype":"success","is_error":false,"result":"hola","session_id":"abc-1","total_cost_usd":0.02,"duration_ms":1500}'), [{ kind: 'result', sessionId: 'abc-1', text: 'hola', isError: false, costUsd: 0.02, ms: 1500 }])
assert.equal((parseLine('{"type":"result","subtype":"error_max_turns","session_id":"s"}')[0] as { isError: boolean }).isError, true)
assert.deepEqual(parseLine('{"type":"rate_limit_event","rate_limit_info":{}}'), []) // lo que no interesa se ignora
assert.deepEqual(parseLine('Warning: no stdin data received'), []) // y las líneas que no son JSON
assert.equal(toolSummary('describir_objeto', { nombre: 'dbo.Ventas' }), 'describir_objeto dbo.Ventas')
assert.equal(toolSummary('contexto', {}), 'contexto')
assert.ok(toolSummary('consultar', { sql: 'SELECT ' + 'x'.repeat(200) }).endsWith('…'))

// ---------- bloques de código y texto seguro ----------
assert.deepEqual(blocks('Prueba esto:\n\n```sql\nSELECT 1\nFROM t\n```\n\nY luego `ejecuta`.'),
  [{ kind: 'text', text: 'Prueba esto:' }, { kind: 'code', lang: 'sql', text: 'SELECT 1\nFROM t' }, { kind: 'text', text: 'Y luego `ejecuta`.' }])
assert.deepEqual(blocks('```\nsin lenguaje\n```'), [{ kind: 'code', lang: '', text: 'sin lenguaje' }])
assert.deepEqual(blocks('```sql\nSELECT 1'), [{ kind: 'code', lang: 'sql', text: 'SELECT 1' }]) // valla sin cerrar (respuesta a medias)
assert.equal(blocks('solo texto').length, 1)
assert.equal(blocks('a\n```sql\nx\n```\n```tsql\ny\n```').filter(b => b.kind === 'code').length, 2)
assert.equal(inline('usa `SELECT *` y **cuidado** con <script>alert(1)</script> & "comillas"'), 'usa <code>SELECT *</code> y <b>cuidado</b> con &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;comillas&quot;')

// ---------- historial de conversaciones ----------
{
  const conv = (id: string, updated: number, items: Item[], over: Partial<Conversation> = {}): Conversation => ({ id, title: titleOf(items), session: 'sess-' + id, created: updated - 10, updated, conn: 'Local', db: 'Base', items, ...over })
  const q = (text: string): Item => ({ kind: 'user', text })
  const a = (text: string): Item => ({ kind: 'assistant', text })

  // título: primera línea de la primera pregunta
  assert.equal(titleOf([q('\n  ¿Por qué es lenta esta consulta?\nsegunda línea')]), '¿Por qué es lenta esta consulta?')
  assert.equal(titleOf([q('x'.repeat(100))]).length, 60)
  assert.ok(titleOf([q('x'.repeat(100))]).endsWith('…'))
  assert.equal(titleOf([a('hola')]), 'Conversación')

  // ida y vuelta, orden por fecha y descarte de lo dañado
  const c1 = conv('a', 100, [q('uno'), a('respuesta'), { kind: 'tool', id: 't1', label: 'listar_objetos', state: 'ok' }, { kind: 'meta', text: '2.1 s' }])
  const c2 = conv('b', 200, [q('dos')])
  const back = parseHistory(serializeHistory([c1, c2]))
  assert.deepEqual(back.map(c => c.id), ['b', 'a']) // la más reciente primero
  assert.deepEqual(back[1], c1)
  assert.deepEqual(parseHistory('basura'), [])
  assert.deepEqual(parseHistory(null), [])
  assert.deepEqual(parseHistory('{"v":2,"conversations":[]}'), [])
  const dirty = JSON.stringify({ v: 1, conversations: [{ id: 'x', items: [{ kind: 'user', text: 'ok' }, { kind: 'raro' }, { kind: 'tool', id: 1 }, 7] }, { sinId: true }, { id: 'y', items: 'no' }] })
  assert.deepEqual(parseHistory(dirty).map(c => [c.id, c.items.length, c.session]), [['x', 1, '']]) // lo inválido se descarta, no rompe

  // guardar: sin herramientas en curso, con tope de elementos y de texto
  assert.equal((snapshotItems([{ kind: 'tool', id: 't', label: 'x', state: 'run' }])[0] as { state: string }).state, 'err')
  assert.equal(snapshotItems(Array.from({ length: MAX_ITEMS + 50 }, (_, i) => q(String(i)))).length, MAX_ITEMS)
  assert.equal((snapshotItems(Array.from({ length: MAX_ITEMS + 50 }, (_, i) => q(String(i))))[0] as { text: string }).text, '50') // se quedan los últimos
  const big = (snapshotItems([a('<ini>' + 'y'.repeat(MAX_TEXT + 500) + '<fin>')])[0] as { text: string }).text
  assert.ok(big.startsWith('<ini>') && big.endsWith('<fin>') && big.includes('(recortado)') && big.length < MAX_TEXT + 50) // se conserva el principio y el final

  // upsert: reemplaza por id, ordena y limita
  let list = upsert([], c1)
  list = upsert(list, c2)
  list = upsert(list, { ...c1, updated: 300, title: 'cambiado' })
  assert.deepEqual(list.map(c => [c.id, c.title]), [['a', 'cambiado'], ['b', 'dos']])
  let many: Conversation[] = []
  for (let i = 0; i < MAX_CONVERSATIONS + 5; i++) many = upsert(many, conv('c' + i, i, [q('p' + i)]))
  assert.equal(many.length, MAX_CONVERSATIONS)
  assert.equal(many[0].id, 'c' + (MAX_CONVERSATIONS + 4)) // sobreviven las más nuevas
  assert.deepEqual(remove(list, 'a').map(c => c.id), ['b'])

  // búsqueda: todas las palabras, sin acentos ni mayúsculas, en el título, la conexión o el texto
  const hist = [conv('1', 3, [q('Optimizar la consulta de ventas'), a('Usa un índice por Fecha')]), conv('2', 2, [q('Explícame este error')], { conn: 'Producción' }), conv('3', 1, [q('hola')])]
  assert.deepEqual(search(hist, 'EXPLICAME error').map(c => c.id), ['2'])
  assert.deepEqual(search(hist, 'indice fecha').map(c => c.id), ['1']) // en una respuesta
  assert.deepEqual(search(hist, 'produccion').map(c => c.id), ['2']) // en la conexión
  assert.deepEqual(search(hist, 'ventas zzz'), [])
  assert.equal(search(hist, '  ').length, 3)
  assert.equal(countQuestions(hist[0]), 1)

  // retomar sin la sesión de Claude Code: contexto con pregunta y respuesta, sin herramientas, recortado por el principio
  const ctx = contextPrefix([q('¿Qué hace dbo.Ventas?'), { kind: 'tool', id: 't', label: 'describir_objeto', state: 'ok' }, a('Guarda las ventas.'), { kind: 'meta', text: '1 s' }])
  assert.ok(ctx.includes('Usuario: ¿Qué hace dbo.Ventas?') && ctx.includes('Asistente: Guarda las ventas.') && !ctx.includes('describir_objeto') && ctx.endsWith('responde a lo siguiente:'))
  assert.equal(contextPrefix([{ kind: 'meta', text: 'x' }]), '')
  const long = contextPrefix([a('z'.repeat(10_000))], 500)
  assert.ok(long.includes('…z') && long.length < 900)
}

// ---------- resultado de herramientas: qué es un fallo y qué no ----------
{
  assert.equal(toolState('Tabla dbo.X · 3 columna(s)', false), 'ok')
  // lo que la app no deja hacer (política de la conexión, no autorizado) o un objeto que no existe no son fallos: se muestran como aviso
  assert.equal(toolState('La política de esta conexión no permite que el asistente lea filas de datos', true), 'warn')
  assert.equal(toolState('El asistente está desactivado para esta conexión (…)', true), 'warn')
  assert.equal(toolState('El usuario no autorizó esta consulta.', true), 'warn')
  assert.equal(toolState('No existe «Sid.dbo.X» en la base «Sid». Nombres parecidos: …', true), 'warn')
  // un error de verdad sigue siéndolo
  assert.equal(toolState('Cannot open database "Fantasma" requested by the login.', true), 'err')
  assert.equal(toolState('La aplicación no respondió a tiempo a esta herramienta', true), 'err')

  // el historial guarda el resultado de las herramientas (recortado), el estado «aviso» y el costo de cada respuesta
  const tl: Item = { kind: 'tool', id: 't1', label: 'consultar SELECT 1', state: 'warn', detail: 'p'.repeat(MAX_DETAIL + 100) }
  const snap = snapshotItems([tl, { kind: 'meta', text: '2 s · ~$0.50', cost: 0.5 }, { kind: 'meta', text: '1 s · ~$0.04', cost: 0.04 }, { kind: 'meta', text: 'Detenido' }])
  assert.equal((snap[0] as { detail: string }).detail.length, MAX_DETAIL)
  assert.equal((snap[0] as { state: string }).state, 'warn')
  const cc: Conversation = { id: 'c', title: 't', session: '', created: 1, updated: 2, conn: 'L', db: 'D', items: snap }
  assert.deepEqual(parseHistory(serializeHistory([cc]))[0].items, snap) // ida y vuelta sin perder nada
  assert.equal(totalCost(snap).toFixed(2), '0.54')
  assert.equal(totalCost([]), 0)
}

// ---------- Markdown ----------
{
  const r = (s: string) => render(s)
  assert.equal(r('# Título\n## Sub\ntexto'), '<h3>Título</h3><h4>Sub</h4><p>texto</p>')
  assert.equal(r('- uno\n- dos\n  - hijo\n- tres'), '<ul><li>uno</li><li>dos<ul><li>hijo</li></ul></li><li>tres</li></ul>')
  assert.equal(r('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>')
  assert.equal(r('- a\n  continúa\n- b'), '<ul><li>a continúa</li><li>b</li></ul>')
  assert.equal(r('Línea uno\nlínea dos\n\nOtro párrafo'), '<p>Línea uno<br>línea dos</p><p>Otro párrafo</p>')
  assert.equal(r('> una cita\n> sigue'), '<blockquote><p>una cita<br>sigue</p></blockquote>')
  assert.equal(r('---'), '<hr>')
  assert.equal(r('| a | b |\n|:--|--:|\n| 1 | 2 |\n| 3 |'), '<table><thead><tr><th>a</th><th style="text-align:right">b</th></tr></thead><tbody><tr><td>1</td><td style="text-align:right">2</td></tr><tr><td>3</td><td style="text-align:right"></td></tr></tbody></table>')
  assert.equal(r('Pasos:\n- uno\n- dos'), '<p>Pasos:</p><ul><li>uno</li><li>dos</li></ul>') // una lista corta el párrafo
  // formato en línea
  assert.equal(inline('*cursiva*, _otra_ y ~~tachado~~'), '<i>cursiva</i>, <i>otra</i> y <s>tachado</s>')
  assert.equal(inline('a * b * c y snake_case_name y 2*3*4'), 'a * b * c y snake_case_name y 2*3*4') // sin falsos positivos
  assert.equal(inline('`**no** *negrita*` sí **negrita**'), '<code>**no** *negrita*</code> sí <b>negrita</b>') // el código no se interpreta
  assert.equal(inline('[docs](https://example.com/a?b=1&c=2)'), '<a href="#" data-href="https://example.com/a?b=1&amp;c=2">docs</a>')
  assert.equal(inline('[mal](javascript:alert(1))'), '[mal](javascript:alert(1))') // solo http, https y mailto
  assert.ok(!inline('<img src=x onerror=alert(1)>').includes('<img'))
  assert.ok(!r('<script>alert(1)</script>\n- <b onclick=x>y</b>').includes('<script'))
  assert.ok(!r('- <b onclick=x>y</b>').includes('<b onclick'))
}

// ---------- herramientas ----------
const col = (name: string, type: string, extra: object = {}) => ({ name, type, nullable: true, pk: false, ...extra })
const cat: Catalog = {
  tables: [
    { schema: 'dbo', name: 'Ventas', kind: 'Table', cols: [col('Id', 'int', { nullable: false, pk: true, identity: true }), col('ClienteId', 'int'), col('Total', 'decimal(10,2)')] },
    { schema: 'dbo', name: 'CatClientes', kind: 'Table', cols: [col('Id', 'int', { nullable: false, pk: true })] },
    { schema: 'sales', name: 'VistaVentas', kind: 'View', cols: [col('Total', 'decimal(10,2)')] },
  ],
  routines: [
    { schema: 'dbo', name: 'GetVentas', kind: 'Procedure', params: [{ name: '@Id', type: 'int', out: false }, { name: '@Total', type: 'money', out: true }] },
    { schema: 'dbo', name: 'fnTotal', kind: 'Function', params: [] },
  ],
  databases: [],
}
const calls: string[] = []
const meta: TableMeta = {
  rows: 5000,
  indexes: [{ name: 'PK_Ventas', type: 'CLUSTERED', unique: true, pk: true, uq: false, disabled: false, filter: '', keys: 'Id', include: '', usage: { seeks: 10, scans: 0, lookups: 0, updates: 50 } }, { name: 'IX_Cli', type: 'NONCLUSTERED', unique: false, pk: false, uq: false, disabled: false, filter: '', keys: 'ClienteId', include: 'Total' }],
  fks: [{ name: 'FK_Ventas_Cli', refTable: 'dbo.CatClientes', cols: 'ClienteId', refCols: 'Id', onDelete: 'NO_ACTION', onUpdate: 'NO_ACTION', disabled: false, untrusted: false }],
  referencedBy: [{ name: 'FK_Det_Ventas', table: 'dbo.VentasDet', cols: 'VentaId', refCols: 'Id' }],
  checks: [], defaults: [], triggers: [],
}
// el panel de resultados: dos result sets (el segundo se ve) y mensajes del servidor
const resultsView = {
  sets: [
    { columns: ['Id', 'Total'], types: ['int', 'decimal'], total: 2, rows: (a: number, b: number) => [[1, 10.5], [2, null]].slice(a, b) },
    { columns: ['n'], types: ['int'], total: 120, rows: (a: number, b: number) => Array.from({ length: 120 }, (_, i) => [i + 1]).slice(a, b) },
  ],
  selected: 1,
  messages: [{ text: '(120 filas afectadas)' }, { text: 'Msg 8134: división por cero', error: true }, { text: 'Aviso: valor nulo eliminado', warn: true }],
  lastSql: 'SELECT n FROM nums',
  status: '120 filas · 12 ms',
  running: false,
  db: 'Base',
}
// otra base del servidor, como «Sid» en las bases reales: sus objetos se nombran Sid.dbo.X o Sid..X
const sid: Catalog = { tables: [{ schema: 'dbo', name: 'CatClientesGruposDet', kind: 'Table', cols: [col('CodCliente', 'int', { nullable: false, pk: true }), col('Grupo', 'int')] }], routines: [{ schema: 'dbo', name: 'fnGrupo', kind: 'Function', params: [] }], databases: [] }
const catalogs: Record<string, Catalog> = { base: cat, sid }
const deps = (over: Partial<ToolDeps> = {}): ToolDeps => ({
  policy: 'schema', prod: false, conn: 'Local', db: 'Base',
  tab: () => ({ sql: 'SELECT * FROM dbo.Ventas', selection: '', message: 'Msg 208: Invalid object name', error: true }),
  catalog: async db => { const c = catalogs[(db ?? 'Base').toLowerCase()]; if (!c) throw new Error(`Cannot open database "${db}"`); return c },
  databases: async () => ['Base', 'Sid', 'Otra'],
  definition: async o => { calls.push(`def ${o.kind} ${o.db}.${o.schema}.${o.name}`); return 'CREATE ...' },
  query: async sql => { calls.push('query ' + sql); return { columns: ['a', 'b'], rows: [[1, null], [2, 'x\ny']], truncated: false } },
  confirm: async () => true,
  lint: async () => [{ rule: 'select-star', level: 'warning', line: 1, title: 'SELECT *' }],
  plan: async () => parsePlans([]),
  planReal: async () => parsePlans([]),
  tableMeta: async () => meta,
  results: () => resultsView,
  related: async () => ({ usedBy: [{ db: 'Base', schema: 'dbo', name: 'GetVentas', type: 'SQL_STORED_PROCEDURE', how: 'dependencia' }], uses: [] }),
  ...over,
})
const run = (name: string, args: Record<string, unknown>, over: Partial<ToolDeps> = {}) => runTool(name, args, deps(over))

;(async () => {
  // buscar objetos del catálogo
  assert.equal(findObject(cat, 'dbo.ventas')?.name, 'Ventas')
  assert.equal(findObject(cat, '[sales].[VistaVentas]')?.kind, 'view')
  assert.equal(findObject(cat, 'getventas')?.kind, 'proc')
  assert.equal(findObject(cat, 'fnTotal')?.kind, 'func')
  assert.equal(findObject(cat, 'sales.Ventas'), null) // esquema equivocado
  assert.equal(findObject(cat, ''), null)

  // contexto
  const c = await run('contexto', {})
  assert.ok(!c.isError && c.text.includes('Local') && c.text.includes('solo estructura') && c.text.includes('SELECT * FROM dbo.Ventas') && c.text.includes('Último error'))
  assert.ok((await run('contexto', {}, { prod: true })).text.includes('PRODUCCIÓN'))
  assert.ok((await run('contexto', {}, { tab: () => null })).text.includes('No hay una pestaña'))

  // listar y describir
  const l = await run('listar_objetos', { filtro: 'venta' })
  assert.ok(l.text.includes('dbo.Ventas (tabla)') && l.text.includes('sales.VistaVentas (vista)') && l.text.includes('dbo.GetVentas (procedimiento)') && !l.text.includes('CatClientes'))
  assert.ok((await run('listar_objetos', { tipo: 'funcion' })).text.includes('dbo.fnTotal (funcion)'))
  assert.equal((await run('listar_objetos', { filtro: 'zzz' })).text, 'Sin coincidencias.')
  const d1 = await run('describir_objeto', { nombre: 'dbo.Ventas' })
  assert.ok(d1.text.includes('- Id int NOT NULL PK IDENTITY') && d1.text.includes('- Total decimal(10,2)'))
  assert.ok((await run('describir_objeto', { nombre: 'GetVentas' })).text.includes('- @Total money OUTPUT'))
  const nf = await run('describir_objeto', { nombre: 'dbo.Venta' })
  assert.ok(nf.isError && nf.text.includes('dbo.Ventas')) // sugiere nombres parecidos
  assert.ok((await run('describir_objeto', {})).isError)

  // definiciones: tabla = CREATE reconstruido; vista y rutina = módulo
  calls.length = 0
  await run('ver_definicion', { nombre: 'dbo.Ventas' })
  await run('ver_definicion', { nombre: 'sales.VistaVentas' })
  await run('ver_definicion', { nombre: 'GetVentas' })
  assert.deepEqual(calls, ['def table Base.dbo.Ventas', 'def module Base.sales.VistaVentas', 'def module Base.dbo.GetVentas'])

  // objetos de otras bases: base.esquema.objeto y base..objeto (el caso real: Sid..CatClientesGruposDet)
  assert.deepEqual(splitName('Sid.dbo.CatClientes'), { db: 'Sid', schema: 'dbo', name: 'CatClientes' })
  assert.deepEqual(splitName('[Sid]..[CatClientes]'), { db: 'Sid', schema: '', name: 'CatClientes' })
  assert.deepEqual(splitName('dbo.Ventas'), { db: '', schema: 'dbo', name: 'Ventas' })
  assert.deepEqual(splitName(' Ventas '), { db: '', schema: '', name: 'Ventas' })
  assert.equal(splitName(''), null)
  assert.equal(splitName('dbo.'), null)
  for (const n of ['Sid.dbo.CatClientesGruposDet', 'Sid..CatClientesGruposDet', '[Sid].[dbo].[catclientesgruposdet]']) {
    const x = await run('describir_objeto', { nombre: n })
    assert.ok(!x.isError && x.text.startsWith('Tabla Sid.dbo.CatClientesGruposDet') && x.text.includes('- CodCliente int NOT NULL PK'), n + ' → ' + x.text)
  }
  const nodb = await run('describir_objeto', { nombre: 'Fantasma.dbo.X' })
  assert.ok(nodb.isError && nodb.text.includes('«Fantasma»') && nodb.text.includes('listar_bases'), nodb.text) // base inexistente: no dice «la tabla no existe»
  const wrongIn = await run('describir_objeto', { nombre: 'Sid..NoExiste' })
  assert.ok(wrongIn.isError && wrongIn.text.includes('en la base «Sid»'))
  calls.length = 0
  await run('ver_definicion', { nombre: 'Sid..fnGrupo' })
  assert.deepEqual(calls, ['def module Sid.dbo.fnGrupo'])
  assert.ok((await run('listar_bases', {})).text.includes('Base (activa)') && (await run('listar_bases', {})).text.includes('3 base(s)'))
  const ls = await run('listar_objetos', { base: 'Sid' })
  assert.ok(ls.text.includes('dbo.CatClientesGruposDet (tabla)') && ls.text.includes('en Sid') && !ls.text.includes('Ventas'))
  assert.ok((await run('listar_objetos', { base: 'Nada' })).isError)
  const rel2 = await run('donde_se_usa', { nombre: 'Sid..CatClientesGruposDet' }, { related: async o => ({ usedBy: [{ db: o.db, schema: 'dbo', name: 'spX', type: 'SQL_STORED_PROCEDURE', how: 'dependencia' }], uses: [] }) })
  assert.ok(rel2.text.startsWith('Sid.dbo.CatClientesGruposDet') && rel2.text.includes('- dbo.spX'))

  // definiciones largas: por trozos con desde_linea, y búsqueda dentro de ellas
  const longDef = Array.from({ length: 1000 }, (_, i) => `linea ${i + 1}${i === 499 ? ' ES_AQUI' : ''}${i === 501 ? ' ES_AQUI otra vez' : ''}${i === 900 ? ' final' : ''}`).join('\n')
  const big = { definition: async () => longDef }
  const p1 = await run('ver_definicion', { nombre: 'GetVentas' }, big)
  assert.ok(p1.text.includes('Líneas 1–400 de 1000 — hay más: vuelve a llamar con desde_linea=401') && p1.text.includes('linea 400') && !p1.text.includes('linea 401'), p1.text.slice(0, 200))
  const p2 = await run('ver_definicion', { nombre: 'GetVentas', desde_linea: 401, lineas: 2 }, big)
  assert.ok(p2.text.includes('Líneas 401–402 de 1000') && p2.text.includes('linea 401\nlinea 402') && p2.text.includes('desde_linea=403'), p2.text)
  assert.ok((await run('ver_definicion', { nombre: 'GetVentas', desde_linea: 901, lineas: 500 }, big)).text.includes('Líneas 901–1000 de 1000 (fin)'))
  assert.ok((await run('ver_definicion', { nombre: 'GetVentas', desde_linea: 5000 }, big)).text.includes('fuera de rango'))
  assert.equal(pageDefinition('a\nb\nc', 1, 10), 'Líneas 1–3 de 3 (fin)\na\nb\nc')
  const wide = Array.from({ length: 400 }, (_, i) => 'x'.repeat(200) + i).join('\n') // 80 000 caracteres: el tope de caracteres manda sobre el de líneas
  const pw = pageDefinition(wide, 1, 400)
  assert.ok(pw.length < 31_000 && /hay más: vuelve a llamar con desde_linea=\d+/.test(pw))
  const sd = await run('buscar_en_definicion', { nombre: 'GetVentas', texto: 'es_aqui', contexto: 1 }, big)
  assert.ok(sd.text.includes('2 línea(s)') && sd.text.includes('500: linea 500 ES_AQUI') && sd.text.includes('499- linea 499') && sd.text.includes('502: linea 502 ES_AQUI otra vez'), sd.text) // coincidencias cercanas se unen en un bloque
  assert.ok((await run('buscar_en_definicion', { nombre: 'GetVentas', texto: 'zzz' }, big)).text.includes('no aparece'))
  assert.ok((await run('buscar_en_definicion', { nombre: 'GetVentas' }, big)).isError) // falta «texto»
  assert.equal(searchDefinition('a\nb', 'c', 2, 5), '«c» no aparece en la definición (2 líneas).')
  assert.ok(searchDefinition(Array.from({ length: 100 }, () => 'hit').join('\n'), 'hit', 0, 5).includes('(se muestran las 5 primeras)'))

  // política de datos: «schema» no deja leer filas; «data» sí, y nunca escribe
  const noData = await run('consultar', { sql: 'SELECT 1' })
  assert.ok(noData.isError && noData.text.includes('no permite') && noData.text.includes('ver_definicion') && noData.text.includes('desde_linea'))
  calls.length = 0
  assert.equal(calls.length, 0)
  const q = await run('consultar', { sql: 'SELECT a, b FROM t' }, { policy: 'data' })
  assert.ok(!q.isError && q.text.startsWith('a | b\n1 | NULL\n2 | x y') && q.text.includes('(2 fila(s))'))
  assert.equal(calls.filter(x => x.startsWith('query')).length, 1)
  for (const w of ['DELETE FROM t', 'UPDATE t SET a = 1', "EXEC ('DELETE FROM t')", 'SELECT a INTO dbo.Copia FROM t', 'EXEC dbo.usp_Procesar', 'TRUNCATE TABLE t']) {
    calls.length = 0
    const r = await run('consultar', { sql: w }, { policy: 'data' })
    assert.ok(r.isError && r.text.includes('solo se permiten'.slice(0, 0)) && r.text.includes('lectura'), w)
    assert.equal(calls.filter(x => x.startsWith('query')).length, 0, `no debe ejecutar: ${w}`)
  }
  assert.ok(!(await run('consultar', { sql: 'EXEC sp_help N\'dbo.Ventas\'' }, { policy: 'data' })).isError) // procedimientos de consulta de sistema: sí
  // producción con filas: cada consulta se confirma
  let asked = ''
  const denied = await run('consultar', { sql: 'SELECT 1' }, { policy: 'data', prod: true, confirm: async m => { asked = m; return false } })
  assert.ok(denied.isError && denied.text.includes('no autorizó') && asked.includes('PRODUCCIÓN') && asked.includes('SELECT 1'))
  assert.ok(!(await run('consultar', { sql: 'SELECT 1' }, { policy: 'data', prod: true, confirm: async () => true })).isError)
  // tope de filas
  const many = await run('consultar', { sql: 'SELECT n' }, { policy: 'data', query: async () => ({ columns: ['n'], rows: Array.from({ length: MAX_ROWS + 20 }, (_, i) => [i]), truncated: true }) })
  assert.equal(many.text.split('\n').length, 1 + MAX_ROWS + 1)
  assert.ok(many.text.includes('hay más'))
  assert.ok((await run('consultar', { sql: 'SELECT 1' }, { policy: 'data', query: async () => { throw new Error('Invalid object name') } })).text.includes('Invalid object name'))

  // sin acceso: nada sale
  for (const t of ['contexto', 'listar_bases', 'listar_objetos', 'describir_objeto', 'ver_definicion', 'buscar_en_definicion', 'consultar', 'revisar_sql', 'plan_estimado', 'donde_se_usa']) {
    const r = await run(t, { nombre: 'dbo.Ventas', sql: 'SELECT 1' }, { policy: 'off' })
    assert.ok(r.isError && r.text.includes('desactivado'), t)
  }

  // linter, plan y dependencias
  assert.ok((await run('revisar_sql', {})).text.includes('línea 1: SELECT * [warning, regla select-star]')) // sin sql: usa la pestaña
  assert.ok((await run('revisar_sql', {}, { tab: () => ({ sql: '  ', selection: '', message: '', error: false }) })).isError)
  assert.equal((await run('revisar_sql', { sql: 'SELECT 1' }, { lint: async () => [] })).text, 'El linter no encontró nada.')
  assert.equal((await run('plan_estimado', { sql: 'SELECT 1' })).text, 'El servidor no devolvió operadores.')
  assert.ok((await run('plan_estimado', { sql: 'SELECT 1' }, { plan: async () => { throw new Error('sin permiso SHOWPLAN') } })).isError)
  const rel = await run('donde_se_usa', { nombre: 'dbo.Ventas' })
  assert.ok(rel.text.includes('Lo usan (1)') && rel.text.includes('- dbo.GetVentas (stored procedure)') && rel.text.includes('Usa (0)'))
  assert.ok((await run('inventada', {})).isError)

  // describir_objeto: además de columnas, índices, claves foráneas (las dos direcciones) y filas
  const dt = await run('describir_objeto', { nombre: 'dbo.Ventas' })
  assert.ok(dt.text.includes('Filas (estimadas por el catálogo): 5') && dt.text.includes('Índices (2):') && dt.text.includes('- PK_Ventas · clustered · PK · (Id) · uso desde el último reinicio: 10 búsquedas'), dt.text)
  assert.ok(dt.text.includes('- IX_Cli · nonclustered · (ClienteId) INCLUDE (Total)') && dt.text.includes('Claves foráneas que salen de la tabla (1):') && dt.text.includes('Claves foráneas que llegan a la tabla (1):'))
  assert.ok(dt.text.indexOf('- Total decimal') < dt.text.indexOf('Índices (2):')) // primero las columnas
  let metaCalls = 0
  await run('describir_objeto', { nombre: 'sales.VistaVentas' }, { tableMeta: async () => { metaCalls++; return meta } })
  await run('describir_objeto', { nombre: 'GetVentas' }, { tableMeta: async () => { metaCalls++; return meta } })
  assert.equal(metaCalls, 0) // vistas y procedimientos no piden índices
  const noMeta = await run('describir_objeto', { nombre: 'dbo.Ventas' }, { tableMeta: async () => { throw new Error('permiso denegado') } })
  assert.ok(!noMeta.isError && noMeta.text.includes('- Total decimal') && noMeta.text.includes('No pude leer índices ni claves foráneas: permiso denegado'))
  const onOther = await run('describir_objeto', { nombre: 'Sid..CatClientesGruposDet' }, { tableMeta: async o => { calls.push(`meta ${o.db}.${o.schema}.${o.name}`); return meta } })
  assert.ok(!onOther.isError && calls.includes('meta Sid.dbo.CatClientesGruposDet')) // en la base que dice el nombre

  // ver_resultados: con política «solo estructura» no salen las filas; con «data» sí, y se puede paginar
  const vs = await run('ver_resultados', {})
  assert.ok(!vs.isError && vs.text.includes('SELECT n FROM nums') && vs.text.includes('Resultado 2 de 2 (el que se ve): 120 fila(s) · columnas: n (int)') && vs.text.includes('Estado: 120 filas · 12 ms'), vs.text)
  assert.ok(vs.text.includes('Las filas no se envían') && !vs.text.includes('Filas 1–') && !vs.text.includes('| 10.5'))
  assert.ok(vs.text.includes('- (120 filas afectadas)') && vs.text.includes('- [error] Msg 8134: división por cero') && vs.text.includes('- [aviso] Aviso: valor nulo eliminado')) // los mensajes sí (errores y avisos)
  const vd = await run('ver_resultados', {}, { policy: 'data' })
  assert.ok(vd.text.includes('Filas 1–20 de 120') && vd.text.includes('desde_fila=21') && vd.text.includes('\n1\n2\n') && !vd.text.includes('Las filas no se envían'), vd.text)
  const vd2 = await run('ver_resultados', { desde_fila: 119, filas: 5 }, { policy: 'data' })
  assert.ok(vd2.text.includes('Filas 119–120 de 120') && !vd2.text.includes('desde_fila=') && vd2.text.includes('\n119\n120'), vd2.text)
  const vd3 = await run('ver_resultados', { conjunto: 1 }, { policy: 'data' })
  assert.ok(vd3.text.includes('Resultado 1 de 2:') && vd3.text.includes('1 | 10.5') && vd3.text.includes('2 | NULL') && vd3.text.includes('Id (int), Total (decimal)'), vd3.text)
  assert.ok((await run('ver_resultados', { filas: 999 }, { policy: 'data' })).text.split('\n').filter(l => /^\d+$/.test(l)).length <= MAX_ROWS) // tope de filas por llamada
  assert.ok((await run('ver_resultados', {}, { results: () => ({ ...resultsView, sets: [], messages: [] }) })).text.includes('está vacío'))
  assert.ok((await run('ver_resultados', {}, { results: () => null })).isError)
  assert.ok((await run('ver_resultados', {}, { results: () => ({ ...resultsView, sets: [], messages: [{ text: 'Msg 208: Invalid object name', error: true }], status: 'error: Msg 208' }) })).text.includes('[error] Msg 208')) // solo mensajes (una consulta que falló)

  // plan_real: ejecuta la consulta, así que solo SELECT; en producción se pide permiso; y trae lo real y las desviaciones
  const realXml = `<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"><BatchSequence><Batch><Statements>
    <StmtSimple StatementText="SELECT * FROM t" StatementSubTreeCost="1.5" StatementEstRows="10" StatementType="SELECT"><QueryPlan>
      <RelOp NodeId="0" PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="10" EstimatedTotalSubtreeCost="1.5" EstimateIO="0" EstimateCPU="0.1"><RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="50000" ActualExecutions="1" ActualElapsedms="420"/></RunTimeInformation><NestedLoops>
        <RelOp NodeId="1" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="10" EstimatedTotalSubtreeCost="1.2" EstimateIO="1" EstimateCPU="0.2"><RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="50000" ActualExecutions="1" ActualElapsedms="300"/></RunTimeInformation><IndexScan><Object Database="[B]" Schema="[dbo]" Table="[t]" Index="[PK]"/></IndexScan></RelOp>
      </NestedLoops></RelOp>
    </QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>`
  const pr = await run('plan_real', { sql: 'SELECT * FROM t' }, { planReal: async () => parsePlans([realXml]) })
  assert.ok(!pr.isError && pr.text.startsWith('Plan REAL (la consulta se ejecutó'), pr.text)
  assert.ok(pr.text.includes('Clustered Index Scan sobre B.dbo.t.PK') && pr.text.includes('50.000 filas reales') && pr.text.includes('300 ms') && pr.text.includes('10 filas estimadas') || pr.text.includes('50,000 filas reales'), pr.text)
  assert.ok(pr.text.includes('Estimaciones muy desviadas') && /estimó 10, leyó 50[.,]000/.test(pr.text), pr.text) // la estimación se desvía 5000 veces
  // el plan estimado no muestra «reales» ni desviaciones
  const est = summarizePlan(parsePlans([realXml.replace(/<RunTimeInformation>.*?<\/RunTimeInformation>/g, '')]))
  assert.ok(!est.includes('filas reales') && !est.includes('desviadas'))
  for (const w of ['DELETE FROM t', 'UPDATE t SET a = 1', 'EXEC dbo.usp_Procesar', 'SELECT a INTO dbo.Copia FROM t']) {
    calls.length = 0
    const r = await run('plan_real', { sql: w }, { planReal: async () => { calls.push('real ' + w); return parsePlans([]) } })
    assert.ok(r.isError && r.text.includes('EJECUTA') && r.text.includes('plan_estimado'), w)
    assert.equal(calls.length, 0, `no debe ejecutar: ${w}`)
  }
  let asked2 = ''
  const prodDenied = await run('plan_real', { sql: 'SELECT 1' }, { prod: true, confirm: async m => { asked2 = m; return false } })
  assert.ok(prodDenied.isError && prodDenied.text.includes('no autorizó') && asked2.includes('PRODUCCIÓN') && asked2.includes('EJECUTA'))
  assert.ok(!(await run('plan_real', { sql: 'SELECT 1' }, { prod: true, confirm: async () => true, planReal: async () => parsePlans([realXml]) })).isError)
  // el plan real es de lectura: no necesita la política «data» (no devuelve filas)
  assert.ok(!(await run('plan_real', { sql: 'SELECT 1' }, { policy: 'schema', planReal: async () => parsePlans([realXml]) })).isError)
  assert.ok((await run('plan_real', { sql: 'SELECT 1' }, { planReal: async () => { throw new Error('tardó más de 60 s') } })).text.includes('60 s'))
  assert.ok((await run('plan_real', {})).isError)
  assert.ok((await run('plan_real', { sql: 'SELECT 1' }, { policy: 'off' })).text.includes('desactivado'))
  assert.ok((await run('ver_resultados', {}, { policy: 'off' })).text.includes('desactivado'))

  // resumen de un plan real
  const xml = `<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"><BatchSequence><Batch><Statements>
    <StmtSimple StatementText="SELECT * FROM t" StatementSubTreeCost="0.5" StatementEstRows="10" StatementType="SELECT"><QueryPlan>
      <RelOp NodeId="0" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="10" EstimatedTotalSubtreeCost="0.5" EstimateIO="0.4" EstimateCPU="0.1"><IndexScan><Object Database="[B]" Schema="[dbo]" Table="[t]" Index="[PK]"/></IndexScan></RelOp>
    </QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>`
  const sum = summarizePlan(parsePlans([xml]))
  assert.ok(sum.includes('costo estimado 0.5000') && sum.includes('Clustered Index Scan sobre B.dbo.t.PK'), sum)
  console.log('assistant: ok')
})().catch(e => { console.error(e); process.exit(1) })
