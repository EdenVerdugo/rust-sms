<script setup lang="ts">
// Comparar el esquema de dos bases (misma conexión o servidores distintos) y dejar el destino igual que el origen.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { closeTab, execute, listProfiles, type Profile } from './api'
import DbPicker from './DbPicker.vue'
import { monaco } from './monaco'
import { monacoTheme } from './themes'
import type { Target } from './multi'
import { buildSnapshot, diffSchemas, schemaSql, type DiffItem } from './schemacmp'

const props = defineProps<{ source: Target | null }>()
const emit = defineEmits<{ close: []; open: [sql: string] }>()

const profiles = ref<Profile[]>([])
const src = ref<Target | null>(props.source)
const dst = ref<Target | null>(null)
const busy = ref(false)
const status = ref('')
const err = ref('')
const items = ref<DiffItem[]>([])
const compared = ref(false)
const sel = ref(new Set<string>())
const current = ref<DiffItem | null>(null)
const view = ref<'diff' | 'script'>('diff')
const filter = ref<'all' | DiffItem['group']>('all')

const GROUP = { table: 'Tabla', view: 'Vista', proc: 'Procedimiento', func: 'Función', trigger: 'Trigger' }
const CHANGE = { create: 'Crear', alter: 'Modificar', drop: 'Eliminar' }
const shown = computed(() => items.value.filter(i => filter.value === 'all' || i.group === filter.value))
const count = (c: DiffItem['change']) => items.value.filter(i => i.change === c).length
const chosen = computed(() => items.value.filter(i => sel.value.has(i.id)))
const drops = computed(() => chosen.value.filter(i => i.change === 'drop').length)
const nameOf = (t: Target | null) => (t ? `${profiles.value.find(p => p.id === t.profileId)?.name ?? t.profileId} / ${t.db}` : '')

async function read(t: Target, key: string) {
  const sets = await execute(`_cmp::${key}`, schemaSql(t.db), t.db, undefined, t.profileId)
  return buildSnapshot(t.db, sets)
}

async function compare() {
  if (!src.value || !dst.value) return
  if (src.value.profileId === dst.value.profileId && src.value.db === dst.value.db) { err.value = 'El origen y el destino son la misma base.'; return }
  busy.value = true; err.value = ''; items.value = []; current.value = null; compared.value = false; sel.value = new Set()
  const t0 = performance.now()
  try {
    status.value = 'Leyendo el esquema del origen y del destino…'
    const [a, b] = await Promise.all([read(src.value, 'src'), read(dst.value, 'dst')])
    status.value = 'Comparando…'
    items.value = diffSchemas(a, b)
    // lo que se elimina en el destino no se marca solo: hay que elegirlo a propósito
    sel.value = new Set(items.value.filter(i => i.change !== 'drop').map(i => i.id))
    compared.value = true
    status.value = `${a.tables.size} tablas en el origen y ${b.tables.size} en el destino · ${Math.round(performance.now() - t0)} ms`
    current.value = items.value[0] ?? null
  } catch (e) {
    err.value = String(e)
    status.value = ''
  } finally {
    busy.value = false
  }
}

const swap = () => { const s = src.value; src.value = dst.value; dst.value = s }
const toggle = (id: string) => { const s = new Set(sel.value); if (s.has(id)) s.delete(id); else s.add(id); sel.value = s }
const allShownOn = computed(() => shown.value.length > 0 && shown.value.every(i => sel.value.has(i.id)))
function toggleAll() {
  const s = new Set(sel.value)
  for (const i of shown.value) { if (allShownOn.value) s.delete(i.id); else s.add(i.id) }
  sel.value = s
}

const scriptOf = (list: DiffItem[]) => list.map(i => `-- ${CHANGE[i.change]} ${GROUP[i.group].toLowerCase()} ${i.name}\n${i.script}`).join('\n\ngo\n\n')
const openScript = () => emit('open', scriptOf(chosen.value))

// ---------- aplicar en el destino ----------
const confirming = ref(false)
const applying = ref(false)
const log = ref<{ item: DiffItem; ok: boolean; msg: string }[]>([])

async function apply() {
  const d = dst.value
  if (!d) return
  confirming.value = false; applying.value = true; log.value = []; err.value = ''
  try {
    for (const item of chosen.value) {
      try {
        await execute('_cmp::apply', item.script, d.db, undefined, d.profileId)
        log.value.push({ item, ok: true, msg: 'listo' })
      } catch (e) {
        log.value.push({ item, ok: false, msg: String(e) })
        err.value = `Se detuvo en ${item.name}: ${e}`
        return
      }
    }
    status.value = `Se aplicaron ${chosen.value.length} cambios en ${nameOf(d)}. Vuelve a comparar para verificar.`
  } finally {
    applying.value = false
  }
}

