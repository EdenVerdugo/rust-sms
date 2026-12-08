// E2E de los atajos de snippets. Lo lanza run.ps1 -Script snippets.mjs, que siembra snippets.json con dos snippets de prueba
// (Alt+8 inserta, Alt+9 inserta y ejecuta) y lo restaura al terminar. Solo ejecuta un SELECT de una constante.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const text = async () => (await c.ev(`[...document.querySelectorAll('.monaco-editor .view-line')].map(l => l.textContent).join(String.fromCharCode(10))`)).replace(/ /g, ' ')
const focusEditor = () => c.ev(`document.querySelector('.native-edit-context').focus()`)
const clearEditor = async () => { await focusEditor(); await c.key('a', 'KeyA', 65, 2); await c.key('Delete', 'Delete', 46) }

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(700)

  // Alt+8: solo inserta
  await clearEditor()
  await c.key('8', 'Digit8', 56, 1)
  await sleep(600)
  check('Alt+8 inserta el snippet en el cursor', (await text()).includes('SELECT 8 AS inserta_snippet'), JSON.stringify(await text()))
  check('Alt+8 no lo ejecuta', (await c.ev(`!!document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('inserta_snippet')`)) === false)

  // Alt+9: inserta, selecciona y ejecuta
  await clearEditor()
  await c.key('9', 'Digit9', 57, 1)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('respuesta_snippet')`, 15000)
  const grid = await c.ev(`document.querySelector('.grid').innerText`)
  check('Alt+9 inserta y ejecuta: la grilla muestra el resultado', grid.includes('respuesta_snippet') && grid.includes('42'), JSON.stringify(grid.slice(0, 80)))
  check('lo insertado queda en el editor', (await text()).includes('SELECT 42 AS respuesta_snippet'))

  // con texto seleccionado, el primer marcador se llena con la selección
  await clearEditor()
  await c.type('1')
  await c.key('a', 'KeyA', 65, 2)
  await c.key('7', 'Digit7', 55, 1) // Alt+7: «SELECT $1 AS desde_seleccion»
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('desde_seleccion')`, 15000)
  check('la selección llena el primer marcador del snippet que ejecuta', (await text()).includes('SELECT 1 AS desde_seleccion'), JSON.stringify(await text()))

  // el diálogo: lista con el atajo, captura de teclas y validación de repetidos
  await c.ev(`[...document.querySelectorAll('.menubar button')].find(x => x.textContent.trim() === 'Herramientas').click()`)
  await sleep(300)
  await c.ev(`[...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim().startsWith('Snippets')).click()`)
  await c.waitFor(`document.querySelector('[aria-label="Snippets"]')`, 5000)
  const list = await c.ev(`document.querySelector('[aria-label="Snippets"]').innerText`)
  check('la lista muestra los atajos (Alt+9 ▶ ejecuta)', list.includes('Alt+9 ▶') && list.includes('Alt+8') && !list.includes('Alt+8 ▶'), JSON.stringify(list.slice(0, 200)))
  await c.ev(`[...document.querySelectorAll('[aria-label="Snippets"] .row')].find(r => r.textContent.includes('E2E inserta')).click()`)
  await sleep(300)
  await c.ev(`document.querySelector('[aria-label="Snippets"] input[readonly]').focus()`)
  await c.key('9', 'Digit9', 57, 1) // Alt+9 ya lo usa «E2E ejecuta»
  await sleep(200)
  check('el campo captura la combinación pulsada', (await c.ev(`document.querySelector('[aria-label="Snippets"] input[readonly]').value`)) === 'Alt+9')
  await c.ev(`[...document.querySelectorAll('[aria-label="Snippets"] button')].find(b => b.textContent.trim() === 'Guardar').click()`)
  await sleep(300)
  const dlg = await c.ev(`document.querySelector('[aria-label="Snippets"]').innerText`)
  check('un atajo repetido se rechaza con el nombre del otro snippet', dlg.includes('ya lo usa «E2E ejecuta»'), JSON.stringify(dlg.slice(-200)))
  await c.ev(`document.querySelector('[aria-label="Snippets"] input[readonly]').focus()`)
  await c.key('k', 'KeyK', 75, 10) // Ctrl+Shift+K: reservado (borrar línea)
  await c.ev(`[...document.querySelectorAll('[aria-label="Snippets"] button')].find(b => b.textContent.trim() === 'Guardar').click()`)
  await sleep(300)
  check('un atajo reservado se rechaza', (await c.ev(`document.querySelector('[aria-label="Snippets"]').innerText`)).includes('ya lo usa la aplicación'))

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
