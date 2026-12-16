<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { MenuItem } from './menu'

// Menú contextual con submenús. El raíz se coloca en (x, y) dentro de la ventana; los submenús se abren a la
// derecha del ítem, o a la izquierda si no caben. Usa su propio nombre para anidarse.
const props = defineProps<{ items: MenuItem[]; x?: number; y?: number }>()
const emit = defineEmits<{ close: [] }>()

const el = ref<HTMLElement>()
const open = ref(-1)
const flip = ref(false)
const shift = ref({ left: props.x ?? 0, top: props.y ?? 0 })
const root = props.x !== undefined
const subTop = ref(-5) // desplazamiento vertical de un submenú para que no se salga por abajo ni por arriba

// el raíz se cierra con Esc o con un clic fuera (en fase de captura: otros elementos pueden detener el evento)
const onDown = (e: MouseEvent) => { if (!el.value?.contains(e.target as Node)) emit('close') }
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') emit('close') }
if (root) {
  window.addEventListener('mousedown', onDown, true)
  window.addEventListener('keydown', onKey, true)
}
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onDown, true)
  window.removeEventListener('keydown', onKey, true)
})

onMounted(async () => {
  await nextTick()
  const r = el.value?.getBoundingClientRect()
  if (!r) return
  if (root) {
    shift.value = {
      left: Math.max(4, Math.min(props.x!, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(props.y!, window.innerHeight - r.height - 4)),
    }
  } else {
    if (r.right > window.innerWidth - 4) flip.value = true
    if (r.bottom > window.innerHeight - 4) subTop.value = Math.max(-5 - r.top + 4, -5 + window.innerHeight - 4 - r.bottom) // sube lo necesario, sin pasarse del borde superior
  }
})

function pick(it: MenuItem) {
  if (it.disabled || it.children) return
  it.action?.()
  emit('close')
}
</script>

<template>
  <div
    ref="el"
    :class="['menu', { sub: !root, flip }]"
    :style="root ? { left: shift.left + 'px', top: shift.top + 'px' } : { top: subTop + 'px' }"
    @mousedown.stop
    @contextmenu.prevent.stop
  >
    <template v-for="(it, i) in items" :key="i">
      <hr v-if="it.sep" />
      <div v-else :class="['mi', { dis: it.disabled, on: open === i }]" @mouseenter="open = i" @click="pick(it)">
        <span>{{ it.label }}</span>
        <kbd v-if="it.hint">{{ it.hint }}</kbd>
        <span v-if="it.children" class="arrow">▸</span>
        <ContextMenu v-if="it.children && open === i" :items="it.children" @close="emit('close')" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.menu { position: fixed; z-index: 50; min-width: 230px; padding: 4px 0; background: var(--panel2); border: 1px solid var(--border); border-radius: 6px; box-shadow: 0 4px 16px #000a; font: 13px 'Segoe UI', sans-serif; line-height: 1.4; user-select: none; }
.menu.sub { position: absolute; left: 100%; top: -5px; margin-left: 2px; }
.menu.sub.flip { left: auto; right: 100%; margin: 0 2px 0 0; }
.mi { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 4px 16px; cursor: pointer; }
.mi.on, .mi:hover { background: var(--accent-bg); }
.mi.dis { opacity: 0.45; cursor: default; }
.mi kbd { color: var(--muted); font: inherit; }
.arrow { color: var(--muted); }
hr { margin: 4px 0; border: 0; border-top: 1px solid var(--border); }
</style>
