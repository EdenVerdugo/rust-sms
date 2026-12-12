// Prueba E2E de la copia entre conexiones frente a cortes: corte de red simulado (se matan las sesiones del servidor), pausa y continuar, y cerrar la aplicación
// a mitad para retomar al reabrirla. Todo dentro del perfil local («Local»); nunca contra producción. Crea sus bases (zz_cp_src, zz_cp_d1…d4) y las borra al final.
// Lo lanza run.ps1 (-Script copyresume.mjs): necesita sms-app.exe compilado y el ejemplo de sms-core (cargo build -p sms-core --example query).
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const QUERY = path.join(ROOT, 'target', 'debug', 'examples', 'query.exe')
const JOB = path.join(process.env.APPDATA ?? '', 'dev.rustsms.app', 'copyjob.json')
const PROFILE = process.env.E2E_PROFILE || 'Local'
const EXE = process.env.E2E_EXE
const SRC = 'zz_cp_src'
const sleep = ms => new Promise(r => setTimeout(r, ms))
if (/prod|difarmer/i.test(PROFILE)) { console.error('Perfil de producción: se aborta.'); process.exit(2) }
if (!existsSync(QUERY)) { console.error('Falta el ejemplo de sms-core: cargo build -p sms-core --example query'); process.exit(2) }
if (!EXE) { console.error('Falta E2E_EXE (lo define run.ps1).'); process.exit(2) }

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? ' · ' + extra : ''}`); if (!ok) failed++ }

// ---- SQL directo contra el servidor local (preparar, simular cortes y verificar)
const sql = q => execFileSync(QUERY, [q], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 })
const ints = q => [...sql(q).matchAll(/Int\((-?\d+)\)/g)].map(m => Number(m[1]))
const KILL = db => `DECLARE @s nvarchar(max) = N''; SELECT @s += N'KILL ' + CAST(session_id AS nvarchar(10)) + N';' FROM sys.dm_exec_sessions WHERE database_id = DB_ID('${db}') AND session_id <> @@SPID AND is_user_process = 1; EXEC(@s)`
const DROP = db => `IF DB_ID('${db}') IS NOT NULL BEGIN ALTER DATABASE ${db} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${db} END`
/** Medicion (clave, 400.000 filas) y Grande (sin clave) del destino frente al origen: conteos y diferencias en ambos sentidos. */
function verify(dst) {
  const cols = 'Id, Lectura, Nota, Fecha'
  const d = db => `SELECT COUNT(*) FROM ${db}.dbo.Medicion`
  const x = (a, b) => `SELECT COUNT(*) FROM (SELECT ${cols} FROM ${a}.dbo.Medicion EXCEPT SELECT ${cols} FROM ${b}.dbo.Medicion) t`
  const [n, ab, ba] = ints(`SELECT (${d(dst)}), (${x(SRC, dst)}), (${x(dst, SRC)})`)
  return { n, ab, ba }
}

// ---- la app (WebView2 por CDP)
let c
const DLG = `document.querySelector('[aria-label="Copiar base a otra conexión"]')`
const setVal = (sel, v) => c.ev(`(() => { const e = ${sel}; const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })) })()`)
const btn = text => `[...${DLG}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`
const status = () => c.ev(`${DLG}?.querySelector('.status')?.innerText ?? ''`)
const hasBtn = text => c.ev(`!!${btn(text)}`)
const click = text => c.ev(`${btn(text)}.click()`)
const copiedOf = async name => { const m = new RegExp(`Copiando ${name.replace('.', '\\.')} .*· ([\\d.,]+)`).exec(await status()); return m ? Number(m[1].replace(/[.,]/g, '')) : 0 }
const waitCopied = async (name, min, ms = 90000) => { const t = Date.now(); while (Date.now() - t < ms) { if ((await copiedOf(name)) >= min) return true; await sleep(150) } return false }
const isDone = () => c.ev(`!!${DLG} && !!${btn('Cerrar')} && !${btn('Pausar')}`)
const waitDone = async (ms = 240000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await isDone()) return true; await sleep(250) } return false }

async function connectApp() {
  c = await connect(Number(process.env.E2E_PORT || 9334))
  await c.send('Runtime.enable')
}
async function login() {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill') || document.querySelector('.err')`, 20000)
  const pill = await c.ev(`document.querySelector('.pill')?.textContent ?? ''`)
  if (!pill || /PROD/.test(pill)) { console.error('Sin conexión local o es PROD: ' + pill); process.exit(2) }
}
const rowOf = name => `[...${DLG}.querySelectorAll('.trow:not(.thead)')].find(r => r.textContent.includes(${JSON.stringify(name)}))`
/** Abre el diálogo de la base origen, elige destino nuevo `dst` y solo las tablas `tables` (sin módulos) y pulsa Copiar. */
async function startCopy(dst, tables, batch = '') {
  await c.waitFor(`(() => { const l = document.querySelector('.tree .list'); if (!l) return false; l.scrollTop = l.scrollHeight; return [...document.querySelectorAll('.tree .node')].some(n => n.textContent.includes(${JSON.stringify(SRC)})) })()`, 20000)
  await c.ev(`(() => { const n = [...document.querySelectorAll('.tree .node')].find(n => n.textContent.includes(${JSON.stringify(SRC)})); const r = n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.top + 5 })) })()`)
  await c.waitFor(`[...document.querySelectorAll('.menu .mi')].some(m => m.textContent.includes('Copiar a otra conexión'))`)
  await c.ev(`[...document.querySelectorAll('.menu .mi')].find(m => m.textContent.includes('Copiar a otra conexión')).click()`)
  await c.waitFor(`${DLG} && ${DLG}.querySelectorAll('.trow').length > 1`, 20000)
  await setVal(`${DLG}.querySelectorAll('select')[0]`, await c.ev(`[...${DLG}.querySelectorAll('select')[0].options].find(o => o.text.startsWith(${JSON.stringify(PROFILE)})).value`))
  await c.waitFor(`${DLG}.querySelectorAll('select')[1].options.length > 1`, 15000)
  await setVal(`${DLG}.querySelector('.newdb')`, dst)
  await click('Ninguna')
  for (const t of tables) await c.ev(`${rowOf(t)}.querySelector('input[type=checkbox]').click()`)
  await c.ev(`${DLG}.querySelectorAll('.opts input[type=checkbox]')[1].click()`) // sin vistas, procedimientos ni triggers
  if (batch) await setVal(`${DLG}.querySelectorAll('.opts input[type=text]')[2]`, batch) // lote chico: con carga masiva una tabla de 150.000 filas termina en un par de segundos
  await sleep(200)
  await click('Copiar')
  await c.waitFor(`${DLG}.querySelector('.status')`, 30000)
}

