<script setup lang="ts">
import { onMounted, ref } from 'vue'

const props = defineProps<{ title: string; label: string; value: string; note?: string; ok?: string; secret?: boolean }>()
const emit = defineEmits<{ submit: [value: string]; cancel: [] }>()
const text = ref(props.value)
const input = ref<HTMLInputElement>()
onMounted(() => { input.value?.focus(); input.value?.select() })
</script>

<template>
  <div class="overlay" @mousedown.self="emit('cancel')">
    <div class="dialog" role="dialog" :aria-label="title" @keydown.esc="emit('cancel')">
      <h2>{{ title }}</h2>
      <label>{{ label }}</label>
      <input ref="input" v-model="text" :type="secret ? 'password' : 'text'" autocomplete="off" @keydown.enter="emit('submit', text.trim())" />
      <p v-if="note" class="note">{{ note }}</p>
      <footer>
        <button @click="emit('cancel')">Cancelar</button>
        <button class="primary" @click="emit('submit', text.trim())">{{ ok ?? 'Aplicar' }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: var(--overlay); }
.dialog { width: min(380px, 92vw); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0 0 12px; font-size: 16px; }
label { display: block; margin-bottom: 4px; color: var(--muted); }
input { display: block; width: 100%; }
.note { margin: 10px 0 0; color: var(--muted); line-height: 1.45; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
