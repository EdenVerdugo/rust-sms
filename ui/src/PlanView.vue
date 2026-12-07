<script setup lang="ts">
// Plan de ejecución gráfico: un operador por tarjeta, raíz a la izquierda, líneas más gruesas donde pasan más filas.
import { computed, ref, watch } from 'vue'
import { CARD, layout, lineWidth, parsePlans, type Op } from './plan'

const props = defineProps<{ xmls: string[]; kind: 'estimado' | 'real' }>()
const emit = defineEmits<{ open: [sql: string] }>()

const plan = computed(() => parsePlans(props.xmls))
const si = ref(0)
const stmt = computed(() => plan.value.statements[Math.min(si.value, plan.value.statements.length - 1)])
const lay = computed(() => (stmt.value?.root ? layout(stmt.value.root) : null))
const sel = ref<Op | null>(null)
// al abrir un plan se muestra la instrucción más costosa que tenga operadores (en un procedimiento largo, la primera suele ser un SET)
const best = () => plan.value.statements.reduce((b, s, i, a) => (s.root && (!a[b].root || s.cost > a[b].cost) ? i : b), 0)
watch(() => props.xmls, () => { si.value = best() }, { immediate: true })
watch(stmt, s => { sel.value = s?.root ?? null }, { immediate: true })

// alturas y anchos ajustables: la cabecera (instrucción, avisos, índices faltantes) y el panel de propiedades
const topEl = ref<HTMLElement>()
const topH = ref<number | null>(null) // null = automático
const detW = ref(300)
function dragH(e: MouseEvent) {
  const el = topEl.value
  if (!el) return
  const y0 = e.clientY, h0 = el.getBoundingClientRect().height
  const max = (el.parentElement?.getBoundingClientRect().height ?? 600) * 0.8
  const move = (ev: MouseEvent) => (topH.value = Math.min(max, Math.max(40, h0 + ev.clientY - y0)))
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
}
function dragW(e: MouseEvent) {
  const x0 = e.clientX, w0 = detW.value
  const move = (ev: MouseEvent) => (detW.value = Math.min(700, Math.max(180, w0 - (ev.clientX - x0))))
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
}

const rows = (o: Op) => (o.actRows !== null ? o.actRows : o.estRows)
const fmt = (n: number | null) => (n === null ? '?' : Math.round(n).toLocaleString('es'))
const heat = (o: Op) => (o.pct >= 50 ? 'hot' : o.pct >= 20 ? 'warm' : '')
const totalCost = computed(() => plan.value.statements.reduce((a, s) => a + s.cost, 0))
const share = (c: number) => (totalCost.value > 0 ? Math.round((c / totalCost.value) * 100) : 0)
const short = (t: string) => (t.length > 70 ? t.replace(/\s+/g, ' ').slice(0, 70) + '…' : t.replace(/\s+/g, ' '))

// línea en codo desde el borde derecho de la tarjeta padre hasta el borde izquierdo del hijo
const links = computed(() =>
  (lay.value?.nodes ?? []).filter(n => n.parent).map(n => {
    const p = n.parent!
    const x1 = p.x + CARD.w, y1 = p.y + CARD.h / 2, x2 = n.x, y2 = n.y + CARD.h / 2, mx = x1 + (x2 - x1) / 2
    return { d: `M${x1},${y1} H${mx} V${y2} H${x2}`, w: lineWidth(rows(n.op)), key: n.op.id + ':' + n.x + ':' + n.y }
  }),
)
</script>

