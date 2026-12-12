// Prueba E2E de «Copiar a otra conexión…» en modo sincronizar y con tablas en paralelo. Requiere que copydb.mjs haya dejado zz_cp_dst (copia 3: Cliente y
// Pedido filtradas) y que zz_cp_src exista (copydb-fixture.sql). Antes de sincronizar se altera el destino por docker/sqlcmd: se borra una fila de Medicion
// y se cambia el valor de otra, para comprobar que la sincronización repone la primera (nueva) y corrige la segunda (actualizada) sin tocar el resto.
// Solo contra el perfil E2E_PROFILE (por defecto «Local»), nunca uno de producción.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const DST = process.env.E2E_DST || 'zz_cp_dst'
const sleep = ms => new Promise(r => setTimeout(r, ms))
if (/prod|difarmer/i.test(PROFILE)) { console.error('Perfil de producción: se aborta.'); process.exit(2) }

const env = Object.fromEntries(readFileSync(new URL('../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
const sql = q => execFileSync('docker', ['exec', 'mssql', '/opt/mssql-tools18/bin/sqlcmd', '-C', '-S', 'localhost', '-U', env.MSSQL_USER, '-P', env.MSSQL_PASSWORD, '-b', '-W', '-h', '-1', '-Q', 'SET NOCOUNT ON; ' + q], { encoding: 'utf8' }).trim()

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

// el destino llega de copydb.mjs: Medicion completa; se altera para que haya algo que sincronizar
sql(`DELETE FROM ${DST}.ven.Pedido WHERE ClienteId >= 100; DELETE FROM ${DST}.dbo.Cliente WHERE Id >= 100;`) // como lo deja la copia 3 de copydb.mjs (filtros Id < 100): re-ejecutable
sql(`DELETE FROM ${DST}.dbo.Medicion WHERE Id = 7; UPDATE ${DST}.dbo.Medicion SET Lectura = -1 WHERE Id = 5;`)
check('el destino quedó alterado (una fila menos)', sql(`SELECT COUNT(*) FROM ${DST}.dbo.Medicion`) === '399999')

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const DLG = `document.querySelector('[aria-label="Copiar base a otra conexión"]')`
const setVal = (sel, v) => c.ev(`(() => { const e = ${sel}; const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })()`)
const btn = text => `[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill') || document.querySelector('.err')`, 20000)
  const pill = await c.ev(`document.querySelector('.pill')?.textContent ?? ''`)
  if (!pill || /PROD/.test(pill)) { console.error('Sin conexión local o es PROD: ' + pill); process.exit(2) }

  await c.waitFor(`document.querySelector('.tree .list')`, 15000)
  await c.waitFor(`(() => { const l = document.querySelector('.tree .list'); l.scrollTop = l.scrollHeight; return [...document.querySelectorAll('.tree .node')].some(n => n.textContent.includes('zz_cp_src')) })()`, 15000)
  await c.ev(`(() => { const n = [...document.querySelectorAll('.tree .node')].find(n => n.textContent.includes('zz_cp_src')); const r = n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.top + 5 })) })()`)
  await c.waitFor(`[...document.querySelectorAll('.menu .mi')].some(m => m.textContent.includes('Copiar a otra conexión'))`)
  await c.ev(`[...document.querySelectorAll('.menu .mi')].find(m => m.textContent.includes('Copiar a otra conexión')).click()`)
  await c.waitFor(`${DLG} && ${DLG}.querySelectorAll('.trow').length > 0`, 20000)

  // destino existente
  await setVal(`${DLG}.querySelectorAll('select')[0]`, await c.ev(`[...${DLG}.querySelectorAll('select')[0].options].find(o => o.text.startsWith(${JSON.stringify(PROFILE)})).value`))
  await c.waitFor(`${DLG}.querySelectorAll('select')[1].options.length > 1`, 15000)
  await setVal(`${DLG}.querySelectorAll('select')[1]`, DST)
  await sleep(200)

  // opciones: [0] reemplazar, [2] sincronizar; texto: [0] máscara, [1] tope, [2] lote, [3] tablas a la vez
  const boxes = `${DLG}.querySelectorAll('.opts input[type=checkbox]')`
  await c.ev(`${boxes}[0].click()`) // «Reemplazar» marcado: sincronizar debe desmarcarlo y deshabilitarlo
  await c.ev(`${boxes}[2].click()`)
  await sleep(200)
  check('sincronizar desmarca y deshabilita «Reemplazar»', await c.ev(`!${boxes}[0].checked && ${boxes}[0].disabled`))
  await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[3]`, '9')
  check('tablas a la vez fuera de rango deshabilita Copiar y lo explica', await c.ev(`${btn('Copiar')}.disabled && ${DLG}.innerText.includes('en paralelo')`))
  await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[3]`, '3')
  check('con 3 en paralelo Copiar se habilita', await c.ev(`!${btn('Copiar')}.disabled`))
  await c.ev(`${btn('Copiar')}.click()`)

  const t0 = Date.now(), seen = new Set()
  while (Date.now() - t0 < 420000) {
    const o = JSON.parse(await c.ev(`JSON.stringify({ done: [...${DLG}.querySelectorAll('button')].some(b => b.textContent.trim() === 'Cerrar'), st: ${DLG}.querySelector('.status')?.innerText ?? '' })`))
    if (o.done) break
    seen.add(o.st.replace(/[\d.,]+/g, '#'))
    await sleep(150)
  }
  const log = await c.ev(`${DLG}.querySelector('.log').innerText`)
  const status = await c.ev(`${DLG}.querySelector('.status').innerText + ' | ' + [...${DLG}.querySelectorAll('.okm,.err')].map(e => e.innerText).join(' ')`)
  console.log('---- registro ----\n' + log + '\n' + status + '\n------------------')
  check('se vio el progreso de la sincronización', [...seen].some(s => /Sincronizando/.test(s)), [...seen].slice(0, 5).join(' / '))
  check('Medicion: repone la fila borrada y corrige la cambiada', /dbo\.Medicion: 400,000 filas revisadas · 1 nuevas · 1 actualizadas/.test(log), log)
  check('Medicion: la fila nueva entra por carga masiva', /dbo.Medicion: .*carga masiva/.test(log), log)
  check('Cliente: agrega las filas que faltaban (18 → 4.501)', /dbo\.Cliente: 4,501 filas revisadas · 4,483 nuevas · 0 actualizadas/.test(log), log)
  check('Pedido (llave compuesta): agrega las que faltaban', /ven\.Pedido: 900 filas revisadas · 846 nuevas · 0 actualizadas/.test(log), log)
  check('las tablas sin llave con datos se omiten con aviso', (log.match(/sin llave única/g) ?? []).length === 3, log)
  check('no hay errores, solo los 3 avisos', /3 aviso/.test(status) && !/falló|no se pudo/i.test(log), status)
  check('la verificación pasa (el destino puede tener de más)', /Verificación correcta/.test(log), log)

  // el destino de verdad quedó igual al origen en lo sincronizado
  check('Medicion: 400.000 filas y la fila 5 corregida', sql(`SELECT COUNT(*) FROM ${DST}.dbo.Medicion`) === '400000' && sql(`SELECT CAST(CASE WHEN a.Lectura = b.Lectura THEN 1 ELSE 0 END AS int) FROM zz_cp_src.dbo.Medicion a JOIN ${DST}.dbo.Medicion b ON b.Id = a.Id WHERE a.Id = 5`) === '1')
  check('Cliente y Pedido completos en el destino', sql(`SELECT CAST((SELECT COUNT(*) FROM ${DST}.dbo.Cliente) AS varchar(10)) + ',' + CAST((SELECT COUNT(*) FROM ${DST}.ven.Pedido) AS varchar(10))`) === '4501,900')
  await c.ev(`${btn('Cerrar')}.click()`)
} catch (e) {
  console.error(e); failed++
  console.error((await c.ev(`${DLG}?.innerText ?? document.body.innerText.slice(0, 500)`).catch(() => '')) || '')
}
console.log('errores de consola:', c.logs().slice(0, 5))
c.close()
process.exit(failed ? 1 : 0)
