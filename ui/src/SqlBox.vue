<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { monaco } from './monaco'
import { monacoTheme } from './themes'

// Editor Monaco con v-model (SQL con resaltado). Sin sugerencias automáticas: los proveedores del editor principal usan el catálogo de la pestaña activa.
const model = defineModel<string>({ required: true })
const props = defineProps<{ placeholder?: string; readonly?: boolean }>()
const box = ref<HTMLElement>()
let ed: monaco.editor.IStandaloneCodeEditor | undefined

onMounted(() => {
  ed = monaco.editor.create(box.value!, {
    value: model.value, language: 'sql', theme: monacoTheme(), automaticLayout: true, minimap: { enabled: false },
    fontSize: 13, fontFamily: "'Cascadia Code', Consolas, monospace", scrollBeyondLastLine: false, padding: { top: 6 },
    quickSuggestions: false, suggestOnTriggerCharacters: false, wordBasedSuggestions: 'off', placeholder: props.placeholder, readOnly: props.readonly, domReadOnly: props.readonly,
  })
  ed.onDidChangeModelContent(() => { if (ed!.getValue() !== model.value) model.value = ed!.getValue() })
})
watch(model, v => { if (ed && ed.getValue() !== v) ed.setValue(v) })
onUnmounted(() => ed?.dispose())
defineExpose({ focus: () => ed?.focus() })
</script>

<template><div ref="box" class="box" /></template>

<style scoped>
.box { flex: 1; min-height: 0; border: 1px solid var(--border); border-radius: 5px; overflow: hidden; }
</style>
