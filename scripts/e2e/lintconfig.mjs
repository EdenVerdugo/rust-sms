// E2E de la configuración del linter: nivel propio por regla, reglas desactivadas y «Restablecer».
// Se lanza con run.ps1 -Script lintconfig.mjs. Importar y Exportar usan el selector de archivos del sistema (no automatizable): su lógica se prueba en lint.test.ts.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const focusEditor = () => c.ev(`document.querySelector('.native-edit-context').focus()`)
const setText = async s => { await focusEditor(); await c.key('a', 'KeyA', 65, 2); await c.type(s) }
const markers = () => c.ev(`window.__sms.markers()`)
const waitMarker = async (rule, ms = 6000) => { for (let t = 0; t < ms; t += 400) { await sleep(400); const m = (await markers()).find(x => x.rule === rule); if (m) return m } return null }
const modal = '[aria-label="Revisión de código"]'
const ruleRow = id => `[...document.querySelectorAll(${JSON.stringify(modal + ' .rule')})].find(r => r.querySelector('code').textContent.trim() === ${JSON.stringify(id)})`
const SEV = { error: 8, warning: 4, info: 2 } // MarkerSeverity de Monaco (Hint = 1, Info = 2, Warning = 4, Error = 8)

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(700)

  // punto de partida: select-star avisa (nivel de fábrica: aviso)
  await setText('SELECT * FROM sys.objects')
  const base = await waitMarker('select-star')
  check('de fábrica, SELECT * es un aviso', base?.severity === SEV.warning, JSON.stringify(base))

  // Opciones → Configurar reglas: subir select-star a Error y desactivar nolock
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Opciones')).click()`)
  await c.waitFor(`document.querySelector('.dialog')`)
  await c.ev(`[...document.querySelectorAll('.dialog button')].find(b => b.textContent.includes('Configurar reglas')).click()`)
  await c.waitFor(`document.querySelector(${JSON.stringify(modal)})`)
  await c.ev(`(() => { const s = ${ruleRow('select-star')}.querySelector('select'); s.value = 'error'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await c.ev(`${ruleRow('nolock')}.querySelector('input[type=checkbox]').click()`)
  await sleep(400)
  const txt = await c.ev(`document.querySelector(${JSON.stringify(modal)}).innerText`)
  check('el modal cuenta las reglas con nivel propio y las desactivadas', /21 de 22 reglas activas · 1 con nivel propio/.test(txt), txt.match(/\d+ de \d+ reglas activas[^\n]*/)?.[0])
  await c.key('Escape', 'Escape', 27) // cierra solo el modal de reglas
  await sleep(300)
  await c.key('Escape', 'Escape', 27) // y luego Opciones
  await sleep(300)

  await focusEditor()
  await sleep(1500)
  const up = await waitMarker('select-star')
  check('con nivel propio, SELECT * pasa a error', up?.severity === SEV.error, JSON.stringify(up))

  await setText('SELECT a FROM dbo.T WITH (NOLOCK)')
  await sleep(1800)
  check('una regla desactivada ya no subraya (nolock)', !(await markers()).some(m => m.rule === 'nolock'))

  // Restablecer
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Opciones')).click()`)
  await c.waitFor(`document.querySelector('.dialog')`)
  await c.ev(`[...document.querySelectorAll('.dialog button')].find(b => b.textContent.includes('Configurar reglas')).click()`)
  await c.waitFor(`document.querySelector(${JSON.stringify(modal)})`)
  await c.ev(`[...document.querySelectorAll(${JSON.stringify(modal + ' button')})].find(b => b.textContent.trim() === 'Restablecer').click()`)
  await sleep(400)
  await c.key('Escape', 'Escape', 27)
  await sleep(300)
  await c.key('Escape', 'Escape', 27)
  await sleep(300)
  await focusEditor()
  const back = await waitMarker('nolock')
  check('Restablecer vuelve a activar las reglas (nolock subraya otra vez)', !!back)
  await setText('SELECT * FROM sys.objects')
  const reset = await waitMarker('select-star')
  check('Restablecer devuelve el nivel de fábrica (aviso)', reset?.severity === SEV.warning, JSON.stringify(reset))

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
