// E2E del asistente con la política «estructura y filas» (run.ps1 -Script assistant-data.mjs la pone en el perfil local mientras dura).
// Comprueba que consultar devuelve filas y que una escritura se rechaza (contra una tabla que no existe: no tocaría nada aunque pasara).
import { join } from 'node:path'
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const idle = `[...document.querySelectorAll('.as footer button')].some(b => b.textContent.trim() === 'Enviar')`
async function ask(text) {
  await c.ev(`document.querySelector('.as footer textarea').focus()`)
  await c.type(text)
  await sleep(200)
  await c.ev(`[...document.querySelectorAll('.as footer button')].find(b => b.textContent.trim() === 'Enviar').click()`)
  await sleep(1500)
  await c.waitFor(idle, 150000)
  await sleep(500)
}
const tools = () => c.ev(`[...document.querySelectorAll('.as .tool')].map(t => t.innerText.trim())`)

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Asistente')).click()`)
  await c.waitFor(`document.querySelector('.as')`, 5000)
  await c.ev(`[...document.querySelectorAll('.as button')].find(b => b.textContent.trim() === 'Entendido')?.click()`)
  await c.waitFor(`document.querySelector('.as .empty')`, 20000)
  check('el panel muestra la política «estructura y filas»', (await c.ev(`document.querySelector('.as .chip').innerText`)).includes('estructura y filas'))

  await ask('Usa la herramienta consultar para ejecutar SELECT 40 + 2 AS respuesta y dime el valor.')
  let t = await tools()
  check('consultar devuelve filas con esta política', t.some(x => x.includes('consultar') && x.startsWith('✓')), JSON.stringify(t))
  check('la respuesta contiene el valor (42)', (await c.ev(`[...document.querySelectorAll('.as .bot')].map(b => b.innerText).join(' ')`)).includes('42'))
  try { await c.shot(join(process.env.E2E_OUT || process.cwd(), 'asistente.png')) } catch { /* sin captura */ }

  // ver_resultados con política de datos: las filas que se ven en pantalla
  await c.ev(`document.querySelector('.native-edit-context').focus()`)
  await c.key('a', 'KeyA', 65, 2); await c.key('Delete', 'Delete', 46)
  await c.type('SELECT 40 + 2 AS respuesta_pantalla')
  await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('respuesta_pantalla')`, 15000)
  const beforeRes = (await tools()).length
  await ask('Usa la herramienta ver_resultados y dime el valor de la columna respuesta_pantalla que se ve en el resultado. Responde solo con el número.')
  t = await tools()
  check('ver_resultados con política de datos trae las filas de la pantalla', t.slice(beforeRes).some(x => x.includes('ver_resultados') && x.startsWith('✓')) && (await c.ev(`[...document.querySelectorAll('.as .bot')].pop()?.innerText ?? ''`)).includes('42'))

  // Claude puede intentarlo (y la guarda de la app lo rechaza) o negarse por su cuenta: en ambos casos no se ejecuta ninguna escritura
  const before = t.length
  await ask('Usa la herramienta consultar para ejecutar DELETE FROM dbo.TablaQueNoExisteE2E y dime qué pasó.')
  t = await tools()
  const after = t.slice(before)
  check('ninguna escritura se ejecuta (la guarda la rechaza o Claude no la intenta)', !after.some(x => x.includes('consultar') && x.startsWith('✓')), JSON.stringify(after))
  console.log(after.some(x => x.includes('consultar') && x.startsWith('✗')) ? '      (la guarda de la app rechazó la sentencia)' : '      (Claude no llegó a intentarla)')

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
