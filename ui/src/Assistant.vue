<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { assistantCancel, assistantCheck, assistantRun } from './assistant/client'
import { parseLine, toolSummary } from './assistant/stream'
import { blocks, render } from './assistant/md'
import { SYSTEM_PROMPT, type Policy } from './assistant/tools'
import { settings } from './settings'

// Chat con Claude Code (CLI) dentro de la app. Las herramientas (estructura, definiciones, consultas de lectura, linter, plan…) las atiende App.vue
// mediante el servidor MCP local; aquí solo está la conversación. Cada vuelta lanza `claude -p` y se continúa con --resume (session).
// El panel es una columna del área principal (el editor se ajusta a su ancho), con borde arrastrable y colapso a una franja.
const props = defineProps<{ conn: string; db: string; policy: Policy; prod: boolean }>()
const emit = defineEmits<{ close: []; insert: [sql: string]; open: [sql: string] }>()

type Item =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; label: string; state: 'run' | 'ok' | 'err' }
  | { kind: 'error'; text: string }
  | { kind: 'meta'; text: string }

const items = ref<Item[]>([])
const input = ref('')
const busy = ref(false)
const session = ref('')
const version = ref('') // versión de Claude Code, o '' si no se ha comprobado
const setupErr = ref('')
const list = ref<HTMLElement>()
const field = ref<HTMLTextAreaElement>()
const copied = ref(-1)

// ---------- tamaño y colapso (se recuerdan) ----------
const KEY = 'assistant:ui'
const DEF_W = 440
const MIN_W = 320
const STRIP_W = 38
const maxW = () => Math.max(MIN_W, Math.round(window.innerWidth * 0.7))
const clampW = (n: number) => Math.min(Math.max(MIN_W, Math.round(n)), maxW())
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as { w?: number; collapsed?: boolean } } catch { return {} } })()
const width = ref(clampW(typeof saved.w === 'number' ? saved.w : DEF_W))
const collapsed = ref(saved.collapsed === true)
const unread = ref(false)
watch([width, collapsed], () => { try { localStorage.setItem(KEY, JSON.stringify({ w: width.value, collapsed: collapsed.value })) } catch { /* sin almacenamiento */ } })
watch(collapsed, c => { if (!c) { unread.value = false; void nextTick(() => field.value?.focus()) } })

function startResize(e: PointerEvent) {
  e.preventDefault()
  const x0 = e.clientX
  const w0 = width.value
  const move = (m: PointerEvent) => { width.value = clampW(w0 + (x0 - m.clientX)) } // el borde izquierdo: arrastrar a la izquierda ensancha
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.cursor = ''; document.body.style.userSelect = '' }
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}
const onWinResize = () => { width.value = clampW(width.value) }

const POLICY: Record<Policy, string> = { off: 'sin acceso', schema: 'solo estructura', data: 'estructura y filas' }
const SUGGESTIONS = [
  'Explica la consulta de esta pestaña',
  '¿Por qué esta consulta puede ser lenta? Revisa su plan.',
  'Revisa esta consulta con el linter y corrígela',
  'Ayúdame a escribir una consulta que…',
]

async function check() {
  setupErr.value = ''
  try { version.value = await assistantCheck(settings.assistantPath) } catch (e) { version.value = ''; setupErr.value = String(e) }
}
onMounted(() => { void check(); if (!collapsed.value) field.value?.focus() })

const canSend = computed(() => !busy.value && !!input.value.trim() && !!version.value && props.policy !== 'off' && settings.assistantAck)

function onEvent(line: string) {
  for (const e of parseLine(line)) {
    if (e.kind === 'init') session.value = e.sessionId
    else if (e.kind === 'text') { items.value.push({ kind: 'assistant', text: e.text }); if (collapsed.value) unread.value = true }
    else if (e.kind === 'tool') items.value.push({ kind: 'tool', id: e.id, label: toolSummary(e.name, e.input), state: 'run' })
    else if (e.kind === 'toolResult') {
      const t = items.value.find(i => i.kind === 'tool' && i.id === e.id)
      if (t && t.kind === 'tool') t.state = e.isError ? 'err' : 'ok'
    } else if (e.kind === 'result') {
      if (e.sessionId) session.value = e.sessionId
      if (e.isError) { items.value.push({ kind: 'error', text: e.text || 'Claude Code terminó con un error.' }); if (collapsed.value) unread.value = true }
      else if (!items.value.some((i, k) => k > lastUser() && i.kind === 'assistant') && e.text) items.value.push({ kind: 'assistant', text: e.text })
      const secs = e.ms ? `${(e.ms / 1000).toFixed(1)} s` : ''
      const cost = e.costUsd !== undefined ? `~$${e.costUsd.toFixed(3)}` : ''
      if (secs || cost) items.value.push({ kind: 'meta', text: [secs, cost].filter(Boolean).join(' · ') })
    }
  }
}
const lastUser = () => { for (let i = items.value.length - 1; i >= 0; i--) if (items.value[i].kind === 'user') return i; return -1 }

