<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { filterSnippets, validate, type Snippet } from './snippets'

// Snippets propios: lista a la izquierda y formulario a la derecha. Insertar y abrir en pestaña usan lo que se ve en el formulario
// (así se prueba antes de guardar).
const props = defineProps<{ snippets: Snippet[]; seed: string }>() // seed: texto seleccionado en el editor, para «Nuevo» con él
const emit = defineEmits<{ close: []; save: [list: Snippet[]]; insert: [sql: string]; open: [name: string, sql: string] }>()

const q = ref('')
const shown = computed(() => filterSnippets(props.snippets, q.value))
const sel = ref<string | null>(props.seed ? 'new' : null) // id, 'new' o nada
const draft = ref<Snippet>({ id: '', name: '', prefix: '', sql: props.seed })
const err = ref('')
const nameInput = ref<HTMLInputElement>()

function pick(s: Snippet) { sel.value = s.id; draft.value = { ...s }; err.value = '' }
function fresh(sql = '') { sel.value = 'new'; draft.value = { id: '', name: '', prefix: '', sql }; err.value = ''; void nextTick(() => nameInput.value?.focus()) }

function save() {
  const s = { ...draft.value, name: draft.value.name.trim(), prefix: draft.value.prefix.trim(), id: draft.value.id || crypto.randomUUID() }
  const bad = validate(props.snippets, s)
  if (bad) { err.value = bad; return }
  err.value = ''
  emit('save', props.snippets.some(x => x.id === s.id) ? props.snippets.map(x => (x.id === s.id ? s : x)) : [...props.snippets, s])
  sel.value = s.id
  draft.value = s
}
function remove() {
  emit('save', props.snippets.filter(s => s.id !== draft.value.id))
  sel.value = null
  draft.value = { id: '', name: '', prefix: '', sql: '' }
}

// en el SQL, Tab escribe una tabulación en vez de pasar el foco
function onTab(e: KeyboardEvent) {
  const el = e.target as HTMLTextAreaElement
  const { selectionStart: a, selectionEnd: b } = el
  draft.value.sql = draft.value.sql.slice(0, a) + '\t' + draft.value.sql.slice(b)
  void nextTick(() => el.setSelectionRange(a + 1, a + 1))
}

const preview = (sql: string) => sql.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? ''
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => { window.addEventListener('keydown', esc); if (props.seed) nameInput.value?.focus() })
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Snippets">
      <header>
        <h2>Snippets</h2>
        <input v-model="q" placeholder="Buscar por nombre, prefijo o SQL…" />
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div class="body">
        <div class="list">
          <button class="new" @click="fresh()">＋ Nuevo snippet</button>
          <div v-for="s in shown" :key="s.id" :class="['row', { on: s.id === sel }]" @click="pick(s)">
            <div><b>{{ s.name }}</b><code v-if="s.prefix">{{ s.prefix }}</code></div>
            <small>{{ preview(s.sql) }}</small>
          </div>
          <div v-if="!shown.length" class="empty">{{ snippets.length ? 'Sin coincidencias' : 'Aún no hay snippets' }}</div>
        </div>
        <form v-if="sel" class="form" @submit.prevent="save">
          <div class="r2">
            <label class="grow">Nombre <input ref="nameInput" v-model="draft.name" placeholder="p. ej. Buscar duplicados" /></label>
            <label class="pfx">Prefijo <input v-model="draft.prefix" class="mono" placeholder="p. ej. dup" title="Escríbelo en el editor y pulsa Tab o Enter en la sugerencia para expandir el snippet" /></label>
          </div>
          <label class="sqlbox">SQL <textarea v-model="draft.sql" spellcheck="false" placeholder="SELECT * FROM $1" @keydown.tab.prevent="onTab" /></label>
          <small>
            <code>$1</code>, <code>$2</code>… son marcadores (Tab salta entre ellos); <code>${1:valor}</code> trae un valor por defecto; <code>$DATE</code> es la fecha de hoy (aaaa-mm-dd).
            Al insertar con texto seleccionado en el editor, <code>$1</code> se llena con esa selección.
          </small>
          <div v-if="err" class="bad">{{ err }}</div>
          <div class="acts">
            <button type="button" class="danger ghost" :disabled="!draft.id" @click="remove">Eliminar</button>
            <span class="sp" />
            <button type="button" :disabled="!draft.sql.trim()" title="Abre el SQL en una pestaña nueva (los marcadores quedan con su valor por defecto)" @click="emit('open', draft.name || 'Snippet', draft.sql)">Abrir en pestaña</button>
            <button type="button" :disabled="!draft.sql.trim()" title="Inserta el SQL en el editor, donde está el cursor" @click="emit('insert', draft.sql)">Insertar en el cursor</button>
            <button class="primary">Guardar</button>
          </div>
        </form>
        <div v-else class="none">Elige un snippet o crea uno nuevo.</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: #0009; }
.dlg { display: flex; flex-direction: column; width: min(980px, 94vw); height: min(620px, 88vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
header input { flex: 1; min-width: 0; }
.body { flex: 1; min-height: 0; display: flex; }
.list { flex: 0 0 300px; overflow: auto; border-right: 1px solid var(--border); }
.new { width: 100%; padding: 8px 12px; text-align: left; border: 0; border-bottom: 1px solid var(--border); border-radius: 0; background: transparent; color: var(--accent); cursor: pointer; }
.row { padding: 6px 12px; cursor: pointer; border-bottom: 1px solid var(--border); }
.row.on { background: var(--accent-bg); }
.row code { margin-left: 8px; padding: 0 5px; border-radius: 3px; background: var(--bg); font-size: 11px; }
.row small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: 12px Consolas, monospace; }
small { color: var(--muted); line-height: 1.5; }
.empty, .none { padding: 20px; color: var(--muted); text-align: center; }
.none { flex: 1; display: grid; place-items: center; }
.form { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; }
.r2 { display: flex; gap: 10px; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.grow { flex: 1; }
.pfx { width: 130px; }
.mono, textarea { font: 13px Consolas, monospace; }
.sqlbox { flex: 1; min-height: 0; }
textarea { flex: 1; min-height: 0; resize: none; padding: 8px; }
.bad { color: #f87171; }
.acts { display: flex; align-items: center; gap: 8px; }
.sp { flex: 1; }
</style>
