<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { assistantCancel, assistantCheck, assistantRun, loadAssistantHistory, saveAssistantHistory } from './assistant/client'
import { parseLine, toolState, toolSummary } from './assistant/stream'
import { blocks, render } from './assistant/md'
import { SYSTEM_PROMPT, type Policy } from './assistant/tools'
import { contextPrefix, countQuestions, parseHistory, remove, search, serializeHistory, snapshotItems, titleOf, totalCost, upsert, type Conversation, type Item } from './assistant/history'
import { settings } from './settings'

// Chat con Claude Code (CLI) dentro de la app. Las herramientas (estructura, definiciones, consultas de lectura, linter, plan…) las atiende App.vue
// mediante el servidor MCP local; aquí solo está la conversación. Cada vuelta lanza `claude -p` y se continúa con --resume (session): Claude Code
// conserva el contexto de la conversación. Las conversaciones se guardan solas (assistant_history.json) con su session_id: al reabrirlas se sigue
// con el mismo contexto; si Claude Code ya no tiene esa sesión, se retoma con el texto guardado como contexto.
// El panel es una columna del área principal (el editor se ajusta a su ancho), con borde arrastrable y colapso a una franja.
const props = defineProps<{ conn: string; db: string; policy: Policy; prod: boolean }>()
const emit = defineEmits<{ close: []; insert: [sql: string]; open: [sql: string] }>()

const items = ref<Item[]>([])
const input = ref('')
const busy = ref(false)
const session = ref('')
const version = ref('') // versión de Claude Code, o '' si no se ha comprobado
const setupErr = ref('')
const list = ref<HTMLElement>()
const field = ref<HTMLTextAreaElement>()
const copied = ref(-1)

// ---------- conversaciones (historial) ----------
const convId = ref<string>(crypto.randomUUID())
const created = ref(Date.now())
const convs = ref<Conversation[]>([])
const view = ref<'chat' | 'list'>('chat')
const q = ref('')
const confirmClear = ref(false)
const shown = computed(() => search(convs.value, q.value))
const cost = computed(() => totalCost(items.value))
const COST_HINT = 'Solo de referencia: lo que costaría esta conversación a precios de la API, según informa Claude Code. No se está cobrando nada; el uso cuenta contra el límite de tu plan.'
const openTool = ref<string | null>(null) // herramienta cuyo resultado se está viendo
const recents = computed(() => convs.value.filter(c => c.id !== convId.value).slice(0, 3))
let saveTimer = 0

function persist() {
  if (!items.value.some(i => i.kind === 'user')) return // una conversación vacía no se guarda
  const snap = snapshotItems(items.value)
  convs.value = upsert(convs.value, { id: convId.value, title: titleOf(snap), session: session.value, created: created.value, updated: Date.now(), conn: props.conn, db: props.db, items: snap })
  saveAssistantHistory(serializeHistory(convs.value)).catch(() => { /* sin disco: el historial sigue en memoria */ })
}
const schedulePersist = () => { clearTimeout(saveTimer); saveTimer = window.setTimeout(persist, 500) }
watch(() => [items.value.length, session.value, busy.value], schedulePersist)

function newConversation() {
  if (busy.value) void assistantCancel().catch(() => { /* nada */ })
  persist()
  convId.value = crypto.randomUUID()
  created.value = Date.now()
  items.value = []
  session.value = ''
  view.value = 'chat'
  void nextTick(() => field.value?.focus())
}
function openConversation(c: Conversation) {
  if (busy.value) void assistantCancel().catch(() => { /* nada */ })
  persist()
  convId.value = c.id
  created.value = c.created
  items.value = c.items.map(i => ({ ...i }))
  session.value = c.session
  view.value = 'chat'
  void nextTick(() => { if (list.value) list.value.scrollTop = list.value.scrollHeight; field.value?.focus() })
}
function deleteConversation(id: string) {
  convs.value = remove(convs.value, id)
  saveAssistantHistory(serializeHistory(convs.value)).catch(() => { /* nada */ })
  if (id === convId.value) { items.value = []; session.value = ''; convId.value = crypto.randomUUID(); created.value = Date.now() }
}
function clearHistory() {
  convs.value = []
  saveAssistantHistory(serializeHistory([])).catch(() => { /* nada */ })
  confirmClear.value = false
  items.value = []; session.value = ''; convId.value = crypto.randomUUID(); created.value = Date.now()
}
const when = (ts: number) => {
  const d = new Date(ts)
  const hm = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? `hoy ${hm}` : `${d.toLocaleDateString('es', { day: '2-digit', month: 'short' })} ${hm}`
}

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
onMounted(async () => {
  void check()
  if (!collapsed.value) field.value?.focus()
  convs.value = parseHistory(await loadAssistantHistory().catch(() => null))
})

