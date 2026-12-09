// E2E de las herramientas del asistente que salieron de una prueba real: objetos de otra base (Base..Tabla), lectura de definiciones por trozos,
// búsqueda dentro de una definición y cómo se muestran los resultados (aviso en ámbar, no panel rojo; motivo al pulsar; costo).
// Llamadas reales a Claude (4 preguntas cortas). Lo lanza run.ps1 -Script assistant-tools.mjs (respalda y restaura el historial).
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const OTHER = process.env.E2E_OTHER_DB || 'PVGI' // otra base del servidor local
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const NL = String.fromCharCode(10)
const idle = `[...document.querySelectorAll('.as footer button')].some(b => b.textContent.trim() === 'Enviar')`
const tools = () => c.ev(`[...document.querySelectorAll('.as .tool')].map(t => ({ cls: t.className, text: t.innerText.trim() }))`)
async function ask(text) {
  await c.ev(`document.querySelector('.as footer textarea').focus()`)
  await c.type(text)
  await sleep(200)
  await c.ev(`[...document.querySelectorAll('.as footer button')].find(b => b.textContent.trim() === 'Enviar').click()`)
  await sleep(1500)
  await c.waitFor(idle, 150000)
  await sleep(600)
}
/** Pulsa la última herramienta con ese nombre y devuelve el resultado que muestra. */
async function detailOf(name) {
  await c.ev(`(() => { const rows = [...document.querySelectorAll('.as .tool .trow')].filter(r => r.innerText.includes(${JSON.stringify(name)})); rows[rows.length - 1].click() })()`)
  await sleep(300)
  return c.ev(`[...document.querySelectorAll('.as .tdetail')].pop()?.innerText ?? ''`)
}
async function firstTable(db) {
  await c.ev(`document.querySelector('.native-edit-context').focus()`)
  await c.key('a', 'KeyA', 65, 2); await c.key('Delete', 'Delete', 46)
  await c.type(`SELECT TOP 1 name FROM ${db}.sys.tables ORDER BY name`)
  await c.key('F5', 'F5', 116)
  await c.waitFor(`document.querySelector('.grid') && document.querySelector('.grid').innerText.includes('name')`, 15000)
  const cells = (await c.ev(`document.querySelector('.grid').innerText`)).split(NL).map(x => x.trim()).filter(Boolean)
  return cells[cells.lastIndexOf('⇅') + 2]
}

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)

  const other = await firstTable(OTHER)
  check(`hay una tabla en la otra base (${OTHER}) para probar`, !!other && other !== '1', String(other))
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Asistente')).click()`)
  await c.waitFor(`document.querySelector('.as')`, 5000)
  await c.ev(`[...document.querySelectorAll('.as button')].find(b => b.textContent.trim() === 'Entendido')?.click()`)
  await c.waitFor(`document.querySelector('.as .empty')`, 20000)

  // 1) un objeto de OTRA base (Base..Tabla): antes decía «no existe»
  await ask(`Usa describir_objeto con ${OTHER}..${other} y dime cuántas columnas tiene. Responde solo con el número.`)
  let t = await tools()
  check('describe un objeto de otra base (Base..Tabla) sin error', t.some(x => x.text.includes('describir_objeto') && x.text.includes(`${OTHER}..`) && x.cls.includes('st-ok')), JSON.stringify(t))
  let d = await detailOf('describir_objeto')
  check('al pulsar la herramienta se ve su resultado (con la base)', d.includes(`Tabla ${OTHER}.`) && /columna\(s\)/.test(d), d.slice(0, 160))

  // 2) una definición por trozos
  await ask(`Usa ver_definicion con ${OTHER}..${other}, desde_linea 1 y lineas 3. Dime qué rango de líneas devolvió la herramienta.`)
  d = await detailOf('ver_definicion')
  check('ver_definicion devuelve un rango de líneas e indica cómo seguir', /Líneas 1–3 de \d+/.test(d) && /desde_linea=4/.test(d), d.slice(0, 200))

  // 3) buscar dentro de una definición
  await ask(`Usa buscar_en_definicion con ${OTHER}..${other} y el texto CREATE. Dime cuántas líneas coinciden.`)
  t = await tools()
  d = await detailOf('buscar_en_definicion')
  check('buscar_en_definicion encuentra el texto con su número de línea', t.some(x => x.text.includes('buscar_en_definicion') && x.cls.includes('st-ok')) && /línea\(s\) con «CREATE»/.test(d) && /\d+: /.test(d), d.slice(0, 200))

  // 4) lo que la app no deja hacer es un aviso, no un panel rojo
  await ask('Usa la herramienta consultar para ejecutar SELECT 1 AS x y dime qué pasó.')
  t = await tools()
  const blocked = t.filter(x => x.text.includes('consultar')).pop()
  check('consultar bloqueada por la política se muestra como aviso (⚠, ámbar), no como error', !!blocked && blocked.cls.includes('st-warn') && blocked.text.startsWith('⚠') && !blocked.cls.split(' ').includes('err'), JSON.stringify(blocked))
  const bg = await c.ev(`getComputedStyle([...document.querySelectorAll('.as .tool.st-warn')].pop()).backgroundColor`)
  check('la herramienta bloqueada no se pinta como panel rojo', bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent', bg)
  d = await detailOf('consultar')
  check('el motivo del bloqueo se ve al pulsar y dice qué usar en su lugar', /política/.test(d) && /ver_definicion/.test(d), d.slice(0, 200))

  if (process.env.E2E_OUT) { try { await c.shot(`${process.env.E2E_OUT}/asistente-herramientas.png`) } catch { /* sin captura */ } }
  const cost = await c.ev(`document.querySelector('.as header .cost')?.innerText ?? ''`)
  check('el encabezado muestra el costo aproximado de la conversación', /^~\$\d+\.\d\d$/.test(cost), cost)

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