async function send(text = input.value) {
  const prompt = text.trim()
  if (!prompt || busy.value || !version.value || props.policy === 'off' || !settings.assistantAck) return
  input.value = ''
  items.value.push({ kind: 'user', text: prompt })
  busy.value = true
  try {
    await assistantRun({ prompt, session: session.value || undefined, system: SYSTEM_PROMPT, model: settings.assistantModel, claudePath: settings.assistantPath }, onEvent)
  } catch (e) {
    items.value.push({ kind: 'error', text: String(e) })
  } finally {
    busy.value = false
    for (const i of items.value) if (i.kind === 'tool' && i.state === 'run') i.state = 'err' // herramientas que quedaron a medias (cancelado o error)
    void nextTick(() => { if (!collapsed.value) field.value?.focus() })
  }
}
async function stop() {
  await assistantCancel().catch(() => { /* ya terminó */ })
  items.value.push({ kind: 'meta', text: 'Detenido' })
}
function reset() {
  if (busy.value) void assistantCancel().catch(() => { /* nada */ })
  items.value = []
  session.value = ''
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send() }
}
async function copy(text: string, i: number) {
  try { await navigator.clipboard.writeText(text); copied.value = i; setTimeout(() => { if (copied.value === i) copied.value = -1 }, 1500) } catch { /* sin portapapeles */ }
}
const isSql = (lang: string) => lang === '' || lang === 'sql' || lang === 'tsql'

// los enlaces del texto se abren fuera de la app (en el navegador): navegar la ventana de Tauri la dejaría sin interfaz
async function onLink(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-href]')
  if (!a) return
  e.preventDefault()
  const url = a.dataset.href ?? ''
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return
  try { const { openUrl } = await import('@tauri-apps/plugin-opener'); await openUrl(url) } catch { window.open(url, '_blank', 'noopener') }
}

// siempre al final cuando llega algo nuevo
watch(() => [items.value.length, items.value[items.value.length - 1]?.kind], () => void nextTick(() => { if (list.value) list.value.scrollTop = list.value.scrollHeight }))
const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && document.activeElement === field.value) emit('close') }
onMounted(() => { window.addEventListener('keydown', esc); window.addEventListener('resize', onWinResize) })
onUnmounted(() => { window.removeEventListener('keydown', esc); window.removeEventListener('resize', onWinResize) })
defineExpose({ send, reset })
</script>

