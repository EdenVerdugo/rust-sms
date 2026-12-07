<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { nameFromFile, validate, type BinVar } from './binvars'
import { fileStamps, openFile, pickAnyFile } from './files'
import { humanSize } from './binary'

// Variables binarias: un archivo con nombre, para usarlo como @Nombre en un INSERT/UPDATE de una columna varbinary/image.
const props = defineProps<{ vars: BinVar[] }>()
const emit = defineEmits<{ close: []; save: [list: BinVar[]]; insert: [name: string] }>()

const BIG = 5 * 1024 * 1024 // el archivo viaja como texto hexadecimal (el doble) dentro de la consulta
const sizes = ref<Record<string, number | null>>({}) // por ruta; null = el archivo ya no existe
async function refreshSizes() {
  const paths = props.vars.map(v => v.path)
  try { sizes.value = Object.fromEntries((await fileStamps(paths)).map((s, i) => [paths[i], s ? s.size : null])) } catch { /* fuera de Tauri */ }
}
onMounted(refreshSizes)
watch(() => props.vars, refreshSizes)

const form = ref<{ name: string; path: string; isNew: boolean } | null>(null)
const err = ref('')
const ok = ref('')
let okTimer = 0
function flash(m: string) { ok.value = m; clearTimeout(okTimer); okTimer = window.setTimeout(() => { ok.value = '' }, 2500) }

async function pick(): Promise<string | null> {
  try { return await pickAnyFile() } catch (e) { err.value = String(e); return null }
}
async function addNew() {
  const path = await pick()
  if (path) { form.value = { name: nameFromFile(path), path, isNew: true }; err.value = '' }
}
async function replaceFile(v: BinVar) {
  const path = await pick()
  if (path) { form.value = { name: v.name, path, isNew: false }; err.value = '' }
}
async function saveForm() {
  const f = form.value
  if (!f) return
  const v = { name: f.name.trim(), path: f.path }
  const bad = validate(props.vars, v, f.isNew)
  if (bad) { err.value = bad; return }
  emit('save', f.isNew ? [...props.vars, v] : props.vars.map(x => (x.name === v.name ? v : x)))
  form.value = null
  err.value = ''
  flash(f.isNew ? `@${v.name} guardada` : `Archivo de @${v.name} reemplazado`)
}
function open(v: BinVar) { openFile(v.path).catch(e => { err.value = `No se pudo abrir el archivo: ${e}` }) }
function remove(v: BinVar) {
  emit('save', props.vars.filter(x => x.name !== v.name))
  flash(`@${v.name} eliminada`)
}
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p
const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (form.value) form.value = null; else emit('close') } }
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => { window.removeEventListener('keydown', esc); clearTimeout(okTimer) })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dlg" role="dialog" aria-label="Variables binarias">
      <header>
        <h2>Variables binarias</h2>
        <span class="sp" />
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>
      <div class="body">
        <small>
          Adjunta un archivo (imagen, PDF…), dale un nombre y úsalo como <code>@Nombre</code> en un INSERT o UPDATE de una columna varbinary/image:
          al ejecutar se antepone el <code>DECLARE @Nombre varbinary(max) = 0x…</code> con el contenido del archivo (a cada lote, si usas GO).
          Se guarda la ruta, no una copia: se lee del disco al ejecutar.
        </small>
        <div class="bar">
          <button @click="addNew">＋ Nueva variable</button>
          <span v-if="ok" class="ok">✓ {{ ok }}</span>
        </div>

        <form v-if="form" class="edit" @submit.prevent="saveForm">
          <label>Nombre <input v-model="form.name" class="mono" :disabled="!form.isNew" placeholder="p. ej. FOTO" autofocus /></label>
          <div class="path" :title="form.path">{{ baseName(form.path) }}</div>
          <div v-if="err" class="bad">{{ err }}</div>
          <div class="acts"><button type="button" class="ghost" @click="form = null; err = ''">Cancelar</button><button class="primary">Guardar</button></div>
        </form>
        <div v-else-if="err" class="bad">{{ err }}</div>

        <div v-if="vars.length" class="list">
          <div v-for="v in vars" :key="v.name" class="row">
            <code class="nm">@{{ v.name }}</code>
            <span class="file" :title="v.path">{{ baseName(v.path) }}</span>
            <span v-if="sizes[v.path] === null" class="bad" title="No se encontró el archivo: cámbialo o la consulta fallará">no existe</span>
            <span v-else-if="sizes[v.path] !== undefined" :class="['sz', { warn: sizes[v.path]! > BIG }]" :title="sizes[v.path]! > BIG ? 'Archivo grande: la consulta pesa el doble en texto y puede tardar' : ''">{{ humanSize(sizes[v.path]!) }}</span>
            <button class="ghost" title="Abrir el archivo con el programa del sistema" @click="open(v)">Abrir</button>
            <button class="ghost" title="Insertar @Nombre en el editor" @click="emit('insert', v.name)">Insertar</button>
            <button class="ghost" title="Usar otro archivo" @click="replaceFile(v)">Cambiar archivo</button>
            <button class="ghost danger" title="Eliminar la variable (no borra el archivo)" @click="remove(v)">Eliminar</button>
          </div>
        </div>
        <div v-else class="none">Aún no hay variables.</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(720px, 94vw); max-height: 88vh; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
.sp { flex: 1; }
.body { display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; overflow: auto; }
small { color: var(--muted); line-height: 1.5; }
.bar { display: flex; align-items: center; gap: 12px; }
.ok { color: var(--ok-fg); font-size: 13px; }
.bad { color: var(--bad-fg); font-size: 13px; }
.edit { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.mono { font: 13px Consolas, monospace; }
.path { color: var(--muted); font-size: 12px; word-break: break-all; }
.acts { display: flex; justify-content: flex-end; gap: 8px; }
.list { border: 1px solid var(--border); border-radius: 8px; }
.row { display: flex; align-items: center; gap: 10px; padding: 6px 10px; border-bottom: 1px solid var(--border); }
.row:last-child { border-bottom: 0; }
.nm { flex: 0 0 auto; }
.file { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; color: var(--muted); }
.sz { font-size: 12px; color: var(--muted); white-space: nowrap; }
.sz.warn { color: var(--warn-fg); }
.none { padding: 16px; color: var(--muted); text-align: center; }
</style>
