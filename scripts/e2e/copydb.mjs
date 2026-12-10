// Prueba E2E de «Copiar a otra conexión…»: copia zz_cp_src → zz_cp_dst dentro del perfil local. Las bases las crea y las borra quien la corre
// (ver el fixture en la sesión de trabajo); aquí solo se maneja la UI y se imprime el registro del diálogo.
// Solo contra el perfil E2E_PROFILE (por defecto «Local»), nunca uno de producción.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const SRC = process.env.E2E_SRC || 'zz_cp_src'
const DST = process.env.E2E_DST || 'zz_cp_dst'
const TABLES = Number(process.env.E2E_TABLES || 4) // tablas del origen
const sleep = ms => new Promise(r => setTimeout(r, ms))
if (/prod|difarmer/i.test(PROFILE)) { console.error('Perfil de producción: se aborta.'); process.exit(2) }

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const DLG = `document.querySelector('[aria-label="Copiar base a otra conexión"]')`
const states = new Set()
let lastWidths = 0
const setVal = (sel, v) => c.ev(`(() => { const e = ${sel}; const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })()`)

try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill') || document.querySelector('.err')`, 20000)
  const pill = await c.ev(`document.querySelector('.pill')?.textContent ?? ''`)
  if (!pill || /PROD/.test(pill)) { console.error('Sin conexión local o es PROD: ' + pill); process.exit(2) }

  // abre el diálogo desde el menú de la base origen
  const open = async () => {
    await c.waitFor(`document.querySelector('.tree .list')`, 15000)
    await c.waitFor(`(() => { const l = document.querySelector('.tree .list'); l.scrollTop = l.scrollHeight; return [...document.querySelectorAll('.tree .node')].some(n => n.textContent.includes(${JSON.stringify(SRC)})) })()`, 15000)
    await c.ev(`(() => { const n = [...document.querySelectorAll('.tree .node')].find(n => n.textContent.includes(${JSON.stringify(SRC)})); const r = n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.top + 5 })) })()`)
    await c.waitFor(`[...document.querySelectorAll('.menu .mi')].some(m => m.textContent.includes('Copiar a otra conexión'))`)
    await c.ev(`[...document.querySelectorAll('.menu .mi')].find(m => m.textContent.includes('Copiar a otra conexión')).click()`)
    await c.waitFor(`${DLG} && ${DLG}.querySelectorAll('.trow').length > 0`, 20000)
  }
  const pickDst = async (db, newName) => {
    await setVal(`${DLG}.querySelectorAll('select')[0]`, await c.ev(`[...${DLG}.querySelectorAll('select')[0].options].find(o => o.text.startsWith(${JSON.stringify(PROFILE)})).value`))
    await c.waitFor(`${DLG}.querySelectorAll('select')[1].options.length > 1`, 15000)
    if (db) await setVal(`${DLG}.querySelectorAll('select')[1]`, db)
    if (newName) await setVal(`${DLG}.querySelector('.newdb')`, newName)
    await sleep(200)
  }
  const go = async () => {
    await c.ev(`[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Copiar').click()`)
    // mientras corre se muestrea el diálogo: el estado y la barra deben ir cambiando (no congelarse)
    const seen = new Set(), widths = new Set()
    const t0 = Date.now()
    while (Date.now() - t0 < 300000) {
      const s = await c.ev(`(() => { const d = ${DLG}; if (!d) return null; return JSON.stringify({ done: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === 'Cerrar'), st: d.querySelector('.status')?.innerText ?? '', w: d.querySelector('.bar i')?.style.width ?? '' }) })()`)
      const o = JSON.parse(s)
      if (o.done) break
      seen.add(o.st.replace(/[d.,]+/g, '#')); widths.add(o.w); if (o.st) states.add(o.st)
      await sleep(150)
    }
    console.log('estados distintos vistos:', states.size, '· anchos de barra distintos:', widths.size)
    lastWidths = widths.size
    const log = await c.ev(`${DLG}.querySelector('.log').innerText`)
    const status = await c.ev(`${DLG}.querySelector('.status').innerText + ' | ' + [...${DLG}.querySelectorAll('.okm,.err')].map(e => e.innerText).join(' ')`)
    console.log('---- registro ----\n' + log + '\n' + status + '\n------------------')
    await c.ev(`[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Cerrar').click()`)
    await sleep(300)
    return { log, status }
  }

  // 1. copia a una base nueva
  await open()
  check('el diálogo lista las tablas del origen', (await c.ev(`${DLG}.querySelectorAll('.trow').length`)) === TABLES)
  check('el botón Copiar está deshabilitado sin destino', await c.ev(`[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Copiar').disabled`))
  await pickDst(null, DST)
  const r1 = await go()
  check('copia 1 sin avisos', /Sin errores/.test(r1.status), r1.status)
  check('el progreso avanzó mientras copiaba (no se congeló)', states.size >= 10 && lastWidths >= 5, `estados=${states.size} anchos=${lastWidths}`)

  // 2. de nuevo, sin «Reemplazar»: todas las tablas existen y se omiten
  await open()
  await pickDst(DST, '')
  const r2 = await go()
  check('copia 2 omite las tablas existentes', (r2.log.match(/ya existe en el destino/g) ?? []).length === TABLES, r2.log.slice(0, 300))

  // 3. con «Reemplazar»: recrea todo
  await open()
  await pickDst(DST, '')
  await c.ev(`${DLG}.querySelector('.opts input[type=checkbox]').click()`)
  const r3 = await go()
  check('copia 3 (reemplazar) sin avisos', /Sin errores/.test(r3.status), r3.status)
} catch (e) {
  console.error(e); failed++
  console.error((await c.ev(`${DLG}?.innerText ?? document.body.innerText.slice(0, 500)`).catch(() => '')) || '')
}
console.log('errores de consola:', c.logs().slice(0, 5))
c.close()
process.exit(failed ? 1 : 0)
