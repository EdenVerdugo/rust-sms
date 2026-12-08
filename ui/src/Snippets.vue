<script setup lang="ts">
import SqlBox from './SqlBox.vue'
import { pickJsonOpen, pickJsonSave, readTextFile, writeTextFile } from './files'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { exportSnippets, filterSnippets, keyOf, mergeImport, parseVarsText, validate, varsToText, type Snippet, type Vars } from './snippets'

// Snippets propios: lista a la izquierda y formulario a la derecha. Insertar y abrir en pestaña usan lo que se ve en el formulario
// (así se prueba antes de guardar).
const props = defineProps<{ snippets: Snippet[]; vars: Vars; seed: string }>() // seed: texto seleccionado en el editor, para «Nuevo» con él
const emit = defineEmits<{ close: []; save: [list: Snippet[], vars?: Vars]; insert: [sql: string]; open: [name: string, sql: string] }>()

// variables propias ($USUARIO…): un «NOMBRE = valor» por línea
const showVars = ref(false)
const varsText = ref(varsToText(props.vars))
const varsErr = ref('')
// aviso breve de que se guardó
const ok = ref('')
let okTimer = 0
function flash(msg: string) { ok.value = msg; clearTimeout(okTimer); okTimer = window.setTimeout(() => { ok.value = '' }, 2500) }
function saveVars() {
  const v = parseVarsText(varsText.value)
  if (typeof v === 'string') { varsErr.value = v; return }
  varsErr.value = ''
  emit('save', props.snippets, v)
  flash('Variables guardadas')
  varsText.value = varsToText(v)
}

// importar / exportar a un archivo .json (mismo formato que snippets.json)
async function exportFile() {
  try {
    const path = await pickJsonSave('snippets.json')
    if (!path) return
    await writeTextFile(path, exportSnippets(props.snippets, props.vars), 'utf-8')
    flash(`Exportados ${props.snippets.length} snippets`)
  } catch (e) { err.value = String(e); sel.value ||= 'new' }
}
async function importFile() {
  try {
    const path = await pickJsonOpen()
    if (!path) return
    const r = mergeImport(props.snippets, props.vars, (await readTextFile(path)).text)
    if (!r) { err.value = 'El archivo no tiene snippets válidos.'; sel.value ||= 'new'; return }
    emit('save', r.list, r.vars)
    varsText.value = varsToText(r.vars)
    flash(`Importados ${r.added}` + (r.skipped ? `, ${r.skipped} repetidos omitidos` : '') + (r.noPrefix ? `, ${r.noPrefix} sin prefijo (ya en uso)` : '') + (r.noKey ? `, ${r.noKey} sin atajo (en uso o no válido)` : '') + (r.addedVars ? `, ${r.addedVars} variables` : ''))
  } catch (e) { err.value = String(e); sel.value ||= 'new' }
}

const maxed = ref(false) // modal maximizado
const q = ref('')
const shown = computed(() => filterSnippets(props.snippets, q.value))
const sel = ref<string | null>(props.seed ? 'new' : null) // id, 'new' o nada
const draft = ref<Snippet>({ id: '', name: '', prefix: '', sql: props.seed })
const err = ref('')
const nameInput = ref<HTMLInputElement>()

function pick(s: Snippet) { showVars.value = false; sel.value = s.id; draft.value = { ...s }; err.value = '' }
function fresh(sql = '') { showVars.value = false; sel.value = 'new'; draft.value = { id: '', name: '', prefix: '', sql }; err.value = ''; void nextTick(() => nameInput.value?.focus()) }

// campo del atajo: se pulsa la combinación; Retroceso o Supr la borran (Esc cierra el diálogo)
function onKeyField(e: KeyboardEvent) {
  if (e.key === 'Tab' || e.key === 'Escape') return
  e.preventDefault()
  if (e.key === 'Backspace' || e.key === 'Delete') { draft.value.key = undefined; return }
  const k = keyOf(e)
  if (k) draft.value.key = k
}

function save() {
  const s = { ...draft.value, name: draft.value.name.trim(), prefix: draft.value.prefix.trim(), id: draft.value.id || crypto.randomUUID() }
  if (!s.key) { delete s.key; delete s.run } // «ejecutar» solo tiene sentido con atajo
  const bad = validate(props.snippets, s)
  if (bad) { err.value = bad; return }
  err.value = ''
  emit('save', props.snippets.some(x => x.id === s.id) ? props.snippets.map(x => (x.id === s.id ? s : x)) : [...props.snippets, s])
  sel.value = s.id
  draft.value = s
  flash('Snippet guardado')
}
function remove() {
  emit('save', props.snippets.filter(s => s.id !== draft.value.id))
  sel.value = null
  draft.value = { id: '', name: '', prefix: '', sql: '' }
  flash('Snippet eliminado')
}

