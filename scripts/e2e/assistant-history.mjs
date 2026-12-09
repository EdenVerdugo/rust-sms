// E2E del historial de conversaciones del asistente (llamadas reales a Claude con tu sesión; unas 6 preguntas cortas). Lo lanza
// run.ps1 -Script assistant-history.mjs, que respalda y restaura assistant_history.json. Solo corre contra el perfil local.
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE || 'Local'
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
const idle = `[...document.querySelectorAll('.as footer button')].some(b => b.textContent.trim() === 'Enviar')`
const bot = () => c.ev(`[...document.querySelectorAll('.as .bot')].map(b => b.innerText).join(' || ')`)
const lastBot = () => c.ev(`[...document.querySelectorAll('.as .bot')].pop()?.innerText ?? ''`)
const header = title => c.ev(`[...document.querySelectorAll('.as header button')].find(b => b.title.startsWith(${JSON.stringify(title)})).click()`)
const convs = () => c.ev(`[...document.querySelectorAll('.as .conv')].map(e => e.querySelector('b').innerText.trim())`)

async function ask(text) {
  await c.ev(`document.querySelector('.as footer textarea').focus()`)
  await c.type(text)
  await sleep(200)
  await c.ev(`[...document.querySelectorAll('.as footer button')].find(b => b.textContent.trim() === 'Enviar').click()`)
  await sleep(1500)
  await c.waitFor(idle, 150000)
  await sleep(700)
}
async function login() {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`, 30000)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill')`, 20000)
}
async function openPanel() {
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Asistente')).click()`)
  await c.waitFor(`document.querySelector('.as')`, 5000)
  await c.ev(`[...document.querySelectorAll('.as button')].find(b => b.textContent.trim() === 'Entendido')?.click()`)
  await c.waitFor(`document.querySelector('.as .empty') || document.querySelector('.as .user')`, 20000)
}
const reload = async () => { await c.send('Page.reload', {}); await sleep(3500); await login() }