const canSend = computed(() => !busy.value && !!input.value.trim() && !!version.value && props.policy !== 'off' && settings.assistantAck)

/** Eventos del CLI → elementos del chat. Los errores no se muestran aquí: se devuelven en `errs` (si es una sesión perdida se reintenta sin mostrarlos). */
function onEvent(line: string, errs: string[]) {
  for (const e of parseLine(line)) {
    if (e.kind === 'init') session.value = e.sessionId
    else if (e.kind === 'text') { items.value.push({ kind: 'assistant', text: e.text }); if (collapsed.value) unread.value = true }
    else if (e.kind === 'tool') items.value.push({ kind: 'tool', id: e.id, label: toolSummary(e.name, e.input), state: 'run' })
    else if (e.kind === 'toolResult') {
      const t = items.value.find(i => i.kind === 'tool' && i.id === e.id)
      if (t && t.kind === 'tool') { t.state = toolState(e.text, e.isError); t.detail = e.text.slice(0, 600) }
    } else if (e.kind === 'result') {
      if (e.sessionId) session.value = e.sessionId
      if (e.isError) errs.push(e.text || 'Claude Code terminó con un error.')
      else if (!items.value.some((i, k) => k > lastUser() && i.kind === 'assistant') && e.text) items.value.push({ kind: 'assistant', text: e.text })
      const secs = e.ms ? `${(e.ms / 1000).toFixed(1)} s` : ''
      const cost = e.costUsd !== undefined ? `equiv. API ~$${e.costUsd.toFixed(3)}` : ''
      if (!e.isError && (secs || cost)) items.value.push({ kind: 'meta', text: [secs, cost].filter(Boolean).join(' · '), ...(e.costUsd !== undefined ? { cost: e.costUsd } : {}) })
    }
  }
}
const lastUser = () => { for (let i = items.value.length - 1; i >= 0; i--) if (items.value[i].kind === 'user') return i; return -1 }

interface Turn { errs: string[]; failure: string }
/** Una vuelta: lanza `claude -p` (con --resume si hay sesión) y recoge los errores en vez de mostrarlos. */
async function turn(prompt: string, sess: string | undefined): Promise<Turn> {
  const errs: string[] = []
  let failure = ''
  try {
    await assistantRun({ prompt, session: sess, system: SYSTEM_PROMPT, model: settings.assistantModel, claudePath: settings.assistantPath }, line => onEvent(line, errs))
  } catch (e) { failure = String(e) }
  return { errs, failure }
}
const lostSession = (r: Turn) => /No conversation found/i.test(r.failure + ' ' + r.errs.join(' '))