try {
  // ---- preparar las bases de prueba
  for (const db of ['zz_cp_d1', 'zz_cp_d2', 'zz_cp_d3', 'zz_cp_d4']) sql(DROP(db))
  sql(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'copydb-fixture.sql'), 'utf8'))
  const srcN = ints(`SELECT COUNT(*) FROM ${SRC}.dbo.Medicion`)[0]
  check('fixture: Medicion tiene 400.000 filas', srcN === 400000, String(srcN))

  await connectApp()
  await login()

  // ============ 1. corte de red: se matan las sesiones del servidor mientras copia ============
  await startCopy('zz_cp_d1', ['dbo.Medicion', 'dbo.Grande'])
  check('1. empezó a copiar Medicion', await waitCopied('dbo.Medicion', 40000))
  sql(KILL('zz_cp_d1')) // el destino «se cae»
  let sawNet = false
  for (let i = 0; i < 60 && !sawNet; i++) { sawNet = /Sin conexión/.test(await status()); if (!sawNet) await sleep(100) }
  check('1. al caer el destino muestra «Sin conexión… reintentando»', sawNet, await status())
  check('1. ofrece «Reintentar ahora»', await hasBtn('Reintentar ahora'))
  if (sawNet) await click('Reintentar ahora')
  check('1. tras el corte sigue copiando (avanza más allá del corte)', await waitCopied('dbo.Medicion', 120000, 60000))
  sql(KILL(SRC)) // ahora se cae el origen
  let sawNet2 = false
  for (let i = 0; i < 80 && !sawNet2; i++) { sawNet2 = /Sin conexión/.test(await status()); if (!sawNet2 && (await isDone())) break; if (!sawNet2) await sleep(100) }
  console.log('   (corte del origen:', sawNet2 ? 'visible, con reintento' : 'recuperado en silencio por el backend (conexión inactiva cortada)', ')')
  if (sawNet2 && (await hasBtn('Reintentar ahora'))) await click('Reintentar ahora')
  check('1. termina', await waitDone())
  const log1 = await c.ev(`${DLG}.querySelector('.log')?.innerText ?? ''`)
  const v1 = verify('zz_cp_d1')
  check('1. sin errores en el registro', !/⚠/.test(log1), log1.split(String.fromCharCode(10)).filter(l => /⚠/.test(l)).join(' | '))
  check('1. Medicion idéntica al origen (sin filas duplicadas ni faltantes)', v1.n === 400000 && v1.ab === 0 && v1.ba === 0, JSON.stringify(v1))
  check('1. Grande completa', ints('SELECT COUNT(*) FROM zz_cp_d1.dbo.Grande')[0] === 150000)
  check('1. el trabajo terminado no deja archivo pendiente', !existsSync(JOB) || readFileSync(JOB, 'utf8').trim() === '')
  await click('Cerrar')
  await sleep(300)

  // ============ 2. pausar y continuar ============
  await startCopy('zz_cp_d2', ['dbo.Medicion'])
  check('2. empezó a copiar', await waitCopied('dbo.Medicion', 30000))
  await click('Pausar')
  await sleep(2500) // lo que estaba en vuelo termina; después no debe avanzar
  const a = await copiedOf('dbo.Medicion'), st = await status()
  await sleep(2500)
  const b = await copiedOf('dbo.Medicion')
  check('2. en pausa muestra el estado y no avanza', /En pausa/.test(st) && a === b && a > 0, `${st} · ${a} → ${b}`)
  check('2. el botón pasa a «Continuar»', await hasBtn('Continuar'))
  await click('Continuar')
  check('2. al continuar vuelve a avanzar', await waitCopied('dbo.Medicion', a + 20000, 30000))
  check('2. termina', await waitDone())
  const v2 = verify('zz_cp_d2')
  check('2. Medicion idéntica al origen', v2.n === 400000 && v2.ab === 0 && v2.ba === 0, JSON.stringify(v2))
  await click('Cerrar')
  await sleep(300)

  // ============ 3 y 4. cerrar la aplicación a mitad y retomar al reabrirla ============
  // 3: tabla con clave (Medicion): retoma desde la llave máxima del destino sin duplicar. 4: tabla sin clave (Grande): se reinicia desde cero.
  async function restartScenario(n, dst, tables, watch, min, batch = '') {
    await startCopy(dst, tables, batch)
    check(`${n}. empezó a copiar ${watch}`, await waitCopied(watch, min))
    await sleep(2500) // da tiempo a guardar el avance
    c.close()
    execFileSync('powershell', ['-NoProfile', '-Command', `Get-Process sms-app -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${EXE}' } | Stop-Process -Force`]) // solo el exe de la prueba, no otra instancia
    await sleep(2500)
    check(`${n}. quedó guardado el trabajo pendiente en disco`, existsSync(JOB) && /"v":1/.test(readFileSync(JOB, 'utf8')))
    const job = JSON.parse(readFileSync(JOB, 'utf8'))
    const tb = job.tables.find(t => t.key === watch.toLowerCase())
    check(`${n}. el archivo guarda el avance de la tabla`, !!tb && tb.st === 'copying' && tb.copied > 0, JSON.stringify(tb))
    const partial = ints(`SELECT COUNT(*) FROM ${dst}.${watch}`)[0]
    check(`${n}. el destino quedó a medias (la página en vuelo se revirtió)`, partial > 0 && partial < (watch === 'dbo.Medicion' ? 400000 : 150000), String(partial))

    // reabrir (carpeta de datos de WebView2 nueva: la anterior puede seguir en uso un momento)
    const udf = mkdtempSync(path.join(tmpdir(), 'smsapp-cdp-resume-'))
    spawn(EXE, [], { detached: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: udf } }).unref()
    for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:9334/json'); if ((await r.text()).includes('"page"')) break } catch { /* aún no abre */ } await sleep(500) }
    await sleep(2500)
    await connectApp()
    await c.waitFor(`!!document.querySelector('.mini')`, 30000)
    const mini = await c.ev(`document.querySelector('.mini').innerText`)
    check(`${n}. al abrir la app ofrece la copia pendiente en una tarjeta`, /Copia pendiente/.test(mini) && /tablas completas/.test(mini), mini)
    await c.ev(`[...document.querySelectorAll('.mini button')].find(b => b.textContent.trim() === 'Ver').click()`)
    await c.waitFor(`${DLG} && ${btn('Retomar')} && !${btn('Retomar')}.disabled`, 30000)
    check(`${n}. el diálogo pendiente ofrece Retomar y Descartar`, (await hasBtn('Retomar')) && (await hasBtn('Descartar')))
    await click('Retomar')
    check(`${n}. termina`, await waitDone(300000))
    const log = await c.ev(`${DLG}.querySelector('.log')?.innerText ?? ''`)
    check(`${n}. sin errores en el registro`, !/⚠/.test(log), log.split(String.fromCharCode(10)).filter(l => /⚠/.test(l)).join(' | '))
    check(`${n}. el registro muestra que se reanudó`, log.includes('Reanudando'))
    check(`${n}. el trabajo terminado borra el pendiente`, !existsSync(JOB) || readFileSync(JOB, 'utf8').trim() === '')
    await click('Cerrar')
    await sleep(300)
    await login() // la app reabierta pide conexión de nuevo
  }
  await restartScenario(3, 'zz_cp_d3', ['dbo.Medicion'], 'dbo.Medicion', 100000)
  const v3 = verify('zz_cp_d3')
  check('3. Medicion idéntica al origen (retomada sin duplicar ni perder filas)', v3.n === 400000 && v3.ab === 0 && v3.ba === 0, JSON.stringify(v3))

  await restartScenario(4, 'zz_cp_d4', ['dbo.Grande'], 'dbo.Grande', 30000, '50')
  const g = ints('SELECT (SELECT COUNT(*) FROM zz_cp_d4.dbo.Grande), (SELECT COUNT(*) FROM (SELECT A, B FROM zz_cp_src.dbo.Grande EXCEPT SELECT A, B FROM zz_cp_d4.dbo.Grande) t), (SELECT COUNT(DISTINCT A) FROM zz_cp_d4.dbo.Grande)')
  check('4. Grande (sin clave) reiniciada desde cero: 150.000 filas exactas, sin duplicados', g[0] === 150000 && g[1] === 0 && g[2] === 150000, JSON.stringify(g))
} catch (e) {
  console.error(e); failed++
  console.error(await c?.ev(`${DLG}?.innerText?.slice(0, 600) ?? document.body.innerText.slice(0, 400)`).catch(() => ''))
} finally {
  try { c?.close() } catch { /* ya cerrado */ }
  for (const db of [SRC, 'zz_cp_d1', 'zz_cp_d2', 'zz_cp_d3', 'zz_cp_d4']) { try { sql(DROP(db)) } catch { /* ya no existe */ } }
}
process.exit(failed ? 1 : 0)
