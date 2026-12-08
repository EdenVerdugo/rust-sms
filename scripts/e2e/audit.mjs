// Auditoría del linter con el catálogo real: conecta al perfil, recorre las pestañas (sembradas por audit.ps1 con los .sql dados) y lista los subrayados.
// No ejecuta nada: solo escribe/lee texto en el editor y deja que el linter lea el catálogo (consultas SELECT sobre sys.*).
import { connect } from './cdp.mjs'

const PROFILE = process.env.E2E_PROFILE
if (!PROFILE) { console.error('Falta E2E_PROFILE'); process.exit(2) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

const c = await connect(Number(process.env.E2E_PORT || 9334))
await c.send('Runtime.enable')
try {
  await c.waitFor(`document.querySelectorAll('.list .item').length > 0`)
  await c.ev(`[...document.querySelectorAll('.list .item')].find(e => e.textContent.startsWith(${JSON.stringify(PROFILE)})).click()`)
  await sleep(500)
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conectar').click()`)
  await c.waitFor(`document.querySelector('.pill') || document.querySelector('.err')`, 30000)
  const pill = await c.ev(`document.querySelector('.pill')?.textContent ?? ''`)
  if (!pill) { console.error('No se pudo conectar:', await c.ev(`document.querySelector('.err')?.textContent`)); process.exit(1) }
  console.log('Conectado:', pill.trim(), '\n')
  await c.waitFor(`window.__sms`, 15000)

  const n = await c.ev(`document.querySelectorAll('.tabs .tab').length`)
  for (let i = 0; i < n; i++) {
    await c.ev(`document.querySelectorAll('.tabs .tab')[${i}].click()`)
    await sleep(500)
    const title = await c.ev(`document.querySelectorAll('.tabs .tab')[${i}].textContent.trim()`)
    // el catálogo tarda en cargar la primera vez; se espera a que los subrayados dejen de cambiar
    let prev = '', stable = 0
    for (let k = 0; k < 40 && stable < 3; k++) {
      await sleep(500)
      const cur = JSON.stringify(await c.ev(`window.__sms.markers()`))
      stable = cur === prev ? stable + 1 : 0
      prev = cur
    }
    const marks = JSON.parse(prev)
    const lines = await c.ev(`[...document.querySelectorAll('.monaco-editor .view-line')].length`)
    const byRule = {}
    for (const m of marks) byRule[m.rule] = (byRule[m.rule] ?? 0) + 1
    console.log(`── pestaña ${i + 1} «${title}» (${lines} líneas visibles): ${marks.length} subrayados`, JSON.stringify(byRule))
    for (const m of marks) console.log(`  [${m.severity === 8 ? 'ERROR' : m.severity === 4 ? 'aviso' : 'sugerencia'}] línea ${m.line}:${m.col}  ${m.rule}  ${m.message}`)
    console.log()
  }
} catch (e) {
  console.error('Falló:', String(e).slice(0, 300))
  try { await c.shot('audit-fallo.png') } catch { /* sin captura */ }
  process.exitCode = 1
}
c.close()