// ---------- vista previa (Monaco) ----------
const box = ref<HTMLElement>()
let diffEd: monaco.editor.IStandaloneDiffEditor | undefined
let scriptEd: monaco.editor.IStandaloneCodeEditor | undefined
const scriptBox = ref<HTMLElement>()
let models: monaco.editor.ITextModel[] = []
const disposeModels = () => { models.forEach(m => m.dispose()); models = [] }

function refresh() {
  const it = current.value
  disposeModels()
  if (!it) return
  if (view.value === 'diff' && diffEd) {
    const original = monaco.editor.createModel(it.dst ?? '', 'sql'), modified = monaco.editor.createModel(it.src ?? '', 'sql')
    models.push(original, modified)
    diffEd.setModel({ original, modified })
  } else if (view.value === 'script' && scriptEd) {
    const m = monaco.editor.createModel(it.script, 'sql')
    models.push(m)
    scriptEd.setModel(m)
  }
}
watch([current, view], () => queueMicrotask(refresh))

const esc = (e: KeyboardEvent) => e.key === 'Escape' && !confirming.value && !applying.value && emit('close')
onMounted(async () => {
  window.addEventListener('keydown', esc)
  profiles.value = (await listProfiles()).profiles
  const opts = { readOnly: true, automaticLayout: true, minimap: { enabled: false }, fontSize: 12.5, scrollBeyondLastLine: false, theme: monacoTheme() }
  diffEd = monaco.editor.createDiffEditor(box.value!, { ...opts, renderSideBySide: true, originalEditable: false })
  scriptEd = monaco.editor.create(scriptBox.value!, { ...opts, language: 'sql' })
})
onUnmounted(() => {
  window.removeEventListener('keydown', esc)
  diffEd?.dispose(); scriptEd?.dispose(); disposeModels()
  void closeTab('_cmp')
})
</script>

