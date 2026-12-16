<script setup lang="ts">
import { onMounted, ref } from 'vue'

const props = defineProps<{ title: string; value: string }>()
const emit = defineEmits<{ submit: [value: string]; cancel: [] }>()
const text = ref(props.value)
const area = ref<HTMLTextAreaElement>()
onMounted(() => area.value?.focus())
</script>

<template>
  <div class="overlay" @mousedown.self="emit('cancel')">
    <div class="dialog" role="dialog" :aria-label="title" @keydown.esc="emit('cancel')">
      <h2>{{ title }}</h2>
      <textarea ref="area" v-model="text" rows="10" placeholder="Escribe aquí tu nota…" @keydown.ctrl.enter="emit('submit', text)" />
      <footer>
        <button v-if="text" class="ghost" @click="emit('submit', '')">Borrar nota</button>
        <span class="sp" />
        <button @click="emit('cancel')">Cancelar</button>
        <button class="primary" title="Ctrl+Enter" @click="emit('submit', text)">Guardar</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: var(--overlay); }
.dialog { width: min(520px, 92vw); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0 0 12px; font-size: 16px; }
textarea { display: block; width: 100%; box-sizing: border-box; resize: vertical; font: inherit; }
footer { display: flex; gap: 8px; margin-top: 16px; }
.sp { flex: 1; }
</style>
