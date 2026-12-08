// Captura el editor (sintaxis, subrayados del linter, grilla) y el diálogo de Opciones con varios temas en la misma sesión, para compararlos a ojo.
// Variables: E2E_THEMES (lista separada por comas; por defecto los temas de vista cansada y los de moda), E2E_OUT (carpeta de salida).
// Solo ejecuta un SELECT de catálogo; no escribe nada. Se lanza con run.ps1 -Script themes-compare.mjs
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const THEMES = (process.env.E2E_THEMES || 'rest,paper,nord,soldark,sollight').split(',')
const OUT = process.env.E2E_OUT || join(process.cwd(), 'capturas-tema')
mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const focusEditor = () => c.ev(`document.querySelector('.native-edit-context').focus()`)
const setText = async s => { await focusEditor(); await c.key('a', 'KeyA', 65, 2); await c.type(s) }
const NL = String.fromCharCode(10)

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)

  // resultado en la grilla (se queda mientras se cambia de tema)
  await setText('SELECT TOP 20 name, type_desc, create_date, object_id FROM sys.objects ORDER BY name')
  await focusEditor(); await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('type_desc')`, 15000)
  // texto con de todo un poco: comentario, palabras clave, función, cadena, número y dos subrayados del linter
  await setText(['-- consulta de ejemplo', "SELECT TOP 10 c.name, COUNT(*) AS total, 'texto' AS etiqueta, 42 AS numero", 'FROM sys.columns c', 'WHERE c.name = NULL', 'GROUP BY c.name', 'DELETE FROM dbo.Nada'].join(NL))
  await sleep(1500)

  for (const t of THEMES) {
    await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Opciones')).click()`)
    await c.waitFor(`document.querySelector('.dialog select')`)
    const ok = await c.ev(`(() => { const s = document.querySelector('.dialog select'); if (![...s.options].some(o => o.value === ${JSON.stringify(t)})) return false; s.value = ${JSON.stringify(t)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
    if (!ok) { console.log('tema desconocido:', t); await c.key('Escape', 'Escape', 27); continue }
    await sleep(500)
    await c.shot(join(OUT, `${t}-1-opciones.png`))
    await c.key('Escape', 'Escape', 27)
    await sleep(500)
    await c.shot(join(OUT, `${t}-2-editor.png`))
    console.log('captura', t)
  }
} catch (e) {
  console.error('Falló:', String(e).slice(0, 300))
  try { await c.shot(join(OUT, 'fallo.png')) } catch { /* sin captura */ }
  process.exitCode = 1
}
c.close()
console.log('capturas en', OUT)
