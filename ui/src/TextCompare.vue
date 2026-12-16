<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { monaco } from './monaco'
import { monacoTheme } from './themes'

// Diferencias entre dos textos (pestañas abiertas o la selección del editor) con el diff de Monaco.
export interface Source { label: string; text: string }
const props = defineProps<{ sources: Source[]; left: number; right: number }>()
const emit = defineEmits<{ close: [] }>()

const l = ref(props.left)
const r = ref(props.right)
const inline = ref(false)
const ignoreWs = ref(false)
const box = ref<HTMLElement>()
let ed: monaco.editor.IStandaloneDiffEditor
let a: monaco.editor.ITextModel
let b: monaco.editor.ITextModel
const same = computed(() => props.sources[l.value]?.text === props.sources[r.value]?.text)

onMounted(() => {
  a = monaco.editor.createModel(props.sources[l.value].text, 'sql')
  b = monaco.editor.createModel(props.sources[r.value].text, 'sql')
  ed = monaco.editor.createDiffEditor(box.value!, {
    theme: monacoTheme(), automaticLayout: true, minimap: { enabled: false }, fontSize: 13, fontFamily: "'Cascadia Code', Consolas, monospace",
    readOnly: true, originalEditable: false, renderSideBySide: true, scrollBeyondLastLine: false, ignoreTrimWhitespace: false,
  })
  ed.setModel({ original: a, modified: b })
})
watch(l, i => a.setValue(props.sources[i].text))
watch(r, i => b.setValue(props.sources[i].text))
watch(inline, v => ed.updateOptions({ renderSideBySide: !v }))
watch(ignoreWs, v => ed.updateOptions({ ignoreTrimWhitespace: v }))
function swap() { [l.value, r.value] = [r.value, l.value] }
function next() { ed.goToDiff('next') }
function prev() { ed.goToDiff('previous') }

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => window.addEventListener('keydown', esc, true))
onUnmounted(() => { window.removeEventListener('keydown', esc, true); ed?.dispose(); a?.dispose(); b?.dispose() })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Comparar texto">
      <header>
        <h2>Comparar texto</h2>
        <select v-model="l"><option v-for="(s, i) in sources" :key="i" :value="i">{{ s.label }}</option></select>
        <button class="ghost" title="Intercambiar lados" @click="swap">⇄</button>
        <select v-model="r"><option v-for="(s, i) in sources" :key="i" :value="i">{{ s.label }}</option></select>
        <span class="sp" />
        <span v-if="same" class="same">Idénticos</span>
        <button class="ghost" title="Diferencia anterior" @click="prev">↑</button>
        <button class="ghost" title="Diferencia siguiente" @click="next">↓</button>
        <label><input type="checkbox" v-model="ignoreWs" /> Ignorar espacios al final</label>
        <label><input type="checkbox" v-model="inline" /> En línea</label>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div ref="box" class="box" />
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: 96vw; height: 92vh; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0 8px 0 0; font-size: 15px; }
select { max-width: 260px; }
label { display: flex; align-items: center; gap: 4px; font-size: 12px; white-space: nowrap; }
.sp { flex: 1; }
.same { color: var(--muted, #888); font-size: 12px; }
.box { flex: 1; min-height: 0; margin: 10px 14px 14px; border: 1px solid var(--border); border-radius: 5px; overflow: hidden; }
</style>
