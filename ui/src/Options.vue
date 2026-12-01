<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { resetSettings, settings } from './settings'

const emit = defineEmits<{ close: [] }>()

// valores fuera de rango se corrigen al escribir
const clamp = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
}
const onRows = (e: Event) => (settings.maxRows = clamp((e.target as HTMLInputElement).value, 0, 50_000_000, 200_000))
const onFont = (e: Event) => (settings.fontSize = clamp((e.target as HTMLInputElement).value, 10, 28, 14))

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <div class="dialog" role="dialog" aria-label="Opciones">
      <header><h2>Opciones</h2><button class="ghost" title="Cerrar (Esc)" @click="emit('close')">×</button></header>

      <section>
        <h3>Resultados</h3>
        <label>
          Máximo de filas por consulta
          <input type="number" min="0" step="10000" :value="settings.maxRows" @change="onRows" />
          <small>
            0 = sin límite. Al alcanzar el tope se deja de leer y se avisa en Mensajes; la conexión de esa pestaña se reinicia
            (se pierden variables y tablas temporales). Un tope alto consume memoria: cada millón de filas puede ocupar cientos de MB.
          </small>
        </label>
      </section>

      <section>
        <h3>Editor</h3>
        <label>
          Tamaño de fuente
          <input type="number" min="10" max="28" :value="settings.fontSize" @change="onFont" />
        </label>
      </section>

      <footer>
        <button class="ghost" @click="resetSettings">Restablecer valores</button>
        <span class="sp" />
        <button class="primary" @click="emit('close')">Listo</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: absolute; inset: 0; z-index: 30; display: grid; place-items: center; background: #0009; }
.dialog { width: min(520px, 92vw); max-height: 90vh; overflow: auto; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px 4px; }
h2 { margin: 0; font-size: 17px; }
h3 { margin: 0 0 8px; color: var(--muted); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
section { padding: 12px 18px; border-bottom: 1px solid var(--border); }
label { display: flex; flex-direction: column; gap: 6px; }
label input { width: 160px; }
small { color: var(--muted); line-height: 1.5; }
footer { display: flex; align-items: center; padding: 12px 18px; }
.sp { flex: 1; }
</style>