const preview = (sql: string) => sql.split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? ''
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
// el Esc se escucha en captura: con el foco en el editor Monaco del SQL, él se lo queda
onMounted(() => { window.addEventListener('keydown', esc, true); if (props.seed) nameInput.value?.focus() })
onUnmounted(() => { window.removeEventListener('keydown', esc, true); clearTimeout(okTimer) })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Snippets" :style="maxed ? { width: '98vw', height: '96vh' } : undefined">
      <header>
        <h2>Snippets</h2>
        <input v-model="q" placeholder="Buscar por nombre, prefijo o SQL…" />
        <button class="ghost" title="Importa snippets desde un archivo .json" @click="importFile">Importar</button>
        <button class="ghost" :disabled="!snippets.length" title="Guarda todos los snippets y variables en un archivo .json" @click="exportFile">Exportar</button>
        <button :class="showVars ? 'primary' : 'ghost'" title="Variables propias: $NOMBRE en un snippet se cambia por su valor" @click="showVars = !showVars">Variables</button>
        <button class="ghost" :title="maxed ? 'Restaurar tamaño' : 'Maximizar'" @click="maxed = !maxed">{{ maxed ? '❐' : '□' }}</button>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div class="body">
        <div class="list">
          <button class="new" @click="fresh()">＋ Nuevo snippet</button>
          <div v-for="s in shown" :key="s.id" :class="['row', { on: s.id === sel }]" @click="pick(s)">
            <div><b>{{ s.name }}</b><code v-if="s.prefix">{{ s.prefix }}</code><code v-if="s.key" class="key" :title="s.run ? 'Atajo: inserta y ejecuta' : 'Atajo: inserta'">{{ s.key }}{{ s.run ? ' ▶' : '' }}</code></div>
            <small>{{ preview(s.sql) }}</small>
          </div>
          <div v-if="!shown.length" class="empty">{{ snippets.length ? 'Sin coincidencias' : 'Aún no hay snippets' }}</div>
        </div>
        <form v-if="showVars" class="form" @submit.prevent="saveVars">
          <label class="sqlbox">Variables <textarea v-model="varsText" spellcheck="false" placeholder="USUARIO = L.I. Eden Verdugo" /></label>
          <small>Una por línea: <code>NOMBRE = valor</code>. Úsalas en un snippet como <code>$NOMBRE</code>. Ya existen <code>$DATE</code> (aaaa-mm-dd) y <code>$TIME</code> (hh:mm).</small>
          <div v-if="varsErr" class="bad">{{ varsErr }}</div>
          <div class="acts"><span class="sp" /><span v-if="ok" class="ok">✓ {{ ok }}</span><button class="primary">Guardar variables</button></div>
        </form>
        <form v-else-if="sel" class="form" @submit.prevent="save">
          <div class="r2">
            <label class="grow">Nombre <input ref="nameInput" v-model="draft.name" placeholder="p. ej. Buscar duplicados" /></label>
            <label class="pfx">Prefijo <input v-model="draft.prefix" class="mono" placeholder="p. ej. dup" title="Escríbelo en el editor y pulsa Tab o Enter en la sugerencia para expandir el snippet" /></label>
          </div>
          <div class="r2 keyrow">
            <label class="pfx">Atajo
              <input class="mono" readonly :value="draft.key ?? ''" placeholder="clic y pulsa la combinación" title="Alt+tecla o Ctrl+Shift+tecla (tecla = letra, dígito o F1–F12). Retroceso lo borra. Funciona con el cursor en el editor." @keydown="onKeyField" />
            </label>
            <label class="chk"><input v-model="draft.run" type="checkbox" :disabled="!draft.key" /> Con el atajo: insertar, seleccionar lo insertado y ejecutarlo</label>
          </div>
          <div class="sqlbox"><span>SQL</span><SqlBox v-model="draft.sql" placeholder="SELECT * FROM $1" /></div>
          <small>
            <code>$1</code>, <code>$2</code>… son marcadores (Tab salta entre ellos); <code>${1:valor}</code> trae un valor por defecto; <code>$DATE</code> es la fecha de hoy (aaaa-mm-dd), <code>$TIME</code> la hora (hh:mm); en «Variables» defines las tuyas, como <code>$USUARIO</code>.
            Al insertar con texto seleccionado en el editor, <code>$1</code> se llena con esa selección.
          </small>
          <div v-if="err" class="bad">{{ err }}</div>
          <div class="acts">
            <button type="button" class="danger ghost" :disabled="!draft.id" @click="remove">Eliminar</button>
            <span class="sp" />
            <span v-if="ok" class="ok">✓ {{ ok }}</span>
            <button type="button" :disabled="!draft.sql.trim()" title="Abre el SQL en una pestaña nueva (los marcadores quedan con su valor por defecto)" @click="emit('open', draft.name || 'Snippet', draft.sql)">Abrir en pestaña</button>
            <button type="button" :disabled="!draft.sql.trim()" title="Inserta el SQL en el editor, donde está el cursor" @click="emit('insert', draft.sql)">Insertar en el cursor</button>
            <button class="primary">Guardar</button>
          </div>
        </form>
        <div v-else class="none"><span v-if="ok" class="ok">✓ {{ ok }}</span><span v-else>Elige un snippet o crea uno nuevo.</span></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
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
.sqlbox { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
textarea { flex: 1; min-height: 0; resize: none; padding: 8px; }
.bad { color: var(--bad-fg); }
.ok { color: var(--ok-fg); font-size: 13px; }
.acts { display: flex; align-items: center; gap: 8px; }
.sp { flex: 1; }
.keyrow { align-items: flex-end; }
.keyrow .chk { flex-direction: row; align-items: center; gap: 8px; padding-bottom: 6px; }
.keyrow .chk input { width: auto; }
.row code.key { color: var(--accent); }
</style>
