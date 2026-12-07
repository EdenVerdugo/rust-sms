<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { headBytes, hexDump, hexToBytes, humanSize, sniff, UNKNOWN } from './binary'
import { saveBinary } from './export'
import { prettyJson, prettyXml } from './pretty'
import { openTiff } from './tiff'

// Visor de un valor de celda: texto completo (con formato para JSON/XML), imagen o PDF desde un binario,
// volcado hexadecimal de cualquier binario, o una imagen por URL.
const props = defineProps<{
  title: string
  value: string
  kind: 'text' | 'json' | 'xml' | 'binary' | 'image-url'
}>()
const emit = defineEmits<{ close: []; notify: [message: string] }>()

const isBinary = props.kind === 'binary'
const bytes = isBinary ? hexToBytes(props.value) : null
const type = bytes ? sniff(headBytes(props.value)) : UNKNOWN
const size = bytes ? humanSize(bytes.length) : ''

// TIFF: el WebView no lo muestra; se decodifica con utif a PNG, página por página
let tiff: ReturnType<typeof openTiff> | null = null
let tiffError = ''
if (isBinary && type.kind === 'tiff') {
  try { tiff = openTiff(bytes!) } catch (e) { tiffError = `No se pudo leer el TIFF (${e instanceof Error ? e.message : e}). Guárdalo para abrirlo con otro programa.` }
}
const tiffUrl = ref('')
const tiffBusy = ref(false)
const note = ref(tiffError) // aviso bajo la barra (error de decodificación)
const page = ref(0)
const pages = tiff?.pages ?? 0

// pestañas: vista previa (imagen/PDF/URL/TIFF) o contenido crudo (texto/hex)
const showsImage = props.kind === 'image-url' || (isBinary && (type.kind === 'image' || type.kind === 'tiff'))
const canPreview = props.kind === 'image-url' || (isBinary && (type.kind === 'image' || type.kind === 'pdf' || tiff !== null))
const tab = ref<'preview' | 'raw'>(canPreview ? 'preview' : 'raw')

async function renderPage() {
  if (!tiff) return
  tiffBusy.value = true
  note.value = ''
  await nextTick()
  await new Promise(r => setTimeout(r, 0)) // deja pintar "Decodificando…" antes de bloquear con la decodificación
  try {
    const p = tiff.page(page.value)
    const canvas = document.createElement('canvas')
    canvas.width = p.width
    canvas.height = p.height
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(p.rgba), p.width, p.height), 0, 0)
    const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/png'))
    if (!blob) throw new Error('no se pudo generar la imagen')
    if (tiffUrl.value) URL.revokeObjectURL(tiffUrl.value)
    tiffUrl.value = URL.createObjectURL(blob)
  } catch (e) {
    note.value = `No se pudo decodificar esta página del TIFF (${e instanceof Error ? e.message : e}); puede usar una compresión no soportada. Guárdalo para abrirlo con otro programa.`
    tab.value = 'raw'
  } finally {
    tiffBusy.value = false
  }
}
onMounted(renderPage)
watch(page, renderPage)

// el blob se crea una vez y se libera al cerrar (el del TIFF se regenera por página)
const blobUrl = canPreview && bytes && !tiff ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: type.mime })) : null
onUnmounted(() => { if (blobUrl) URL.revokeObjectURL(blobUrl); if (tiffUrl.value) URL.revokeObjectURL(tiffUrl.value) })
const src = computed(() => (props.kind === 'image-url' ? props.value : tiff ? tiffUrl.value : blobUrl ?? ''))

// texto: con formato para JSON/XML si es válido; si no, tal cual
const pretty = ref(props.kind === 'json' || props.kind === 'xml')
const text = computed(() => {
  if (isBinary) return hexDump(bytes!)
  if (pretty.value) {
    try { return props.kind === 'json' ? prettyJson(props.value) : props.kind === 'xml' ? prettyXml(props.value) : props.value } catch { return props.value }
  }
  return props.value
})
const wrap = ref(true)

// imagen: ajustada a la ventana o a escala; Ctrl + rueda cambia el zoom
const fit = ref(true)
const zoom = ref(1)
const dims = ref('')
const imgStyle = computed(() => (fit.value ? undefined : { width: `${(natural.value.w || 1) * zoom.value}px`, maxWidth: 'none', maxHeight: 'none' }))
const natural = ref({ w: 0, h: 0 })
function onLoad(e: Event) {
  const i = e.target as HTMLImageElement
  natural.value = { w: i.naturalWidth, h: i.naturalHeight }
  dims.value = `${i.naturalWidth} × ${i.naturalHeight} px`
}
function setZoom(z: number) { fit.value = false; zoom.value = Math.min(16, Math.max(0.05, z)) }
function wheel(e: WheelEvent) {
  if (!e.ctrlKey || tab.value !== 'preview' || type.kind === 'pdf') return
  e.preventDefault()
  setZoom(zoom.value * (e.deltaY < 0 ? 1.15 : 1 / 1.15))
}

