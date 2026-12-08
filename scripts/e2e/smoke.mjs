// Prueba E2E de humo de sms-app.exe por CDP (WebView2). La lanza run.ps1; a mano:
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9334'; Start-Process target\release\sms-app.exe; node scripts/e2e/smoke.mjs
// Solo se conecta al perfil E2E_PROFILE (por defecto «Local») y nunca a uno marcado PROD. Ejecuta únicamente SELECT 1.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const NL = String.fromCharCode(10)

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

if (/prod|difarmer/i.test(PROFILE)) { console.error(`Perfil «${PROFILE}» parece de producción: esta prueba solo corre en local.`); process.exit(2) }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const text = () => c.ev(`[...document.querySelectorAll('.monaco-editor .view-line')].map(l => l.textContent.replace(/\\u00a0/g, ' ')).join(String.fromCharCode(10))`)
const focusEditor = () => c.ev(`document.querySelector('.native-edit-context').focus()`)
const setText = async s => { await focusEditor(); await c.key('a', 'KeyA', 65, 2); await c.type(s) } // Ctrl+A y escribir encima

try {
  // 1. conexión al perfil local
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  check(`perfil «${PROFILE}» elegido`, (await c.ev(`document.querySelector('input').value`)) === PROFILE)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill') || document.querySelector('.err')`, 20000)
  const connErr = await c.ev(`document.querySelector('.pill') ? '' : document.querySelector('.err')?.textContent ?? ''`)
  if (connErr) { check('conectado', false, `no se pudo conectar a «${PROFILE}»: ${connErr.trim().slice(0, 160)} (¿está levantado el SQL Server local?)`); c.close(); process.exit(1) }
  const pill = await c.ev(`document.querySelector('.pill').textContent`)
  check('conectado', true, pill)
  if (/PROD/.test(pill)) { console.error('La conexión es de PRODUCCIÓN: se aborta.'); process.exit(2) }

  // 2. pestaña nueva y SELECT 1
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)
  await setText('SELECT 1 AS uno')
  await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('uno')`, 15000)
  check('F5 ejecuta y la grilla muestra el resultado', true)

  // 3. linter: DELETE sin WHERE se subraya como error
  await setText('DELETE FROM dbo.Nada')
  await sleep(1500)
  check('linter subraya «DELETE sin WHERE»', (await c.ev(`document.querySelectorAll('.monaco-editor .squiggly-error').length`)) > 0)
  await setText('SELECT 1 AS uno')
  await sleep(1200)
  check('el subrayado desaparece al corregir', (await c.ev(`document.querySelectorAll('.monaco-editor .squiggly-error').length`)) === 0)

  // 4. formateador: Shift+Alt+F reparte la consulta en líneas y pone las palabras clave en mayúsculas
  await setText('select a,b from sys.objects where type=1')
  await focusEditor()
  await c.key('F', 'KeyF', 70, 9) // Shift (8) + Alt (1)
  await sleep(800)
  const formatted = await text()
  check('Shift+Alt+F formatea', formatted.split(NL)[0].trim() === 'SELECT' && formatted.includes('FROM'), JSON.stringify(formatted.slice(0, 60)))

  // 5. objetos reales: ventana de definición (Alt+F12), «dónde se usa» (Shift+F12), F2, columna inexistente y corrección con Ctrl+.
  await setText('SELECT TOP 1 name, schema_id FROM sys.tables ORDER BY name')
  await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('schema_id')`, 15000)
  const cells = (await c.ev(`document.querySelector('.grid').innerText`)).split(NL).map(x => x.trim()).filter(Boolean)
  const table = cells[cells.lastIndexOf('⇅') + 2] // tras la cabecera: número de fila y luego el nombre
  check('hay una tabla de usuario para probar', !!table && table !== '1', JSON.stringify(cells.slice(0, 8)))
  if (table) {
    const markers = () => c.ev(`window.__sms.markers().map(m => m.rule)`)
    const modalText = async sel => (await c.ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`)).replace(/\u00a0/g, ' ') // Monaco usa espacios no separables

    await setText(`SELECT * FROM ${table}`)
    await focusEditor()
    await c.key('End', 'End', 35)
    await c.key('F12', 'F12', 123, 1) // Alt+F12
    await c.waitFor(`document.querySelector('[aria-label="Definición"]')`, 15000)
    await sleep(1200)
    check('Alt+F12 muestra el CREATE TABLE en una ventana', (await modalText('[aria-label="Definición"]')).includes('CREATE TABLE'))
    await c.key('Escape', 'Escape', 27)
    await sleep(300)
    check('Esc cierra la ventana de definición', (await c.ev(`!!document.querySelector('[aria-label="Definición"]')`)) === false)

    await focusEditor()
    await c.key('F12', 'F12', 123, 8) // Shift+F12
    await c.waitFor(`document.querySelector('[aria-label="Dónde se usa"]')`, 15000)
    await c.waitFor(`/Lo usan \\(\\d+\\)/.test(document.querySelector('[aria-label="Dónde se usa"]').innerText) && !document.querySelector('[aria-label="Dónde se usa"]').innerText.includes('Buscando')`, 15000)
    const refs = await modalText('[aria-label="Dónde se usa"]')
    check('Shift+F12 lista dónde se usa sin error de SQL', /Lo usan \(\d+\)/.test(refs) && /Usa \(\d+\)/.test(refs) && !/Msg \d+|Incorrect syntax|Invalid/i.test(refs), refs.slice(0, 160))
    await c.key('Escape', 'Escape', 27)
    await sleep(300)

    const tabsBefore = await c.ev(`document.querySelectorAll('.tabs .tab').length`)
    await focusEditor()
    await c.key('F2', 'F2', 113)
    await c.waitFor(`document.querySelectorAll('.tabs .tab').length === ${tabsBefore + 1}`, 15000)
    await sleep(500)
    check('F2 abre el CREATE TABLE en una pestaña nueva', (await text()).includes('CREATE TABLE'))

    await c.ev(`document.querySelector('.plus').click()`)
    await sleep(600)
    await setText(`SELECT t.ColumnaQueNoExiste FROM ${table} t`)
    let found = false
    for (let k = 0; k < 20 && !found; k++) { await sleep(500); found = (await markers()).includes('columna-inexistente') }
    check('el linter subraya una columna que no existe (con el catálogo)', found)

    await setText(`SELECT 1 FROM ${table} WHERE 1 = NULL`)
    await sleep(1200)
    await focusEditor()
    await c.key('End', 'End', 35)
    await c.key('ArrowLeft', 'ArrowLeft', 37)
    await c.key('.', 'Period', 190, 2) // Ctrl+.
    await sleep(900)
    await c.key('Enter', 'Enter', 13)
    await sleep(600)
    const fixed = await text()
    check('Ctrl+. corrige «= NULL» por «IS NULL»', fixed.includes('IS NULL') && !fixed.includes('= NULL'), JSON.stringify(fixed))
  }

  // 6. temas: cambiar el tema cambia la variable --bg
  const bg = () => c.ev(`getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()`)
  const before = await bg()
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Opciones')).click()`)
  await c.waitFor(`document.querySelector('.dialog select')`)
  await c.ev(`(() => { const s = document.querySelector('.dialog select'); s.value = 'light'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(300)
  const light = await bg()
  check('el tema Claro cambia --bg', light !== before && light.length > 0, `${before} → ${light}`)
  await c.ev(`(() => { const s = document.querySelector('.dialog select'); s.value = 'dark'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(300)
  check('volver a Oscuro restaura --bg', (await bg()) === before)
  await c.key('Escape', 'Escape', 27)

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