<template>
  <div v-if="!stmt" class="empty">El servidor no devolvió un plan para esta consulta.</div>
  <div v-else class="plan">
    <div ref="topEl" class="top" :style="topH !== null ? { height: topH + 'px', maxHeight: 'none' } : undefined">
      <select v-if="plan.statements.length > 1" v-model.number="si" class="stmts" title="Instrucción del lote">
        <option v-for="(s, i) in plan.statements" :key="i" :value="i">{{ i + 1 }} · {{ share(s.cost) }} % · {{ short(s.text).slice(0, 60) }}</option>
      </select>
      <div class="meta">
        <b>Plan {{ kind }}</b>
        <span v-if="kind === 'real' && !plan.actual" class="warn">(el servidor no devolvió datos de ejecución)</span>
        <span>costo {{ stmt.cost.toFixed(4) }}</span>
        <span v-if="plan.statements.length > 1">{{ share(stmt.cost) }} % del lote</span>
        <span v-if="stmt.dop && stmt.dop > 1">paralelo (DOP {{ stmt.dop }})</span>
        <span class="q" :title="stmt.text">{{ short(stmt.text) }}</span>
      </div>
      <div v-for="(m, i) in stmt.missing" :key="'m' + i" class="note ok">
        Índice faltante en <b>{{ m.table }}</b> · mejora estimada {{ m.impact }} %
        <button class="ghost" @click="emit('open', m.sql)">Abrir CREATE INDEX</button>
      </div>
      <div v-if="stmt.warnings.length" class="note bad">Avisos del plan: {{ stmt.warnings.join(' · ') }}</div>
    </div>

    <div class="hsplit" title="Arrastra para cambiar la altura de la cabecera · doble clic para ajustarla al contenido" @mousedown.prevent="dragH" @dblclick="topH = null" />
    <div class="body">
      <div v-if="lay" class="canvas">
        <div class="board" :style="{ width: lay.width + 24 + 'px', height: lay.height + 'px' }">
          <svg :width="lay.width + 24" :height="lay.height">
            <path v-for="l in links" :key="l.key" :d="l.d" :stroke-width="l.w" class="link" />
          </svg>
          <div
            v-for="n in lay.nodes"
            :key="n.op.id + ':' + n.x + ':' + n.y"
            :class="['card', heat(n.op), { on: n.op === sel }]"
            :style="{ left: n.x + 'px', top: n.y + 'px', width: CARD.w + 'px', height: CARD.h + 'px' }"
            @click="sel = n.op"
          >
            <div class="name" :title="n.op.physical">{{ n.op.physical }}<i v-if="n.op.parallel" title="Paralelo"> ⇉</i><i v-if="n.op.warnings.length" class="wm" :title="n.op.warnings.join(', ')"> ⚠</i></div>
            <div class="obj" :title="n.op.object">{{ n.op.object || n.op.logical }}</div>
            <div class="cost"><span class="bar" :style="{ width: Math.min(100, n.op.pct) + '%' }" /><b>{{ n.op.pct.toFixed(n.op.pct < 10 ? 1 : 0) }} %</b></div>
            <div class="rows">{{ n.op.actRows !== null ? `${fmt(n.op.actRows)} de ${fmt(n.op.estRows)}` : fmt(n.op.estRows) }} filas<template v-if="n.op.elapsedMs"> · {{ n.op.elapsedMs }} ms</template></div>
          </div>
        </div>
      </div>
      <div v-else class="empty">Esta instrucción no tiene operadores (por ejemplo, un SET o un PRINT).</div>
      <div v-if="sel" class="vsplit" title="Arrastra para cambiar el ancho del panel" @mousedown.prevent="dragW" />
      <aside v-if="sel" class="det" :style="{ width: detW + 'px' }">
        <h4>{{ sel.physical }}</h4>
        <dl>
          <template v-for="([k, v], i) in sel.details" :key="i"><dt>{{ k }}</dt><dd>{{ v }}</dd></template>
        </dl>
        <div v-if="sel.warnings.length" class="note bad">{{ sel.warnings.join(' · ') }}</div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.plan { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.empty { display: grid; place-items: center; height: 100%; color: var(--muted); }
.top { flex: none; max-height: 40%; overflow: auto; padding: 6px 12px; border-bottom: 1px solid var(--border); }
.stmts { display: block; width: 100%; max-width: 100%; margin-bottom: 6px; }
.meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 14px; color: var(--muted); }
.meta b { color: var(--fg, inherit); }
.q { font: 12px Consolas, monospace; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; flex: 1; }
.warn { color: var(--warn-fg); }
.note { margin-top: 6px; padding: 4px 10px; border-radius: 6px; }
.note.ok { background: var(--ok-bg); color: var(--ok-fg); }
.note.bad { background: var(--err-bg); color: var(--del-fg); }
.note button { margin-left: 8px; }
.body { flex: 1; min-height: 0; display: flex; }
.canvas { flex: 1; min-width: 0; overflow: auto; padding: 14px; }
.board { position: relative; }
svg { position: absolute; left: 0; top: 0; pointer-events: none; }
.link { fill: none; stroke: var(--link); stroke-linejoin: round; opacity: 0.8; }
.card { position: absolute; box-sizing: border-box; padding: 6px 8px; overflow: hidden; border: 1px solid var(--border); border-radius: 6px; background: var(--panel2); cursor: pointer; font-size: 12px; }
.card:hover { border-color: var(--border-hi); }
.card.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.card.warm { border-left: 3px solid var(--warn-fg); }
.card.hot { border-left: 3px solid #f06b6b; }
.name { font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.obj, .rows { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); }
.cost { position: relative; height: 14px; margin: 2px 0; }
.bar { position: absolute; left: 0; top: 2px; bottom: 2px; border-radius: 2px; background: var(--accent-bg); }
.hot .bar { background: var(--hot-bg); }
.warm .bar { background: var(--chg-bg); }
.cost b { position: relative; padding-left: 4px; font-size: 11px; }
.wm { color: var(--warn-fg); font-style: normal; }
.hsplit { flex: none; height: 5px; cursor: row-resize; background: var(--border); }
.hsplit:hover { background: var(--accent); }
.vsplit { flex: none; width: 5px; cursor: col-resize; background: var(--border); }
.vsplit:hover { background: var(--accent); }
.det { flex: none; overflow: auto; padding: 8px 12px; border-left: 1px solid var(--border); background: var(--panel); }
.det h4 { margin: 0 0 6px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; margin: 0; }
dt { color: var(--muted); white-space: nowrap; }
dd { margin: 0; word-break: break-word; user-select: text; }
</style>