async function send(text = input.value) {
  const prompt = text.trim()
  if (!prompt || busy.value || !version.value || props.policy === 'off' || !settings.assistantAck) return
  input.value = ''
  const before = items.value.slice() // el texto anterior, sin esta pregunta (para el respaldo si la sesión ya no existe)
  items.value.push({ kind: 'user', text: prompt })
  busy.value = true
  try {
    let r = await turn(prompt, session.value || undefined)
    if (session.value && lostSession(r)) {
      // Claude Code limpia sus sesiones antiguas: se sigue con el texto guardado como contexto (se pierde el detalle de las herramientas)
      items.value.push({ kind: 'meta', text: 'La sesión de Claude Code de esta conversación ya no existe: sigo con el texto guardado como contexto.' })
      session.value = ''
      const ctx = contextPrefix(before)
      r = await turn(ctx ? `${ctx}\n\n${prompt}` : prompt, undefined)
    }
    const shownErrs = r.errs.length ? r.errs : r.failure ? [r.failure] : []
    for (const t of shownErrs) items.value.push({ kind: 'error', text: t })
    if (shownErrs.length && collapsed.value) unread.value = true
  } finally {
    busy.value = false
    for (const i of items.value) if (i.kind === 'tool' && i.state === 'run') i.state = 'err' // herramientas que quedaron a medias (cancelado o error)
    void nextTick(() => { if (!collapsed.value && view.value === 'chat') field.value?.focus() })
  }
}
async function stop() {
  await assistantCancel().catch(() => { /* ya terminó */ })
  items.value.push({ kind: 'meta', text: 'Detenido' })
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
onUnmounted(() => { clearTimeout(saveTimer); window.removeEventListener('keydown', esc); window.removeEventListener('resize', onWinResize) })
defineExpose({ send, newConversation })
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
        <span v-if="cost > 0" class="cost" :title="COST_HINT">equiv. API ~${{ cost.toFixed(2) }}</span>
        <button :class="['ghost', { on: view === 'list' }]" title="Conversaciones anteriores" @click="view = view === 'list' ? 'chat' : 'list'; confirmClear = false">☰</button>
        <button class="ghost" title="Nueva conversación" @click="newConversation">＋</button>
        <button class="ghost" title="Colapsar a una franja (la conversación se conserva)" @click="collapsed = true">»</button>
        <button class="ghost" title="Cerrar (la conversación se conserva)" @click="emit('close')">×</button>
      </header>

      <div v-if="!settings.assistantAck" class="note">
        <p><b>Antes de empezar.</b> El asistente es Claude Code (tu instalación local). Al preguntar, le envía tu consulta y, según la conexión, la <b>estructura</b> de la base (tablas, columnas, definiciones, planes) y, si lo permitiste, filas de muestra. No puede modificar nada: lo que cambie datos te lo propone para que lo ejecutes tú.</p>
        <p>Cada conexión elige qué puede salir: <b>Sin acceso</b>, <b>Solo estructura</b> (por defecto) o <b>Estructura y filas</b>. En producción, cada consulta con filas pide tu permiso. Las conversaciones se guardan en este equipo.</p>
        <button class="primary" @click="settings.assistantAck = true">Entendido</button>
      </div>
      <div v-else-if="setupErr" class="note bad">
        <p>No encuentro Claude Code. {{ setupErr }}</p>
        <button @click="check">Reintentar</button>
      </div>
      <div v-else-if="policy === 'off'" class="note">
        <p>El asistente está desactivado para «{{ conn }}». Actívalo en la conexión: <b>Asistente (Claude)</b>.</p>
      </div>

      <div v-if="view === 'list'" class="hist">
        <input v-model="q" class="find" placeholder="Buscar en las conversaciones…" />
        <small class="hint">Al abrir una conversación y preguntar, el asistente sigue donde se quedó: conserva su contexto.</small>
        <div v-if="!shown.length" class="empty"><p>{{ convs.length ? 'Sin coincidencias.' : 'Aún no hay conversaciones guardadas.' }}</p></div>
        <div v-for="c in shown" :key="c.id" :class="['conv', { on: c.id === convId }]" @click="openConversation(c)">
          <div class="ct"><b>{{ c.title }}</b><button class="ghost" title="Borrar esta conversación" @click.stop="deleteConversation(c.id)">×</button></div>
          <small>{{ when(c.updated) }} · {{ c.conn || '—' }}{{ c.db ? ' / ' + c.db : '' }} · {{ countQuestions(c) }} pregunta{{ countQuestions(c) === 1 ? '' : 's' }}</small>
        </div>
        <div v-if="convs.length" class="clear">
          <button v-if="!confirmClear" class="ghost" @click="confirmClear = true">Borrar todo el historial</button>
          <template v-else>
            <span>¿Borrar las {{ convs.length }} conversaciones?</span>
            <button class="danger" @click="clearHistory">Sí, borrar</button>
            <button class="ghost" @click="confirmClear = false">No</button>
          </template>
        </div>
      </div>

      <div v-show="view === 'chat'" ref="list" class="feed">
        <div v-if="!items.length && settings.assistantAck && version && policy !== 'off'" class="empty">
          <p>Pregúntame por tu base: estructura, consultas, errores, rendimiento…</p>
          <button v-for="s in SUGGESTIONS" :key="s" class="sug" @click="s.endsWith('…') ? (input = s.slice(0, -1) + ' ', field?.focus()) : send(s)">{{ s }}</button>
          <template v-if="recents.length">
            <p class="rec">Continuar una conversación</p>
            <button v-for="c in recents" :key="c.id" class="sug" :title="when(c.updated)" @click="openConversation(c)">↺ {{ c.title }}</button>
          </template>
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
          <div v-else-if="it.kind === 'tool'" :class="['tool', 'st-' + it.state, { has: !!it.detail }]">
            <div class="trow" :title="it.detail ? 'Clic para ver el resultado' : ''" @click="it.detail && (openTool = openTool === it.id ? null : it.id)"><i>{{ it.state === 'run' ? '⏳' : it.state === 'ok' ? '✓' : it.state === 'warn' ? '⚠' : '✗' }}</i> {{ it.label }}</div>
            <pre v-if="openTool === it.id && it.detail" class="tdetail">{{ it.detail }}</pre>
          </div>
          <div v-else-if="it.kind === 'error'" class="err">{{ it.text }}</div>
          <div v-else class="meta" :title="it.cost !== undefined ? COST_HINT : undefined">{{ it.text }}</div>
        </template>
        <div v-if="busy" class="think">Pensando…</div>
      </div>

      <footer v-show="view === 'chat'">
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
header { display: flex; align-items: center; gap: 4px; padding: 8px 12px; border-bottom: 1px solid var(--border); }
header .on { background: var(--accent-bg); }
.sp { flex: 1; }
.chip { max-width: 230px; margin-left: 4px; padding: 1px 8px; overflow: hidden; border-radius: 10px; background: var(--panel2); color: var(--muted); font-size: 11px; white-space: nowrap; text-overflow: ellipsis; }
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
.hist { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.find { width: 100%; }
.hint { color: var(--muted); line-height: 1.4; }
.conv { padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px; cursor: pointer; }
.conv:hover { background: var(--hover); }
.conv.on { border-color: var(--accent); background: var(--accent-bg); }
.ct { display: flex; align-items: center; gap: 6px; }
.ct b { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; }
.ct button { padding: 0 6px; }
.conv small { color: var(--muted); }
.clear { display: flex; align-items: center; gap: 8px; margin-top: 6px; color: var(--muted); font-size: 12px; }
.feed { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.empty { display: flex; flex-direction: column; gap: 6px; color: var(--muted); }
.empty p { margin: 6px 0; }
.empty .rec { margin-top: 12px; }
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
.trow { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.tool.has .trow { cursor: pointer; }
.tool.has .trow:hover { color: var(--text); }
.tool.st-ok i { color: var(--ok-fg); }
.tool.st-warn i { color: var(--warn-fg); }
.tool.st-err i { color: var(--bad-fg); }
.tdetail { margin: 2px 0 4px 16px; padding: 6px 8px; max-height: 160px; overflow: auto; border-radius: 4px; background: var(--bg); color: var(--muted); font: 11.5px/1.4 Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
.cost { margin-right: 2px; color: var(--muted); font-size: 11px; }
.err { padding: 6px 10px; border-radius: 6px; background: var(--err-bg); color: var(--bad-fg); white-space: pre-wrap; word-break: break-word; font-size: 12px; }
.meta { color: var(--muted); font-size: 11px; text-align: right; }
.think { color: var(--muted); font-size: 12px; }
footer { display: flex; align-items: flex-end; gap: 8px; padding: 8px 12px 10px; border-top: 1px solid var(--border); }
footer textarea { flex: 1; resize: none; padding: 6px 8px; font: inherit; }
</style>
