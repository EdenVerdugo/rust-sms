// E2E del asistente (Claude Code como subproceso + herramientas MCP de la app). Hace llamadas reales a Claude con tu sesión de Claude Code
// (3 preguntas cortas). Se lanza con run.ps1 -Script assistant.mjs; solo corre contra el perfil local (política «solo estructura»).
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const NL = String.fromCharCode(10)
const panel = () => c.ev(`document.querySelector('.as')?.innerText ?? ''`)
const idle = `[...document.querySelectorAll('.as footer button')].some(b => b.textContent.trim() === 'Enviar')`
const editorText = async () => (await c.ev(`[...document.querySelectorAll('.monaco-editor .view-line')].map(l => l.textContent).join(String.fromCharCode(10))`)).replace(/ /g, ' ')

async function ask(text) {
  await c.ev(`document.querySelector('.as footer textarea').focus()`)
  await c.type(text)
  await sleep(200)
  await c.ev(`[...document.querySelectorAll('.as footer button')].find(b => b.textContent.trim() === 'Enviar').click()`)
  await sleep(1500)
  await c.waitFor(idle, 150000) // vuelve «Enviar» cuando Claude terminó
  await sleep(500)
}

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)

  // una tabla real para las preguntas
  await c.ev(`document.querySelector('.native-edit-context').focus()`)
  await c.type('SELECT TOP 1 name FROM sys.tables ORDER BY name')
  await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('name')`, 15000)
  const cells = (await c.ev(`document.querySelector('.grid').innerText`)).split(NL).map(x => x.trim()).filter(Boolean)
  const table = cells[cells.lastIndexOf('⇅') + 2]
  check('hay una tabla para probar', !!table && table !== '1', JSON.stringify(cells.slice(0, 6)))

  // abrir el panel con el botón y con el atajo
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Asistente')).click()`)
  await c.waitFor(`document.querySelector('.as')`, 5000)
  check('el botón abre el panel del asistente', true)
  let p = await panel()
  check('el aviso de datos se muestra la primera vez', p.includes('Antes de empezar') && p.includes('Solo estructura'), p.slice(0, 120))
  await c.ev(`[...document.querySelectorAll('.as button')].find(b => b.textContent.trim() === 'Entendido').click()`)
  await c.waitFor(`document.querySelector('.as .empty')`, 20000) // la comprobación del CLI terminó bien
  p = await panel()
  check('Claude Code se detecta y se ve la política de la conexión', /Claude Code \d/.test(p) && p.includes('solo estructura'), p.slice(0, 200))

  // ancho: el panel es una columna del área principal (el editor se estrecha, no queda tapado) y su borde izquierdo se arrastra
  const geo = () => c.ev(`(() => { const a = document.querySelector('.as').getBoundingClientRect(); const e = document.querySelector('.monaco-editor').getBoundingClientRect(); return { asW: Math.round(a.width), asL: Math.round(a.left), asMid: Math.round(a.top + a.height / 2), edR: Math.round(e.right), edW: Math.round(e.width) } })()`)
  const g0 = await geo()
  check('el panel ocupa su propia columna: el editor no queda debajo', g0.edR <= g0.asL + 1 && g0.asW >= 400, JSON.stringify(g0))
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: g0.asL + 2, y: g0.asMid, button: 'left', buttons: 1, clickCount: 1 })
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: g0.asL - 98, y: g0.asMid, button: 'left', buttons: 1 })
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: g0.asL - 98, y: g0.asMid, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(400)
  const g1 = await geo()
  check('arrastrar el borde izquierdo ensancha el panel y estrecha el editor', g1.asW - g0.asW >= 90 && g0.edW - g1.edW >= 90, JSON.stringify([g0, g1]))

  // 1) herramienta de estructura: listar_objetos
  await ask('Usa la herramienta listar_objetos con tipo tabla y dime cuántas tablas devuelve. Responde en una frase con el número.')
  p = await panel()
  const tools1 = await c.ev(`[...document.querySelectorAll('.as .tool')].map(t => t.innerText.trim())`)
  check('llama a listar_objetos y la herramienta termina bien', tools1.some(t => t.includes('listar_objetos') && t.startsWith('✓')), JSON.stringify(tools1))
  check('la respuesta incluye un número', /\d+/.test((await c.ev(`[...document.querySelectorAll('.as .bot')].map(b => b.innerText).join(' ')`)) ?? ''))

  // 2) SQL propuesto en un bloque: se inserta en el editor sin ejecutarse
  await c.ev(`document.querySelector('.native-edit-context').focus()`)
  await c.key('a', 'KeyA', 65, 2); await c.key('Delete', 'Delete', 46)
  await ask(`Usa describir_objeto con ${table} y escríbeme un SELECT TOP 5 de sus columnas. Devuélvelo en un solo bloque de código sql, sin más explicación.`)
  const hasInsert = await c.ev(`[...document.querySelectorAll('.as .code button')].some(b => b.textContent.includes('Insertar en el editor'))`)
  check('el SQL propuesto viene en un bloque con «Insertar en el editor»', hasInsert)
  if (hasInsert) {
    await c.ev(`[...document.querySelectorAll('.as .code button')].find(b => b.textContent.includes('Insertar en el editor')).click()`)
    await sleep(600)
    const t = await editorText()
    check('«Insertar en el editor» pone el script en el cursor', /SELECT\s+TOP\s*\(?5\)?/i.test(t), JSON.stringify(t.slice(0, 120)))
  }

  // 3) la política «solo estructura» no deja leer filas: la herramienta consultar se rechaza
  await ask('Usa la herramienta consultar para ejecutar SELECT 1 AS x y dime qué devolvió.')
  const tools3 = await c.ev(`[...document.querySelectorAll('.as .tool')].map(t => t.innerText.trim())`)
  check('consultar se rechaza por la política de la conexión', tools3.some(t => t.includes('consultar') && t.startsWith('✗')), JSON.stringify(tools3.slice(-3)))

  // Markdown: listas y tablas se dibujan como tales (no como texto plano)
  await ask('Respóndeme solo con Markdown, sin usar herramientas: una lista de 3 viñetas con los colores primarios y una tabla de 2 columnas (Color, Hex) con 2 filas.')
  const md = await c.ev(`(() => { const t = [...document.querySelectorAll('.as .bot .txt')].pop(); return t ? { li: t.querySelectorAll('li').length, rows: t.querySelectorAll('table tr').length, th: t.querySelectorAll('th').length } : null })()`)
  check('el Markdown se renderiza (lista y tabla)', !!md && md.li >= 3 && md.th >= 2 && md.rows >= 3, JSON.stringify(md))

  if (process.env.E2E_OUT) { try { await c.shot(`${process.env.E2E_OUT}/asistente-markdown.png`) } catch { /* sin captura */ } }

  // colapsar a una franja: la conversación se conserva y el editor recupera el ancho
  const before = await geo()
  await c.ev(`[...document.querySelectorAll('.as header button')].find(b => b.title.startsWith('Colapsar')).click()`)
  await sleep(500)
  const col = await geo()
  check('colapsar deja una franja y el editor se ensancha', col.asW <= 45 && col.edW - before.edW >= 300 && (await c.ev(`!!document.querySelector('.as .strip')`)), JSON.stringify([before, col]))
  await c.ev(`document.querySelector('.as .strip').click()`)
  await sleep(500)
  const back = await geo()
  check('al expandir vuelve el mismo ancho y la conversación sigue ahí', Math.abs(back.asW - before.asW) <= 2 && (await c.ev(`document.querySelectorAll('.as .user').length`)) >= 3, JSON.stringify(back))

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png'); console.log((await panel()).slice(0, 600)) } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
