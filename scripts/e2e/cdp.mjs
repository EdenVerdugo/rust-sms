// Utilidades CDP para manejar sms-app.exe (WebView2). Uso: import { connect } from './cdp.mjs'
export async function connect(port = 9334) {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = pages.find(p => p.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => (ws.onopen = r))
  let id = 0; const pend = new Map()
  const events = []
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.method) events.push(d); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id) } }
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, d => d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result)); ws.send(JSON.stringify({ id: i, method, params })) })
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description)); return r.result.value }
  const waitFor = async (expr, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise(r => setTimeout(r, 200)) } throw new Error('timeout: ' + expr) }
  const type = text => send('Input.insertText', { text })
  const key = (k, code, vk, mods = 0) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods }).then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods }))
  const tab = () => key('Tab', 'Tab', 9)
  const shot = async f => { const r = await send('Page.captureScreenshot', { format: 'png' }); (await import('node:fs')).writeFileSync(f, Buffer.from(r.data, 'base64')) }
  const logs = () => events.filter(e => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && ['error','warning'].includes(e.params.type))).map(e => JSON.stringify(e.params).slice(0, 400))
  return { logs, send, ev, waitFor, type, key, tab, shot, close: () => ws.close() }
}