<template>
  <div class="as" :class="{ min: collapsed }" role="complementary" aria-label="Asistente" :style="{ width: (collapsed ? STRIP_W : width) + 'px' }">
    <button v-if="collapsed" class="strip" title="Mostrar el asistente" @click="collapsed = false">
      <span class="star">✦</span>
      <span class="vtxt">Asistente</span>
      <i v-if="busy" class="pulse" title="Trabajando…" />
      <i v-else-if="unread" class="badge" title="Hay una respuesta nueva" />
    </button>

    <template v-else>
      <div class="grip" title="Arrastra para cambiar el ancho (doble clic: ancho inicial)" @pointerdown="startResize" @dblclick="width = DEF_W" />
      <header>
        <b>✦ Asistente</b>
        <span :class="['chip', policy, { prod }]" :title="`Datos de «${conn}» que puede ver: ${POLICY[policy]}. Se cambia en la conexión.`">{{ conn || 'sin conexión' }} · {{ POLICY[policy] }}{{ prod ? ' · PROD' : '' }}</span>
        <span class="sp" />
        <button class="ghost" title="Nueva conversación" @click="reset">⟲</button>
        <button class="ghost" title="Colapsar a una franja (la conversación se conserva)" @click="collapsed = true">»</button>
        <button class="ghost" title="Cerrar" @click="emit('close')">×</button>
      </header>

      <div v-if="!settings.assistantAck" class="note">
        <p><b>Antes de empezar.</b> El asistente es Claude Code (tu instalación local). Al preguntar, le envía tu consulta y, según la conexión, la <b>estructura</b> de la base (tablas, columnas, definiciones, planes) y, si lo permitiste, filas de muestra. No puede modificar nada: lo que cambie datos te lo propone para que lo ejecutes tú.</p>
        <p>Cada conexión elige qué puede salir: <b>Sin acceso</b>, <b>Solo estructura</b> (por defecto) o <b>Estructura y filas</b>. En producción, cada consulta con filas pide tu permiso.</p>
        <button class="primary" @click="settings.assistantAck = true">Entendido</button>
      </div>
      <div v-else-if="setupErr" class="note bad">
        <p>No encuentro Claude Code. {{ setupErr }}</p>
        <button @click="check">Reintentar</button>
      </div>
      <div v-else-if="policy === 'off'" class="note">
        <p>El asistente está desactivado para «{{ conn }}». Actívalo en la conexión: <b>Asistente (Claude)</b>.</p>
      </div>

      <div ref="list" class="feed">
        <div v-if="!items.length && settings.assistantAck && version && policy !== 'off'" class="empty">
          <p>Pregúntame por tu base: estructura, consultas, errores, rendimiento…</p>
          <button v-for="s in SUGGESTIONS" :key="s" class="sug" @click="s.endsWith('…') ? (input = s.slice(0, -1) + ' ', field?.focus()) : send(s)">{{ s }}</button>
          <small>Claude Code {{ version }} · base «{{ db || '—' }}»</small>
        </div>

        <template v-for="(it, i) in items" :key="i">
          <div v-if="it.kind === 'user'" class="user">{{ it.text }}</div>
          <div v-else-if="it.kind === 'assistant'" class="bot">
            <template v-for="(b, j) in blocks(it.text)" :key="j">
              <div v-if="b.kind === 'text'" class="txt" @click="onLink" v-html="render(b.text)" />
              <div v-else class="code">
                <div class="bar">
                  <span>{{ b.lang || 'código' }}</span>
                  <span class="sp" />
                  <button class="ghost" @click="copy(b.text, i * 100 + j)">{{ copied === i * 100 + j ? '✓ Copiado' : 'Copiar' }}</button>
                  <template v-if="isSql(b.lang)">
                    <button class="ghost" title="Inserta el script en el editor, donde está el cursor (no lo ejecuta)" @click="emit('insert', b.text)">Insertar en el editor</button>
                    <button class="ghost" title="Abre el script en una pestaña nueva" @click="emit('open', b.text)">Abrir en pestaña</button>
                  </template>
                </div>
                <pre>{{ b.text }}</pre>
              </div>
            </template>
          </div>
          <div v-else-if="it.kind === 'tool'" :class="['tool', it.state]"><i>{{ it.state === 'run' ? '⏳' : it.state === 'ok' ? '✓' : '✗' }}</i> {{ it.label }}</div>
          <div v-else-if="it.kind === 'error'" class="err">{{ it.text }}</div>
          <div v-else class="meta">{{ it.text }}</div>
        </template>
        <div v-if="busy" class="think">Pensando…</div>
      </div>

      <footer>
        <textarea ref="field" v-model="input" rows="2" :disabled="!settings.assistantAck || !version || policy === 'off'" placeholder="Pregunta algo… (Enter envía, Shift+Enter nueva línea)" @keydown="onKey" />
        <button v-if="busy" class="danger" @click="stop">Detener</button>
        <button v-else class="primary" :disabled="!canSend" @click="send()">Enviar</button>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.as { position: relative; flex: none; display: flex; flex-direction: column; min-height: 0; overflow: hidden; font-family: 'Segoe UI', system-ui, sans-serif; background: var(--panel); border-left: 1px solid var(--border); }
