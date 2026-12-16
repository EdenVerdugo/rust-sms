<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { Note } from './files'

// Bloc de notas lateral: varias notas con búsqueda; también lista (y abre) las notas de las pestañas.
const props = defineProps<{ notes: Note[]; tabNotes: { id: string; title: string; note: string }[]; selection: () => string; confirm: (title: string, message: string) => Promise<boolean> }>()
const emit = defineEmits<{ 'update:notes': [Note[]]; insert: [text: string]; openTab: [id: string]; close: [] }>()

// texto enriquecido: HTML de contenteditable (negrita, cursiva, listas, código). Las notas antiguas son texto plano.
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
const htmlOf = (n: Note) => (n.rich ? n.text : esc(n.text))
/** Texto plano de una nota (para buscar, titular e insertar en el editor). */
const plain = (n: Note) =>
  n.rich ? (new DOMParser().parseFromString(n.text.replace(/<br\s*\/?>|<\/(div|p|li|pre)>/gi, '\n'), 'text/html').body.textContent ?? '').trim() : n.text
const area = ref<HTMLElement>()
const fmt = (cmd: string, arg?: string) => { document.execCommand(cmd, false, arg); area.value?.focus(); onInput() }
const onPaste = (e: ClipboardEvent) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? '') } // pega sin formato ajeno
const onInput = () => area.value && edit(area.value.innerHTML)
const show = () => nextTick(() => { if (area.value && cur.value) area.value.innerHTML = htmlOf(cur.value) })

const sel = ref<string | null>(props.notes[0]?.id ?? null)
const q = ref('')
const cur = computed(() => props.notes.find(n => n.id === sel.value))
const has = (s: string) => s.toLowerCase().includes(q.value.trim().toLowerCase())
const shown = computed(() => props.notes.filter(n => has(plain(n))))
const tabHits = computed(() => props.tabNotes.filter(t => has(t.note) || has(t.title)))
const title = (t: string) => t.split('\n').find(l => l.trim())?.trim().slice(0, 60) || '(vacía)'
watch(() => cur.value?.id, show) // al cambiar de nota se carga su HTML; al escribir no (se perdería el cursor)
onMounted(show)

function add(text = '') {
  const n: Note = { id: crypto.randomUUID(), text: esc(text), rich: true }
  emit('update:notes', [n, ...props.notes])
  sel.value = n.id
  q.value = ''
}
function edit(text: string) { emit('update:notes', props.notes.map(n => (n.id === sel.value ? { ...n, text, rich: true } : n))) }
async function del(id: string) {
  const note = props.notes.find(n => n.id === id)
  if (note && plain(note) && !(await props.confirm('Eliminar nota', `Se elimina «${title(plain(note))}». No se puede deshacer.`))) return
  const i = props.notes.findIndex(n => n.id === id)
  const rest = props.notes.filter(n => n.id !== id)
  emit('update:notes', rest)
  if (sel.value === id) sel.value = rest[Math.min(i, rest.length - 1)]?.id ?? null
}
function fromSelection() {
  const s = props.selection()
  if (s) add(s)
}
const asComment = (t: string) => t.split('\n').map(l => '-- ' + l).join('\n')
</script>

<template>
  <div class="notes">
    <header>
      <b>Notas</b>
      <span class="sp" />
      <button class="ghost" title="Nueva nota" @click="add()">＋</button>
      <button class="ghost" title="Nueva nota con el texto seleccionado del editor" @click="fromSelection">⤓ Selección</button>
      <button class="ghost" title="Cerrar" @click="emit('close')">×</button>
    </header>
    <input v-model="q" placeholder="Buscar en notas y pestañas…" />
    <div class="list">
      <div v-for="n in shown" :key="n.id" :class="['it', { on: n.id === sel }]" @click="sel = n.id"><span class="t">{{ title(plain(n)) }}</span><span class="x" title="Eliminar nota" @click.stop="del(n.id)">×</span></div>
      <template v-if="tabHits.length">
        <div class="grp">En pestañas</div>
        <div v-for="t in tabHits" :key="t.id" class="it tab" :title="t.note" @click="emit('openTab', t.id)">📝 {{ t.title }}: {{ title(t.note) }}</div>
      </template>
      <div v-if="!shown.length && !tabHits.length" class="empty">{{ q ? 'Sin resultados' : 'Sin notas. Crea una con ＋' }}</div>
    </div>
    <template v-if="cur">
      <div class="bar" @mousedown.prevent>
        <button class="ghost" title="Negrita (Ctrl+B)" @click="fmt('bold')"><b>B</b></button>
        <button class="ghost" title="Cursiva (Ctrl+I)" @click="fmt('italic')"><i>I</i></button>
        <button class="ghost" title="Subrayado (Ctrl+U)" @click="fmt('underline')"><u>U</u></button>
        <button class="ghost" title="Tachado" @click="fmt('strikeThrough')"><s>S</s></button>
        <button class="ghost" title="Lista con viñetas" @click="fmt('insertUnorderedList')">•≡</button>
        <button class="ghost" title="Lista numerada" @click="fmt('insertOrderedList')">1≡</button>
        <button class="ghost" title="Bloque de código" @click="fmt('formatBlock', 'pre')">&lt;/&gt;</button>
        <button class="ghost" title="Quitar formato" @click="fmt('removeFormat')">⌫</button>
      </div>
      <div ref="area" class="rich" contenteditable="true" spellcheck="false" data-ph="Escribe aquí…" @input="onInput" @paste="onPaste" />
      <footer>
        <button class="ghost" title="Eliminar esta nota" @click="del(cur.id)">🗑 Eliminar</button>
        <span class="sp" />
        <button title="Insertar la nota en el editor como comentario SQL" :disabled="!plain(cur)" @click="emit('insert', asComment(plain(cur)))">Insertar como comentario</button>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.notes { display: flex; flex: none; flex-direction: column; gap: 6px; padding: 8px; box-sizing: border-box; background: var(--panel); border-left: 1px solid var(--border); }
header, footer { display: flex; align-items: center; gap: 4px; }
.sp { flex: 1; }
input { width: 100%; box-sizing: border-box; }
.list { flex: none; height: 140px; min-height: 40px; resize: vertical; overflow: auto; border: 1px solid var(--border); border-radius: 4px; }
.it { display: flex; align-items: center; gap: 6px; padding: 4px 8px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.x { color: var(--muted); visibility: hidden; }
.it:hover .x { visibility: visible; }
.x:hover { color: var(--text); }
.it:hover { background: var(--hover); }
.it.on { background: var(--accent-bg); }
.grp { padding: 4px 8px; color: var(--muted); font-size: 11px; text-transform: uppercase; }
.empty { padding: 8px; color: var(--muted); }
input { font: inherit; }
.bar { display: flex; gap: 2px; }
.bar button { min-width: 26px; padding: 2px 6px; }
.rich { flex: 1; min-height: 120px; overflow: auto; padding: 8px 10px; box-sizing: border-box; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 4px; font: 14px/1.5 'Segoe UI', sans-serif; outline: none; white-space: pre-wrap; word-break: break-word; }
.rich:focus { border-color: var(--accent); }
.rich:empty::before { content: attr(data-ph); color: var(--muted); }
.rich :deep(pre) { margin: 4px 0; padding: 6px 8px; background: var(--panel2); border-radius: 4px; font: 13px Consolas, monospace; }
.rich :deep(ul), .rich :deep(ol) { margin: 4px 0; padding-left: 22px; white-space: normal; }
</style>