try {
  await login()
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)
  await openPanel()

  // 1) el asistente conserva el contexto dentro de una conversación
  await ask('Recuerda esta palabra secreta: ZORRO-42. No uses herramientas. Responde solo: OK.')
  await ask('¿Qué palabra secreta te pedí recordar? Responde solo la palabra.')
  check('dentro de una conversación conserva el contexto', /ZORRO-42/i.test(await lastBot()), await lastBot())

  // 2) se guarda sola y aparece en el historial
  await sleep(1200)
  await header('Conversaciones anteriores')
  await sleep(300)
  let list = await convs()
  check('la conversación aparece en el historial con su título', list.length === 1 && list[0].includes('Recuerda esta palabra'), JSON.stringify(list))

  // 3) otra conversación empieza sin ese contexto
  await header('Nueva conversación')
  await sleep(400)
  check('«Nueva conversación» vuelve a un chat vacío', (await c.ev(`document.querySelectorAll('.as .user').length`)) === 0)
  await ask('¿Qué palabra secreta te pedí recordar? Responde solo la palabra, o responde NO SE si no lo sabes. No uses herramientas.')
  check('una conversación nueva no hereda el contexto de la otra', !/ZORRO-42/i.test(await lastBot()), await lastBot())
  await sleep(1200)

  // 4) reabrir la primera: sigue con su contexto (--resume con el session_id guardado)
  await header('Conversaciones anteriores')
  await sleep(300)
  list = await convs()
  check('el historial tiene las dos conversaciones', list.length === 2, JSON.stringify(list))
  await c.ev(`[...document.querySelectorAll('.as .conv')].find(e => e.innerText.includes('Recuerda esta palabra')).click()`)
  await sleep(500)
  check('al abrirla se ve su texto anterior', /ZORRO-42/i.test(await bot()))
  await ask('Repite la palabra secreta, solo la palabra.')
  check('al reabrirla, sigue con el contexto de Claude', /ZORRO-42/i.test(await lastBot()), await lastBot())
  await sleep(1200)

  // 5) tras cerrar y volver a abrir la app (recarga) el historial sigue y se puede continuar
  await reload()
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)
  await openPanel()
  const recents = await c.ev(`[...document.querySelectorAll('.as .empty .sug')].map(b => b.innerText.trim())`)
  check('tras recargar, el historial se conserva (continuar una conversación)', recents.some(t => t.includes('Recuerda esta palabra')), JSON.stringify(recents))
  await c.ev(`[...document.querySelectorAll('.as .empty .sug')].find(b => b.innerText.includes('Recuerda esta palabra')).click()`)
  await sleep(500)
  await ask('Repite la palabra secreta, solo la palabra.')
  check('tras recargar, la conversación sigue con su contexto', /ZORRO-42/i.test(await lastBot()), await lastBot())
  await sleep(1200)

  // 6) si Claude Code ya no tiene la sesión, se sigue con el texto guardado como contexto
  const bogus = JSON.stringify({ v: 1, conversations: [{ id: 'e2e-perdida', title: 'Sesión perdida', session: '00000000-0000-4000-8000-000000000000', created: 1, updated: Date.now() + 60000, conn: 'Local', db: '', items: [{ kind: 'user', text: 'La palabra clave de hoy es PINGUINO-7. Recuérdala.' }, { kind: 'assistant', text: 'Anotado: la palabra clave es PINGUINO-7.' }] }] })
  // se añade al historial real sin perder las conversaciones que ya hay
  const merged = await c.ev(`(async () => { const raw = await window.__TAURI_INTERNALS__.invoke('assistant_history_load'); const h = raw ? JSON.parse(raw) : { v: 1, conversations: [] }; h.conversations.unshift(${bogus}.conversations[0]); await window.__TAURI_INTERNALS__.invoke('assistant_history_save', { json: JSON.stringify(h) }); return h.conversations.length })()`)
  check('se preparó una conversación con una sesión inexistente', merged >= 2, String(merged))
  await reload()
  await c.ev(`document.querySelector('.plus').click()`)
  await sleep(600)
  await openPanel()
  await header('Conversaciones anteriores')
  await sleep(300)
  await c.ev(`[...document.querySelectorAll('.as .conv')].find(e => e.innerText.includes('Sesión perdida')).click()`)
  await sleep(500)
  await ask('¿Cuál es la palabra clave de hoy? Responde solo la palabra. No uses herramientas.')
  const txt = await c.ev(`document.querySelector('.as .feed').innerText`)
  check('con la sesión perdida avisa y sigue con el texto guardado', /ya no existe/i.test(txt) && /PINGUINO-7/i.test(await lastBot()), txt.slice(-300))
  check('no muestra el error «No conversation found»', !/No conversation found/i.test(txt))

  // 7) borrar una conversación y todo el historial
  await header('Conversaciones anteriores')
  await sleep(300)
  const before = (await convs()).length
  await c.ev(`[...document.querySelectorAll('.as .conv')].find(e => e.innerText.includes('palabra clave de hoy')).querySelector('button').click()`)
  await sleep(300)
  check('borrar una conversación la quita de la lista', (await convs()).length === before - 1 && !(await convs()).some(t => t.includes('palabra clave de hoy')))
  await c.ev(`[...document.querySelectorAll('.as .clear button')].find(b => b.textContent.includes('Borrar todo el historial')).click()`)
  await sleep(200)
  await c.ev(`[...document.querySelectorAll('.as .clear button')].find(b => b.textContent.includes('Sí, borrar')).click()`)
  await sleep(400)
  check('«Borrar todo el historial» lo deja vacío (con confirmación)', (await convs()).length === 0)

  const errs = c.logs()
  check('sin errores de JavaScript en la consola', errs.length === 0, errs[0] ?? '')
} catch (e) {
  check('la prueba terminó sin excepciones', false, String(e).slice(0, 300))
  try { await c.shot('e2e-fallo.png'); console.log('captura: e2e-fallo.png') } catch { /* sin captura */ }
}
c.close()
console.log(failed ? `\n${failed} comprobación(es) fallaron` : '\nTodo bien')
process.exit(failed ? 1 : 0)
