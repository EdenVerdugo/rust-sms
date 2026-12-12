// Prueba E2E de «Copiar a otra conexión…»: copia zz_cp_src → zz_cp_dst dentro del perfil local. Las bases las crea y las borra quien la corre
// (ver el fixture en la sesión de trabajo); aquí solo se maneja la UI y se imprime el registro del diálogo.
// Solo contra el perfil E2E_PROFILE (por defecto «Local»), nunca uno de producción.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const SRC = process.env.E2E_SRC || 'zz_cp_src'
const DST = process.env.E2E_DST || 'zz_cp_dst'
const TABLES = Number(process.env.E2E_TABLES || 6) // tablas del origen (las del fixture)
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
  const btn = text => `[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`
  const go = async ({ mini = false, batch = '' } = {}) => {
    if (batch) await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[2]`, batch)
    await c.ev(`${btn('Copiar')}.click()`)
    if (mini) {
      await c.waitFor(`${DLG}.querySelector('.status')?.innerText.startsWith('Copiando')`, 60000)
      await c.ev(`${btn('Segundo plano')}.click()`)
      await sleep(300)
      check('segundo plano: queda la tarjeta y desaparece el modal', (await c.ev(`!!document.querySelector('.mini') && getComputedStyle(document.querySelector('.overlay')).display === 'none'`)))
      check('segundo plano: se puede seguir trabajando (nada tapa la barra de pestañas)', await c.ev(`(() => { const p = document.querySelector('.plus').getBoundingClientRect(); const e = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2); return !!e && !!e.closest('.plus') })()`))
    }
    // mientras corre se muestrea el diálogo: el estado y la barra deben ir cambiando (no congelarse)
    const seen = new Set(), widths = new Set()
    let note = ''
    const t0 = Date.now()
    while (Date.now() - t0 < 300000) {
      const s = await c.ev(`(() => { const d = ${DLG}; if (!d) return null; return JSON.stringify({ done: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === 'Cerrar'), st: d.querySelector('.status')?.innerText ?? '', w: d.querySelector('.bar i')?.style.width ?? '' }) })()`)
      const o = JSON.parse(s)
      if (o.done) break
      if (mini && !(await c.ev(`!!document.querySelector('.mini')`))) throw new Error('la tarjeta desapareció antes de terminar')
      note = (await c.ev(`(document.querySelector('.mini .note') ?? ${DLG}.querySelector('.note'))?.innerText ?? ''`)) || note
      seen.add(o.st.replace(/[\d.,]+/g, '#')); widths.add(o.w); if (o.st) states.add(o.st)
      await sleep(150)
    }
    console.log('estados distintos vistos:', states.size, '· anchos de barra distintos:', widths.size)
    lastWidths = widths.size
    if (mini) {
      const miniText = await c.ev(`document.querySelector('.mini').innerText`)
      check('segundo plano: al terminar la tarjeta lo indica', /Sin errores|aviso/.test(miniText), miniText)
      if (!(await c.ev(`!![...document.querySelectorAll('.mini button')].find(b => b.textContent.trim() === 'Ver registro')`))) { console.log('tarjeta:', miniText); await c.ev(`document.querySelector('.mini [aria-label="Ampliar"]').click()`); await sleep(300); console.log('registro:', await c.ev(`${DLG}.querySelector('.log')?.innerText ?? ''`)) }
      await c.ev(`${btn('Ver registro')}.click()`)
      await c.waitFor(`document.querySelector('.overlay .log')`)
    }
    const log = await c.ev(`${DLG}.querySelector('.log').innerText`)
    const status = await c.ev(`${DLG}.querySelector('.status').innerText + ' | ' + [...${DLG}.querySelectorAll('.okm,.err')].map(e => e.innerText).join(' ')`)
    console.log('---- registro ----\n' + log + '\n' + status + '\n------------------')
    await c.ev(`[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Cerrar').click()`)
    await sleep(300)
    return { log, status, note }
  }

  // 1. copia a una base nueva
  await open()
  check('el diálogo lista las tablas del origen', (await c.ev(`${DLG}.querySelectorAll('.trow:not(.thead)').length`)) === TABLES)
  check('la lista de tablas es visible (alto suficiente, no se encoge)', (await c.ev(`${DLG}.querySelector('.tables').getBoundingClientRect().height`)) >= 110)
  check('el botón Copiar está deshabilitado sin destino', await c.ev(`[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Copiar').disabled`))
  const info = await c.ev(`${DLG}.querySelector('.info')?.innerText ?? ''`)
  console.log('info:', info.split(String.fromCharCode(10)).join(' | '))
  check('muestra tamaño y contenido de la base', /Tamaño/.test(info) && /tablas/.test(info) && /Colación/.test(info) && /Más grandes/.test(info), info.slice(0, 200))
  check('el lote recomendado viene puesto', (await c.ev(`${DLG}.querySelectorAll('.opts input[type=text]')[2].value`)) === '1000')
  await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[2]`, '5')
  await pickDst(null, DST)
  check('un lote inválido deshabilita Copiar y lo explica', (await c.ev(`${btn('Copiar')}.disabled && ${DLG}.innerText.includes('tamaño de lote')`)))
  // minimizar durante la configuración: el modal se oculta, se puede trabajar detrás y al volver todo sigue como estaba
  const MARK = 'zzmarca'
  await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[0]`, MARK)
  await c.ev(`document.querySelector('.dialog [aria-label="Minimizar"]').click()`)
  await sleep(300)
  check('minimizar en la configuración: tarjeta «sin iniciar» y modal oculto', await c.ev(`(() => { const m = document.querySelector('.mini'); return !!m && /sin iniciar/.test(m.innerText) && getComputedStyle(document.querySelector('.overlay')).display === 'none' })()`))
  check('minimizar en la configuración: se puede seguir trabajando', await c.ev(`(() => { const p = document.querySelector('.plus').getBoundingClientRect(); const e = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2); return !!e && !!e.closest('.plus') })()`))
  await c.ev(`[...document.querySelectorAll('.mini button')].find(b => b.textContent.trim() === 'Continuar').click()`)
  await sleep(300)
  check('al continuar se conserva lo configurado (destino y opciones)', await c.ev(`!document.querySelector('.mini') && ${DLG}.querySelectorAll('select')[1].value !== '' && ${DLG}.querySelector('.newdb').value === ${JSON.stringify(DST)} && ${DLG}.querySelectorAll('.opts input[type=text]')[0].value === ${JSON.stringify(MARK)}`))
  await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[0]`, 'tel, cel, movil, phone, mail, correo')
  const r1 = await go({ mini: true, batch: '1000' })
  check('copia 1 sin avisos', /Sin errores/.test(r1.status), r1.status)
  check('Medicion (tipos simples) se copia con carga masiva', /dbo.Medicion: 400,000 filas.*carga masiva/.test(r1.log), r1.log)
  check('Cliente (tiene money) usa INSERT, sin carga masiva', /dbo.Cliente: 4,501 filas(?!.*carga masiva)/.test(r1.log), r1.log)
  check('muestra el tiempo transcurrido y los GB (estimados)', /⏱ \d+:\d\d · [\d.,]+ de ~[\d.,]+ filas.*≈ .* de .*(MB|GB)/.test(r1.note), r1.note)
  check('el tiempo transcurrido avanza (no se queda en 0:00)', !/⏱ 0:00 ·/.test(r1.note), r1.note)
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
  // filtros WHERE por tabla (la copia 3 reemplaza): un filtro inválido se rechaza, uno válido cuenta y limita lo copiado
  const rowOf = name => `[...${DLG}.querySelectorAll('.trow')].find(r => r.textContent.includes(${JSON.stringify(name)}))`
  const setFilter = async (name, w) => {
    if (!(await c.ev(`!!${rowOf(name)}.nextElementSibling?.classList.contains('wrow')`))) await c.ev(`${rowOf(name)}.querySelector('.fbtn').click()`)
    await sleep(150)
    await setVal(`${rowOf(name)}.nextElementSibling.querySelector('input')`, w)
    await c.ev(`[...${rowOf(name)}.nextElementSibling.querySelectorAll('button')].find(b => b.textContent.includes('Probar')).click()`)
    await sleep(900)
    return c.ev(`${rowOf(name)}.nextElementSibling.innerText`)
  }
  const bad = await setFilter('dbo.Cliente', 'Id < 100; DROP TABLE dbo.Cliente')
  check('un filtro con «;» se rechaza', /sin «;»/.test(bad), bad)
  check('un filtro rechazado deshabilita Copiar', await c.ev(`${btn('Copiar')}.disabled`))
  const bad2 = await setFilter('dbo.Cliente', 'ColumnaQueNoExiste = 1')
  check('una columna inexistente la detecta el servidor al probar', /ColumnaQueNoExiste|Invalid column|inválido|no es válid/i.test(bad2), bad2)
  const ok1 = await setFilter('dbo.Cliente', 'Id < 100')
  check('Probar y contar: 18 de 4.501 filas', /18 de 4[,.]501/.test(ok1), ok1)
  await setFilter('ven.Pedido', 'ClienteId IN (SELECT Id FROM dbo.Cliente WHERE Id < 100)')
  check('el total A copiar refleja los filtros', /2 con filtro/.test(await c.ev(`${DLG}.querySelector('.tsum').innerText`)), await c.ev(`${DLG}.querySelector('.tsum').innerText`))
  if (process.env.E2E_SHOT) await c.shot(process.env.E2E_SHOT)
  const r3 = await go({ batch: '500' })
  check('el registro marca las tablas con filtro', (r3.log.match(/con filtro/g) ?? []).length === 2, r3.log)
  check('copia 3 (reemplazar) sin avisos', /Sin errores/.test(r3.status), r3.status)
} catch (e) {
  console.error(e); failed++
  console.error((await c.ev(`${DLG}?.innerText ?? document.body.innerText.slice(0, 500)`).catch(() => '')) || '')
}
console.log('errores de consola:', c.logs().slice(0, 5))
c.close()
process.exit(failed ? 1 : 0)
