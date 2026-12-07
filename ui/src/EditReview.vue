<script setup lang="ts">
// Revisión de los cambios editados en la grilla: el script que se va a ejecutar, en una transacción, antes de aplicarlo.
import { onMounted, onUnmounted } from 'vue'

const props = defineProps<{ script: string; updates: number; deletes: number; inserts: number; error: string; busy: boolean; where: string }>()
const emit = defineEmits<{ apply: []; cancel: [] }>()

const esc = (e: KeyboardEvent) => e.key === 'Escape' && !props.busy && emit('cancel')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="!busy && emit('cancel')">
    <div class="dlg" role="dialog" aria-label="Aplicar cambios">
      <h2>Aplicar cambios</h2>
      <p class="sum">
        <b v-if="inserts" class="ins">{{ inserts }} {{ inserts === 1 ? 'fila nueva' : 'filas nuevas' }}</b>
        <b v-if="updates">{{ updates }} {{ updates === 1 ? 'fila actualizada' : 'filas actualizadas' }}</b>
        <b v-if="deletes" class="del">{{ deletes }} {{ deletes === 1 ? 'fila eliminada' : 'filas eliminadas' }}</b>
        · en {{ where }}
      </p>
      <p class="note">Se ejecuta en una sola transacción. Cada sentencia debe afectar exactamente una fila; si alguna afecta otra cantidad (por ejemplo porque otro usuario cambió la fila), se revierte todo.</p>
      <pre>{{ script }}</pre>
      <div v-if="error" class="err">{{ error }}</div>
      <footer>
        <button :disabled="busy" @click="emit('cancel')">Cancelar</button>
        <button :class="deletes ? 'danger' : 'primary'" :disabled="busy" @click="emit('apply')">{{ busy ? 'Aplicando…' : 'Aplicar' }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 65; display: grid; place-items: center; background: var(--overlay); }
.dlg { display: flex; flex-direction: column; width: min(760px, 94vw); max-height: 86vh; padding: 16px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0 0 8px; font-size: 16px; }
.sum { margin: 0 0 4px; }
.sum b { margin-right: 10px; }
.sum .del { color: var(--danger); }
.sum .ins { color: var(--ok-fg); }
.note { margin: 0 0 10px; color: var(--muted); line-height: 1.45; }
pre { flex: 1; min-height: 80px; margin: 0; padding: 10px; overflow: auto; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); font: 12px/1.5 Consolas, monospace; white-space: pre-wrap; word-break: break-word; user-select: text; }
.err { margin-top: 10px; padding: 8px 10px; border-radius: 5px; background: var(--err-bg); color: var(--danger); white-space: pre-wrap; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
</style>
