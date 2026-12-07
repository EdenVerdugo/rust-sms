<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { DEFAULT_DATE_PATTERN, formatDate, formatNumber, type ColumnFormat } from './colformat'

const props = defineProps<{ column: string; suggested: 'number' | 'date' | null; current?: ColumnFormat }>()
const emit = defineEmits<{ apply: [fmt: ColumnFormat | null]; close: [] }>()

const kind = ref<'number' | 'date'>(props.current?.kind ?? props.suggested ?? 'number')
const thousands = ref(props.current?.kind === 'number' ? props.current.thousands : true)
const decimals = ref(props.current?.kind === 'number' && props.current.decimals !== null ? String(props.current.decimals) : '')
const pattern = ref(props.current?.kind === 'date' ? props.current.pattern : DEFAULT_DATE_PATTERN)

const numSample = computed(() => formatNumber(1234567.891, { thousands: thousands.value, decimals: decimals.value === '' ? null : Number(decimals.value) }))
const dateSample = computed(() => formatDate('2026-12-01 21:07:11', pattern.value))

function apply() {
  emit('apply', kind.value === 'number'
    ? { kind: 'number', thousands: thousands.value, decimals: decimals.value === '' ? null : Math.min(10, Math.max(0, Math.round(Number(decimals.value)))) }
    : { kind: 'date', pattern: pattern.value })
}

const esc = (e: KeyboardEvent) => e.key === 'Escape' && emit('close')
onMounted(() => window.addEventListener('keydown', esc))
onUnmounted(() => window.removeEventListener('keydown', esc))
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <form class="dialog" @submit.prevent="apply">
      <h2>Formato de columna: {{ column }}</h2>
      <div class="tabs">
        <button type="button" :class="{ on: kind === 'number' }" @click="kind = 'number'">Número</button>
        <button type="button" :class="{ on: kind === 'date' }" @click="kind = 'date'">Fecha</button>
      </div>

      <template v-if="kind === 'number'">
        <label class="check"><input v-model="thousands" type="checkbox" /> Separador de miles</label>
        <label>Decimales (vacío = sin cambios)<input v-model="decimals" type="number" min="0" max="10" placeholder="Ej. 2" /></label>
        <small>Ejemplo: {{ numSample }}</small>
      </template>
      <template v-else>
        <label>Patrón<input v-model="pattern" class="mono" /></label>
        <small>Tokens: YYYY, YY, MM, MMM, DD, HH (24 h), hh (12 h), mm, ss, A (AM/PM)</small>
        <small>Ejemplo: {{ dateSample }}</small>
      </template>

      <small>Solo cambia lo que se ve, se copia y se exporta; INSERT, UPDATE y DELETE usan el valor real.</small>
      <footer>
        <button type="button" class="ghost" :disabled="!current" @click="emit('apply', null)">Quitar formato</button>
        <span class="sp" />
        <button type="button" @click="emit('close')">Cancelar</button>
        <button class="primary">Aplicar</button>
      </footer>
    </form>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; gap: 12px; width: min(400px, 92vw); padding: 18px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0; font-size: 15px; word-break: break-all; }
.tabs { display: flex; gap: 6px; }
.tabs button { flex: 1; }
.tabs .on { background: var(--accent-bg); border-color: var(--accent); }
label { display: flex; flex-direction: column; gap: 4px; color: var(--muted); font-size: 12px; }
label input { color: var(--text); font-size: 13px; }
.check { flex-direction: row; align-items: center; gap: 8px; color: var(--text); font-size: 13px; }
.mono { font-family: Consolas, monospace; }
small { color: var(--muted); line-height: 1.5; }
footer { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.sp { flex: 1; }
</style>
