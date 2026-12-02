<script setup lang="ts">
// Estadísticas de E/S por tabla y tiempos (SET STATISTICS IO / TIME), con una barra proporcional a las lecturas lógicas.
import { computed } from 'vue'
import type { Stats } from './stats'

const props = defineProps<{ stats: Stats }>()
const n = (v: number) => v.toLocaleString('es')
const max = computed(() => Math.max(1, ...props.stats.io.map(r => r.logical + r.lobLogical)))
const pct = (v: number) => Math.max(1, Math.round((v / max.value) * 100))
const ms = (v: number) => `${n(v)} ms`
</script>

<template>
  <div class="stats">
    <div class="cards">
      <div v-if="stats.compile.count" class="card">
        <small>Análisis y compilación</small>
        <b>{{ ms(stats.compile.elapsed) }}</b>
        <span>CPU {{ ms(stats.compile.cpu) }}</span>
      </div>
      <div v-if="stats.exec.count" class="card">
        <small>Ejecución{{ stats.exec.count > 1 ? ` (${n(stats.exec.count)} instrucciones)` : '' }}</small>
        <b>{{ ms(stats.exec.elapsed) }}</b>
        <span>CPU {{ ms(stats.exec.cpu) }}</span>
      </div>
      <div v-if="stats.io.length" class="card">
        <small>Lecturas lógicas</small>
        <b>{{ n(stats.total.logical + stats.total.lobLogical) }}</b>
        <span>físicas {{ n(stats.total.physical + stats.total.lobPhysical) }} · {{ stats.io.length }} tablas</span>
      </div>
    </div>
    <table v-if="stats.io.length">
      <thead>
        <tr><th>Tabla</th><th class="r">Exámenes</th><th class="r">Lecturas lógicas</th><th class="r">Físicas</th><th class="r">Anticipadas</th><th class="r">LOB lógicas</th><th class="r">LOB físicas</th></tr>
      </thead>
      <tbody>
        <tr v-for="r in stats.io" :key="r.table">
          <td class="name">{{ r.table }}</td>
          <td class="r">{{ n(r.scans) }}</td>
          <td class="r bar"><i :style="{ width: pct(r.logical + r.lobLogical) + '%' }" /><span>{{ n(r.logical) }}</span></td>
          <td class="r">{{ n(r.physical) }}</td>
          <td class="r">{{ n(r.readAhead) }}</td>
          <td class="r">{{ n(r.lobLogical) }}</td>
          <td class="r">{{ n(r.lobPhysical) }}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td>Total</td><td class="r">{{ n(stats.total.scans) }}</td><td class="r">{{ n(stats.total.logical) }}</td><td class="r">{{ n(stats.total.physical) }}</td>
          <td class="r">{{ n(stats.total.readAhead) }}</td><td class="r">{{ n(stats.total.lobLogical) }}</td><td class="r">{{ n(stats.total.lobPhysical) }}</td>
        </tr>
      </tfoot>
    </table>
    <p class="hint">Las lecturas lógicas son páginas leídas de memoria: es la medida más estable para comparar dos versiones de una consulta. «Exámenes» es cuántas veces se recorrió o buscó en la tabla.</p>
  </div>
</template>

<style scoped>
.stats { height: 100%; overflow: auto; padding: 12px 16px; }
.cards { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 14px; }
.card { display: flex; flex-direction: column; min-width: 170px; padding: 8px 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel2); }
.card small, .card span { color: var(--muted); }
.card b { font-size: 20px; }
table { width: 100%; border-collapse: collapse; }
th { position: sticky; top: 0; padding: 4px 12px; text-align: left; color: var(--muted); font-weight: 600; background: var(--panel2); }
td { padding: 3px 12px; }
.r { text-align: right; font-variant-numeric: tabular-nums; }
.name { font-family: Consolas, monospace; }
tbody tr:hover { background: var(--hover); }
.bar { position: relative; }
.bar i { position: absolute; right: 0; top: 3px; bottom: 3px; border-radius: 2px; background: var(--accent-bg); }
.bar span { position: relative; }
tfoot td { border-top: 1px solid var(--border); font-weight: 600; }
.hint { margin-top: 14px; color: var(--muted); max-width: 70ch; }
</style>