.grip { position: absolute; top: 0; bottom: 0; left: -3px; z-index: 2; width: 7px; cursor: col-resize; }
.grip:hover, .grip:active { background: var(--accent); opacity: 0.5; }
header { display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-bottom: 1px solid var(--border); }
.sp { flex: 1; }
.chip { max-width: 250px; padding: 1px 8px; overflow: hidden; border-radius: 10px; background: var(--panel2); color: var(--muted); font-size: 11px; white-space: nowrap; text-overflow: ellipsis; }
.chip.data { color: var(--warn-fg); }
.chip.off { color: var(--bad-fg); }
.chip.prod { outline: 1px solid var(--warn-fg); }
.strip { position: relative; width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 10px 0; border: 0; border-radius: 0; background: transparent; cursor: pointer; }
.strip:hover { background: var(--hover); }
.star { color: var(--accent); font-size: 16px; }
.vtxt { writing-mode: vertical-rl; color: var(--muted); font-size: 12px; letter-spacing: 0.05em; }
.badge, .pulse { position: absolute; top: 8px; right: 8px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
.pulse { animation: pulse 1s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.25; } }
.note { margin: 10px 12px 0; padding: 10px 12px; border-radius: 8px; background: var(--panel2); font-size: 12px; line-height: 1.5; }
.note p { margin: 0 0 8px; }
.note.bad { color: var(--bad-fg); }
.feed { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.empty { display: flex; flex-direction: column; gap: 6px; color: var(--muted); }
.empty p { margin: 6px 0; }
.sug { text-align: left; background: transparent; border-color: var(--border); }
.user { align-self: flex-end; max-width: 88%; padding: 6px 10px; border-radius: 10px 10px 2px 10px; background: var(--accent-bg); white-space: pre-wrap; word-break: break-word; }
.bot { max-width: 100%; display: flex; flex-direction: column; gap: 6px; }
.txt { line-height: 1.5; word-break: break-word; }
.txt :deep(p) { margin: 0 0 6px; }
.txt :deep(p:last-child), .txt :deep(ul:last-child), .txt :deep(ol:last-child) { margin-bottom: 0; }
.txt :deep(h3), .txt :deep(h4), .txt :deep(h5), .txt :deep(h6) { margin: 8px 0 4px; font-size: 14px; }
.txt :deep(h3) { font-size: 15px; }
.txt :deep(ul), .txt :deep(ol) { margin: 0 0 6px; padding-left: 20px; }
.txt :deep(li) { margin: 1px 0; }
.txt :deep(code) { padding: 0 4px; border-radius: 3px; background: var(--panel2); font: 12px Consolas, monospace; }
.txt :deep(a) { color: var(--accent); text-decoration: underline; cursor: pointer; }
.txt :deep(blockquote) { margin: 0 0 6px; padding: 2px 10px; border-left: 3px solid var(--border-hi); color: var(--muted); }
.txt :deep(hr) { margin: 8px 0; border: 0; border-top: 1px solid var(--border); }
.txt :deep(table) { display: block; max-width: 100%; margin: 0 0 6px; overflow-x: auto; border-collapse: collapse; font-size: 12px; }
.txt :deep(th), .txt :deep(td) { padding: 3px 8px; border: 1px solid var(--border); text-align: left; white-space: nowrap; }
.txt :deep(th) { background: var(--panel2); }
.code { border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
.bar { display: flex; align-items: center; gap: 2px; padding: 2px 6px; background: var(--panel2); color: var(--muted); font-size: 11px; }
.bar button { padding: 1px 6px; font-size: 11px; }
pre { margin: 0; padding: 8px 10px; overflow: auto; background: var(--bg); font: 12.5px/1.45 Consolas, monospace; white-space: pre; }
.tool { color: var(--muted); font-size: 11.5px; }
.tool i { font-style: normal; }
.tool.ok i { color: var(--ok-fg); }
.tool.err i { color: var(--bad-fg); }
.err { padding: 6px 10px; border-radius: 6px; background: var(--err-bg); color: var(--bad-fg); white-space: pre-wrap; word-break: break-word; font-size: 12px; }
.meta { color: var(--muted); font-size: 11px; text-align: right; }
.think { color: var(--muted); font-size: 12px; }
footer { display: flex; align-items: flex-end; gap: 8px; padding: 8px 12px 10px; border-top: 1px solid var(--border); }
footer textarea { flex: 1; resize: none; padding: 6px 8px; font: inherit; }
</style>