async function copy() {
  try { await navigator.clipboard.writeText(isBinary ? props.value : text.value); emit('notify', 'Valor copiado') } catch { emit('notify', 'No se pudo copiar') }
}
async function saveFile() {
  try {
    const p = await saveBinary(props.value, 'archivo', type.ext)
    if (p) emit('notify', `Guardado en ${p}`)
  } catch (e) {
    emit('notify', `No se pudo guardar: ${e}`)
  }
}

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dialog" role="dialog" :aria-label="title" @wheel="wheel">
      <header>
        <div class="ttl">
          <b>{{ title }}</b>
          <small v-if="isBinary">{{ size }} · {{ type.label }}<template v-if="dims"> · {{ dims }}</template></small>
          <small v-else-if="kind === 'image-url'">Imagen por URL<template v-if="dims"> · {{ dims }}</template></small>
          <small v-else>{{ value.length.toLocaleString() }} caracteres</small>
        </div>
        <button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button>
      </header>

      <div class="bar">
        <template v-if="canPreview">
          <button :class="['ghost', { on: tab === 'preview' }]" @click="tab = 'preview'">Vista previa</button>
          <button :class="['ghost', { on: tab === 'raw' }]" @click="tab = 'raw'">{{ isBinary ? 'Hexadecimal' : 'Origen' }}</button>
          <span class="sep" />
        </template>
        <template v-if="tab === 'preview' && pages > 1">
          <button class="ghost" title="Página anterior" :disabled="page === 0 || tiffBusy" @click="page--">◂</button>
          <span class="zoom">Página {{ page + 1 }} de {{ pages }}</span>
          <button class="ghost" title="Página siguiente" :disabled="page >= pages - 1 || tiffBusy" @click="page++">▸</button>
          <span class="sep" />
        </template>
        <template v-if="tab === 'preview' && showsImage">
          <button class="ghost" title="Alejar" @click="setZoom(zoom / 1.25)">−</button>
          <span class="zoom">{{ fit ? 'Ajustar' : Math.round(zoom * 100) + '%' }}</span>
          <button class="ghost" title="Acercar" @click="setZoom(zoom * 1.25)">+</button>
          <button class="ghost" :class="{ on: fit }" @click="fit = true">Ajustar</button>
          <button class="ghost" @click="setZoom(1)">100%</button>
        </template>
        <template v-if="tab === 'raw' && !isBinary">
          <button v-if="kind === 'json' || kind === 'xml'" :class="['ghost', { on: pretty }]" @click="pretty = !pretty">Formatear</button>
          <button :class="['ghost', { on: wrap }]" @click="wrap = !wrap">Ajustar líneas</button>
        </template>
        <span class="sp" />
        <button v-if="isBinary" class="ghost" @click="saveFile">Guardar como archivo…</button>
        <button class="ghost" @click="copy">{{ isBinary ? 'Copiar hex' : 'Copiar' }}</button>
      </div>

      <div v-if="note" class="note">{{ note }}</div>
      <div class="body">
        <div v-if="tab === 'preview'" class="preview" :class="{ pdf: type.kind === 'pdf' }">
          <iframe v-if="type.kind === 'pdf'" :src="src" title="Vista previa del PDF" />
          <div v-else-if="tiffBusy" class="busy">Decodificando TIFF…</div>
          <img v-else-if="src" :src="src" :style="imgStyle" :class="{ fit }" alt="Vista previa" @load="onLoad" @error="emit('notify', 'No se pudo cargar la imagen')" />
        </div>
        <pre v-else :class="{ wrap }">{{ isBinary && !bytes!.length ? '(binario vacío)' : text }}</pre>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; width: min(960px, 94vw); height: min(720px, 90vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; overflow: hidden; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--border); }
.ttl { display: flex; flex-direction: column; min-width: 0; }
.ttl b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ttl small { color: var(--muted); }
.bar { display: flex; align-items: center; gap: 4px; padding: 6px 10px; background: var(--panel2); border-bottom: 1px solid var(--border); }
.bar .on { background: var(--accent-bg); }
.sep { width: 1px; height: 18px; margin: 0 6px; background: var(--border); }
.sp { flex: 1; }
.zoom { min-width: 56px; text-align: center; color: var(--muted); font-size: 12px; }
.note { padding: 8px 14px; background: var(--warn-bg); color: var(--warn-fg); font-size: 12px; line-height: 1.5; }
.busy { color: var(--muted); }
.body { flex: 1; min-height: 0; overflow: auto; background: var(--bg); }
.preview { display: grid; place-items: center; min-height: 100%; padding: 12px; background-color: var(--bg); background-image: linear-gradient(45deg, var(--panel) 25%, transparent 25%, transparent 75%, var(--panel) 75%), linear-gradient(45deg, var(--panel) 25%, transparent 25%, transparent 75%, var(--panel) 75%); background-size: 16px 16px; background-position: 0 0, 8px 8px; }
.preview.pdf { display: block; padding: 0; height: 100%; background: none; }
.preview iframe { width: 100%; height: 100%; border: 0; background: #fff; }
.preview img { display: block; image-rendering: auto; }
.preview img.fit { max-width: 100%; max-height: calc(100% - 4px); object-fit: contain; }
pre { margin: 0; padding: 12px 14px; font: 12.5px/1.55 Consolas, monospace; white-space: pre; user-select: text; }
pre.wrap { white-space: pre-wrap; word-break: break-word; }
</style>
