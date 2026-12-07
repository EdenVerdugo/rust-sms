<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { listProfiles, type Profile } from './api'

// Elegir una conexión guardada para agregarla como servidor del explorador y de las pestañas.
const props = defineProps<{ exclude: string[] }>() // los que ya están agregados
const emit = defineEmits<{ close: []; pick: [p: Profile] }>()

const list = ref<Profile[]>([])
const err = ref('')
const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(async () => {
  window.addEventListener('keydown', esc)
  try { list.value = (await listProfiles()).profiles.filter(p => !props.exclude.includes(p.id)) } catch (e) { err.value = String(e) }
})
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dialog" role="dialog" aria-label="Agregar servidor">
      <h2>Agregar servidor</h2>
      <small>Elige una conexión guardada. Aparece en el explorador y se puede elegir en cada pestaña. Las conexiones nuevas se crean desde «Cambiar conexión».</small>
      <div v-if="err" class="bad">{{ err }}</div>
      <div class="list">
        <button v-for="p in list" :key="p.id" class="item" @click="emit('pick', p)">
          <i class="dot" :style="p.color ? { background: p.color } : undefined" /><b>{{ p.name }}</b>
          <small>{{ p.host }},{{ p.port }}</small>
        </button>
        <div v-if="!list.length && !err" class="empty">No hay más conexiones guardadas</div>
      </div>
      <footer><button @click="emit('close')">Cancelar</button></footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; gap: 10px; width: min(460px, 92vw); max-height: 80vh; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0; font-size: 16px; }
small { color: var(--muted); line-height: 1.5; }
.bad { color: var(--bad-fg); }
.list { display: flex; flex-direction: column; gap: 4px; min-height: 0; overflow: auto; }
.item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 10px; text-align: left; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; }
.item:hover { border-color: var(--accent); }
.item small { margin-left: auto; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); }
.empty { padding: 12px; color: var(--muted); text-align: center; }
footer { display: flex; justify-content: flex-end; }
</style>