<template>
  <div class="overlay">
    <div class="sc" role="dialog" aria-label="Comparar esquemas">
      <header>
        <h2>Comparar esquemas</h2>
        <span class="muted">Deja el destino igual que el origen</span>
        <span class="sp" />
        <button class="ghost" title="Cerrar (Esc)" :disabled="applying" @click="emit('close')">×</button>
      </header>

      <div class="pickers">
        <DbPicker v-model="src" label="Origen" id="src" :profiles="profiles" />
        <button class="ghost swap" title="Intercambiar origen y destino" :disabled="busy" @click="swap">⇄</button>
        <DbPicker v-model="dst" label="Destino" id="dst" :profiles="profiles" />
        <button class="primary go" :disabled="busy || !src || !dst" @click="compare">{{ busy ? 'Comparando…' : 'Comparar' }}</button>
      </div>
      <div v-if="status" class="muted line">{{ status }}</div>
      <div v-if="err" class="err">{{ err }}</div>

      <div v-if="compared && !items.length" class="empty">Sin diferencias: {{ nameOf(src) }} y {{ nameOf(dst) }} tienen el mismo esquema.</div>
      <div v-show="items.length" class="body">
        <div class="list">
          <div class="bar">
            <input type="checkbox" :checked="allShownOn" title="Marcar o desmarcar los que se ven" @change="toggleAll" />
            <span class="chip c">Crear {{ count('create') }}</span><span class="chip a">Modificar {{ count('alter') }}</span><span class="chip d">Eliminar {{ count('drop') }}</span>
            <span class="sp" />
            <select v-model="filter"><option value="all">Todos</option><option v-for="(l, k) in GROUP" :key="k" :value="k">{{ l }}s</option></select>
          </div>
          <div class="rows">
            <div v-for="i in shown" :key="i.id" :class="['row', { on: i === current }]" @click="current = i">
              <input type="checkbox" :checked="sel.has(i.id)" @click.stop @change="toggle(i.id)" />
              <span :class="['badge', 'ch-' + i.change]">{{ CHANGE[i.change] }}</span>
              <span class="grp">{{ GROUP[i.group] }}</span>
              <span class="nm" :title="i.name">{{ i.name }}</span>
            </div>
          </div>
        </div>
        <div class="prev">
          <div class="tabs">
            <button :class="['ghost', { on: view === 'diff' }]" @click="view = 'diff'">Diferencia</button>
            <button :class="['ghost', { on: view === 'script' }]" @click="view = 'script'">Script para el destino</button>
            <span class="sp" />
            <small v-if="view === 'diff'" class="muted">izquierda: destino actual · derecha: origen</small>
          </div>
          <ul v-if="current" class="detail"><li v-for="(l, k) in current.detail" :key="k">{{ l }}</li></ul>
          <div v-show="view === 'diff'" ref="box" class="ed" />
          <div v-show="view === 'script'" ref="scriptBox" class="ed" />
        </div>
      </div>

      <div v-if="log.length" class="log">
        <div v-for="(l, k) in log" :key="k" :class="l.ok ? 'ok' : 'bad'">{{ l.ok ? '✓' : '✗' }} {{ l.item.name }} — {{ l.msg }}</div>
      </div>

      <footer>
        <span class="muted">{{ chosen.length }} de {{ items.length }} cambios elegidos<template v-if="drops"> · <b class="bad">{{ drops }} eliminaciones</b></template></span>
        <span class="sp" />
        <button :disabled="!chosen.length || applying" title="Abre un script con los cambios elegidos en una pestaña, para revisarlo o ejecutarlo donde quieras" @click="openScript">Abrir script en pestaña</button>
        <button :class="drops ? 'danger' : 'primary'" :disabled="!chosen.length || applying || !dst" @click="confirming = true">{{ applying ? 'Aplicando…' : `Aplicar en el destino (${chosen.length})` }}</button>
      </footer>

      <div v-if="confirming" class="confirm" @mousedown.self="confirming = false">
        <div class="box">
          <h3>Aplicar {{ chosen.length }} cambios en el destino</h3>
          <p>{{ nameOf(dst) }}</p>
          <p v-if="drops" class="bad">⚠ {{ drops }} de ellos eliminan objetos del destino (DROP). No se pueden deshacer.</p>
          <p class="muted">Cada cambio se ejecuta por separado y en orden; si uno falla, se detiene ahí. Los cambios anteriores ya quedaron aplicados.</p>
          <div class="acts"><button autofocus @click="confirming = false">Cancelar</button><button :class="drops ? 'danger' : 'primary'" @click="apply">Aplicar</button></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.sc { position: relative; display: flex; flex-direction: column; width: min(1400px, 98vw); height: min(900px, 96vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
.muted { color: var(--muted); }
.sp { flex: 1; }
.pickers { display: grid; grid-template-columns: 1fr auto 1fr auto; gap: 12px; align-items: end; padding: 12px 16px; }
.swap { padding: 4px 10px; font-size: 16px; }
.line { padding: 0 16px 6px; }
.err { margin: 0 16px 8px; padding: 8px 10px; border-radius: 5px; background: var(--err-bg); color: var(--danger); white-space: pre-wrap; }
.empty { padding: 40px; text-align: center; color: var(--muted); }
.body { flex: 1; min-height: 0; display: flex; border-top: 1px solid var(--border); }
.list { flex: none; width: 420px; display: flex; flex-direction: column; border-right: 1px solid var(--border); }
.bar { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--border); }
.chip { padding: 1px 8px; border-radius: 10px; font-size: 11px; }
.chip.c, .badge.ch-create { background: var(--ok-bg); color: var(--ok-fg); }
.chip.a, .badge.ch-alter { background: var(--accent-bg); color: var(--accent); }
.chip.d, .badge.ch-drop { background: var(--err-bg); color: var(--del-fg); }
.rows { flex: 1; overflow: auto; }
.row { display: flex; align-items: center; gap: 8px; padding: 4px 10px; cursor: pointer; border-bottom: 1px solid var(--border); }
.row:hover { background: var(--hover); }
.row.on { background: var(--accent-bg); }
.badge { flex: none; width: 66px; padding: 0 6px; border-radius: 4px; font-size: 11px; text-align: center; }
.grp { flex: none; width: 92px; color: var(--muted); font-size: 12px; }
.nm { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-family: Consolas, monospace; }
.prev { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.tabs { display: flex; align-items: center; gap: 4px; padding: 4px 10px; border-bottom: 1px solid var(--border); }
.tabs .on { background: var(--accent-bg); }
.detail { margin: 0; padding: 6px 10px 6px 28px; max-height: 110px; overflow: auto; font: 12px/1.5 Consolas, monospace; border-bottom: 1px solid var(--border); }
.ed { flex: 1; min-height: 0; }
.log { max-height: 120px; overflow: auto; padding: 6px 16px; border-top: 1px solid var(--border); font: 12px/1.5 Consolas, monospace; }
.log .ok { color: var(--ok-fg); } .log .bad, .bad { color: var(--danger); }
footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
.confirm { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; background: var(--overlay); border-radius: 10px; }
.box { width: min(460px, 92%); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
.box h3 { margin: 0 0 8px; }
.box p { margin: 6px 0; line-height: 1.45; }
.acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
</style>
