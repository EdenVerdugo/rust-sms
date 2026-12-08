// E2E del modo solo lectura y de la confirmación del linter en producción. Lo lanza run.ps1 -Script readonly.mjs, que marca el perfil local
// como solo lectura y producción mientras dura. Solo se envían SELECT y sentencias contra tablas que no existen: si el bloqueo fallara,
// el servidor respondería «Invalid object name» y no se tocaría ningún dato.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const focusEditor = () => c.ev(`document.querySelector('.native-edit-context').focus()`)
const setText = async s => { await focusEditor(); await c.key('a', 'KeyA', 65, 2); await c.type(s) }
const dialog = () => c.ev(`(() => { const d = document.querySelector('[role=alertdialog]'); return d ? { title: d.getAttribute('aria-label'), text: d.innerText } : null })()`)
const clickDialog = label => c.ev(`[...document.querySelectorAll('[role=alertdialog] button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`)
const grid = () => c.ev(`document.querySelector('.grid')?.innerText ?? ''`)
const run = async () => { await focusEditor(); await c.key('F5', 'F5', 116); await sleep(1200) }

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill') || document.querySelector('.err')`, 20000)
  const pill = await c.ev(`document.querySelector('.pill')?.textContent ?? ''`)
  if (!pill) { check('conectado', false, (await c.ev(`document.querySelector('.err')?.textContent`)) ?? ''); throw new Error('sin conexión') }
  check('la barra muestra PROD y SOLO LECTURA', /PROD/.test(pill) && /SOLO LECTURA/.test(pill), pill.trim())

  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)

  // lecturas: pasan (el perfil es de producción: la consulta limpia no pide confirmar)
  await setText('SELECT 1 AS uno')
  await run()
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('uno')`, 15000)
  check('un SELECT se ejecuta en solo lectura', true)

  // #temporales y variables tabla no cuentan como escritura
  await setText('SELECT 1 AS tmpcol INTO #e2e_t; SELECT * FROM #e2e_t')
  await run()
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('tmpcol')`, 15000).catch(() => {})
  check('SELECT … INTO #temporal se permite', (await grid()).includes('tmpcol') && !(await dialog()), JSON.stringify(await dialog()))

  // escrituras: el aviso sale antes de cualquier otra confirmación y no llega nada al servidor
  for (const [sql, quiere] of [
    ['DELETE FROM dbo.TablaQueNoExisteE2E WHERE 1 = 0', 'DELETE de dbo.TablaQueNoExisteE2E'],
    ['INSERT INTO dbo.TablaQueNoExisteE2E VALUES (1)', 'INSERT en dbo.TablaQueNoExisteE2E'],
    ['EXEC dbo.usp_NoExisteE2E', 'EXEC dbo.usp_NoExisteE2E'],
  ]) {
    await setText(sql)
    await run()
    const d = await dialog()
    check(`«${sql.split(' ').slice(0, 2).join(' ')}…» se rechaza con aviso de solo lectura`, !!d && d.title === 'Conexión de solo lectura' && d.text.includes(quiere), JSON.stringify(d))
    if (d) await clickDialog('Entendido')
    await sleep(400)
  }

  // producción: los errores del linter piden confirmar (= NULL es un error del linter)
  await setText('SELECT 1 AS uno WHERE 1 = NULL')
  await run()
  const g = await dialog()
  check('en producción, un error del linter pide confirmar', !!g && /PRODUCCI/.test(g.title) && /linter/i.test(g.title) && g.text.includes('NULL'), JSON.stringify(g))
  if (g) await clickDialog('Cancelar')
  await sleep(400)
  check('al cancelar no se ejecuta nada', !(await dialog()))

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
