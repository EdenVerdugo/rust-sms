// Recorre las pantallas principales con un tema (E2E_THEME, por defecto «light») y guarda una captura de cada una en E2E_OUT.
// Para revisar a ojo cómo queda un tema: powershell -File scripts\e2e\run.ps1 -Script themes.mjs  (variables de entorno: E2E_THEME, E2E_OUT).
// Solo ejecuta SELECT y una consulta que falla a propósito (tabla inexistente); no escribe nada.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const THEME = process.env.E2E_THEME || 'light'
const OUT = process.env.E2E_OUT || join(process.cwd(), 'capturas-tema')
mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const focusEditor = () => c.ev(`document.querySelector('.native-edit-context').focus()`)
const setText = async s => { await focusEditor(); await c.key('a', 'KeyA', 65, 2); await c.type(s) }
const shot = async name => { await sleep(500); await c.shot(join(OUT, `${THEME}-${name}.png`)); console.log('captura', name) }
const clickText = (sel, label) => c.ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!e) return false; e.click(); return true })()`)
const menu = async (top, item) => {
  await clickText('.menubar button', top)
  await sleep(300)
  const ok = await c.ev(`(() => { const e = [...document.querySelectorAll('.menu .mi')].find(x => x.textContent.trim().startsWith(${JSON.stringify(item)})); if (!e) return false; e.click(); return true })()`)
  if (!ok) console.log('  (no se encontró el menú', top, '→', item, ')')
  await sleep(700)
}
const esc = async () => { await c.key('Escape', 'Escape', 27); await sleep(300) }

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await shot('00-conexiones')
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)

  // tema a probar: Opciones → Apariencia
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Opciones')).click()`)
  await c.waitFor(`document.querySelector('.dialog select')`)
  await c.ev(`(() => { const s = document.querySelector('.dialog select'); s.value = ${JSON.stringify(THEME)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await sleep(400)
  await shot('01-opciones')
  await clickText('.dialog button', 'Configurar reglas')
  await sleep(500)
  await shot('02-reglas-linter')
  await esc(); await esc()

  // editor con resultados, subrayados y errores
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(500)
  await setText('SELECT name, type_desc, create_date FROM sys.objects WHERE type = 1 = 1')
  await sleep(1500)
  await setText('SELECT TOP 20 name, type_desc, create_date, object_id FROM sys.objects ORDER BY name')
  await focusEditor(); await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('type_desc')`, 15000)
  await shot('03-editor-y-grilla')

  await setText('DELETE FROM dbo.Nada\nSELECT * FROM sys.objects WHERE name = NULL\nSELECT 1 UNION SELECT 2')
  await sleep(1800)
  await shot('04-subrayados-linter')
  // hover sobre el primer subrayado para ver el tooltip
  const pos = await c.ev(`(() => { const e = document.querySelector('.monaco-editor .squiggly-error'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + 5, y: r.y + 2 } })()`)
  if (pos) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y }); await sleep(1200); await shot('05-tooltip-linter') }

  // error del servidor y mensajes (tabla inexistente a propósito)
  await setText('SELECT * FROM dbo.TablaQueNoExisteTema')
  await focusEditor(); await c.key('F5', 'F5', 116)
  await sleep(2000)
  await shot('06-error-servidor')

  // plan estimado (Ctrl+L)
  await setText('SELECT o.name, c.name FROM sys.objects o JOIN sys.columns c ON c.object_id = o.object_id WHERE o.type = 1')
  await focusEditor(); await c.key('l', 'KeyL', 76, 2)
  await sleep(4000)
  await shot('07-plan-estimado')

  // definición (Alt+F12) y dónde se usa (Shift+F12) sobre una tabla real
  await setText('SELECT * FROM sys.objects')
  await setText('SELECT TOP 1 name FROM sys.tables ORDER BY name')
  await focusEditor(); await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('name')`, 15000)
  const cells = (await c.ev(`document.querySelector('.grid').innerText`)).split(String.fromCharCode(10)).map(x => x.trim()).filter(Boolean)
  const table = cells[cells.lastIndexOf('⇅') + 2]
  if (table) {
    await setText(`SELECT * FROM ${table}`)
    await focusEditor(); await c.key('End', 'End', 35)
    await c.key('F12', 'F12', 123, 1)
    await sleep(2500)
    await shot('08-definicion')
    await esc()
    await focusEditor(); await c.key('F12', 'F12', 123, 8)
    await sleep(2500)
    await shot('09-donde-se-usa')
    await esc()
  }

  // otros diálogos desde el menú
  await menu('Herramientas', 'Snippets'); await shot('10-snippets')
  await clickText('.dlg button', 'Nuevo') ; await sleep(300); await shot('11-snippets-nuevo'); await esc()
  await menu('Herramientas', 'Monitor de actividad'); await sleep(2500); await shot('12-monitor'); await esc()
  await menu('Herramientas', 'Comparar datos de tablas'); await sleep(1500); await shot('13-comparar-datos'); await esc()
  await menu('Herramientas', 'Comparar esquemas'); await sleep(1500); await shot('14-comparar-esquemas')
  // comparación real entre dos bases del servidor local (solo lectura: no se pulsa «Aplicar»)
  const pick = (idx, label) => c.ev(`(() => { const s = document.querySelectorAll('.sc select')[${idx}]; const o = s && [...s.options].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  if (await pick(2, PROFILE)) { await sleep(1500); if (await pick(3, 'PVGI')) { await clickText('.sc button', 'Comparar'); await sleep(9000); await shot('14b-esquemas-diferencias') } }
  await esc()
  await menu('Consulta', 'Historial'); await sleep(800); await shot('15-historial'); await esc()
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Cambiar conexión'))?.click()`)
  await sleep(1500)
  await shot('16-cambiar-conexion')
} catch (e) {
  console.error('Falló:', String(e).slice(0, 300))
  try { await c.shot(join(OUT, `${THEME}-fallo.png`)) } catch { /* sin captura */ }
  process.exitCode = 1
}
c.close()
console.log('capturas en', OUT)
