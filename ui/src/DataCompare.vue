<script setup lang="ts">
// Comparar los datos de una tabla entre dos bases (misma conexión o servidores distintos), por llave, y sincronizar el destino con el origen.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { closeTab, execute, listProfiles, type Profile, type Value } from './api'
import { buildDataScript, MAX_STATEMENTS, statementCount, type Col, type Ops } from './datacmp'
import DbPicker from './DbPicker.vue'
import type { Target } from './multi'
import { diffRows, type RowDiff } from './rowdiff'

const props = defineProps<{ source: Target | null; table: string }>()
const emit = defineEmits<{ close: []; open: [sql: string] }>()

const MAX_ROWS = 200_000
const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")

const profiles = ref<Profile[]>([])
const src = ref<Target | null>(props.source)
const dst = ref<Target | null>(null)
const tSrc = ref(props.table)
const tDst = ref(props.table)
const tablesSrc = ref<string[]>([])
const tablesDst = ref<string[]>([])
const where = ref('')
const keysPick = ref<string[]>([])
const busy = ref(false)
const status = ref('')
const err = ref('')

interface Result { cols: Col[]; keys: Col[]; A: Value[][]; B: Value[][]; diff: RowDiff; table: string }
const res = ref<Result | null>(null)
const sel = ref(new Set<string>())
const filter = ref<'all' | 'u' | 'i' | 'd'>('all')

const parts = (t: string) => { const i = t.indexOf('.'); return { schema: t.slice(0, i), name: t.slice(i + 1) } }
const full = (db: string, t: string) => `${q(db)}.${q(parts(t).schema)}.${q(parts(t).name)}`
const nameOf = (t: Target | null) => (t ? `${profiles.value.find(p => p.id === t.profileId)?.name ?? t.profileId} / ${t.db}` : '')

async function loadTables(side: 'src' | 'dst') {
  const t = side === 'src' ? src.value : dst.value
  const list = side === 'src' ? tablesSrc : tablesDst
  list.value = []
  if (!t) return
  try {
    const [rs] = await execute(`_cmp::t${side}`, `SELECT s.name + '.' + t.name FROM ${q(t.db)}.sys.tables t JOIN ${q(t.db)}.sys.schemas s ON s.schema_id = t.schema_id WHERE t.is_ms_shipped = 0 ORDER BY 1`, t.db, undefined, t.profileId)
    list.value = (rs?.rows ?? []).map(r => String(r[0]))
    const cur = side === 'src' ? tSrc : tDst
    if (!list.value.includes(cur.value)) {
      // en el destino se busca la misma tabla por nombre
      const same = list.value.find(x => x.toLowerCase() === (side === 'dst' ? tSrc.value : '').toLowerCase()) ?? list.value.find(x => parts(x).name.toLowerCase() === parts(tSrc.value || '.').name.toLowerCase())
      cur.value = side === 'dst' ? (same ?? '') : list.value.includes(props.table) ? props.table : ''
    }
  } catch (e) { err.value = String(e) }
}
watch(src, () => loadTables('src'), { deep: false })
watch(dst, () => loadTables('dst'))
watch(tSrc, v => { if (dst.value && tablesDst.value.length && !tablesDst.value.includes(tDst.value)) { const m = tablesDst.value.find(x => parts(x).name.toLowerCase() === parts(v || '.').name.toLowerCase()); if (m) tDst.value = m } })

interface Meta { cols: { name: string; type: string; identity: boolean; computed: boolean }[]; pk: string[] }
async function meta(t: Target, table: string, k: string): Promise<Meta> {
  const f = full(t.db, table)
  const sets = await execute(`_cmp::${k}`, `
SELECT c.name, ty.name, c.is_identity, c.is_computed FROM ${q(t.db)}.sys.columns c JOIN ${q(t.db)}.sys.types ty ON ty.user_type_id = c.user_type_id WHERE c.object_id = OBJECT_ID(N'${lit(f)}') ORDER BY c.column_id;
SELECT c.name FROM ${q(t.db)}.sys.indexes i JOIN ${q(t.db)}.sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id JOIN ${q(t.db)}.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE i.object_id = OBJECT_ID(N'${lit(f)}') AND i.is_primary_key = 1 ORDER BY ic.key_ordinal`, t.db, undefined, t.profileId)
  const c = sets[0]?.rows ?? []
  if (!c.length) throw new Error(`No se encontró ${table} en ${nameOf(t)}.`)
  const yes = (v: Value) => v === true || v === 1 || v === '1'
  return { cols: c.map(r => ({ name: String(r[0]), type: String(r[1]), identity: yes(r[2]), computed: yes(r[3]) })), pk: (sets[1]?.rows ?? []).map(r => String(r[0])) }
}

const commonCols = ref<string[]>([])
const skippedNote = ref('') // columnas que no se comparan por existir en un solo lado
async function compare() {
  const s = src.value, d = dst.value
  if (!s || !d || !tSrc.value || !tDst.value) return
  if (s.profileId === d.profileId && s.db === d.db && tSrc.value === tDst.value) { err.value = 'El origen y el destino son la misma tabla.'; return }
  busy.value = true; err.value = ''; res.value = null; sel.value = new Set(); widths.value = {}
  const t0 = performance.now()
  try {
    status.value = 'Leyendo la estructura de las dos tablas…'
    const [ms, md] = await Promise.all([meta(s, tSrc.value, 'src'), meta(d, tDst.value, 'dst')])
    const dm = new Map(md.cols.map(c => [c.name.toLowerCase(), c]))
    // columnas comparables: están en las dos, no son calculadas y no son timestamp/rowversion
    const cols = ms.cols.filter(c => { const o = dm.get(c.name.toLowerCase()); return o && !c.computed && !o.computed && !/^(timestamp|rowversion)$/i.test(c.type) })
    commonCols.value = cols.map(c => c.name)
    const skipped = (m: Meta, o: Meta) => m.cols.filter(c => !o.cols.some(x => x.name.toLowerCase() === c.name.toLowerCase())).map(c => c.name)
    const sA = skipped(ms, md), sB = skipped(md, ms)
    skippedNote.value = [sA.length ? `solo en el origen: ${sA.join(', ')}` : '', sB.length ? `solo en el destino: ${sB.join(', ')}` : ''].filter(Boolean).join(' · ')
    if (!cols.length) throw new Error('Las dos tablas no comparten ninguna columna comparable.')
    const keyNames = keysPick.value.length && keysPick.value.every(k => commonCols.value.includes(k)) ? keysPick.value : ms.pk.filter(k => commonCols.value.includes(k))
    if (!keyNames.length) {
      keysPick.value = [commonCols.value[0]]
      throw new Error('La tabla de origen no tiene llave primaria en común: elige abajo las columnas que identifican una fila y vuelve a comparar.')
    }
    keysPick.value = keyNames

    status.value = 'Leyendo las filas de los dos lados…'
    const list = cols.map(c => q(c.name)).join(', ')
    const filt = where.value.trim() ? ` WHERE ${where.value.trim()}` : ''
    const read = (t: Target, table: string, k: string) => execute(`_cmp::${k}`, `SELECT TOP ${MAX_ROWS + 1} ${list} FROM ${full(t.db, table)}${filt}`, t.db, undefined, t.profileId)
    const [ra, rb] = await Promise.all([read(s, tSrc.value, 'src'), read(d, tDst.value, 'dst')])
    const A = ra[0], B = rb[0]
    if (A.rows.length > MAX_ROWS || B.rows.length > MAX_ROWS) throw new Error(`Una de las tablas tiene más de ${MAX_ROWS.toLocaleString()} filas: acota la comparación con un filtro (WHERE).`)

    const typed: Col[] = cols.map((c, i) => ({ name: c.name, type: A.types[i] ?? 'string', identity: !!dm.get(c.name.toLowerCase())?.identity }))
    status.value = 'Comparando…'
    const diff = diffRows({ columns: A.columns, types: A.types, length: A.rows.length, get: (r, c) => A.rows[r][c] }, { columns: B.columns, types: B.types, length: B.rows.length, get: (r, c) => B.rows[r][c] }, keyNames)
    res.value = { cols: typed, keys: keyNames.map(k => typed.find(c => c.name.toLowerCase() === k.toLowerCase())!), A: A.rows, B: B.rows, diff, table: full(d.db, tDst.value) }
    const ids = new Set<string>()
    diff.changed.forEach((_, i) => ids.add(`u${i}`)); diff.onlyA.forEach((_, i) => ids.add(`i${i}`)); diff.onlyB.forEach((_, i) => ids.add(`d${i}`))
    sel.value = ids
    status.value = `${A.rows.length.toLocaleString()} filas en el origen y ${B.rows.length.toLocaleString()} en el destino · ${Math.round(performance.now() - t0)} ms`
  } catch (e) {
    err.value = String(e)
    status.value = ''
  } finally {
    busy.value = false
  }
}

// ---------- lo que se ve y lo que se aplica ----------
const CAP = 3000
interface Line { id: string; kind: 'u' | 'i' | 'd'; cells: { v: Value; w?: Value; diff: boolean }[] }
const lines = computed<{ list: Line[]; total: number }>(() => {
  const r = res.value
  if (!r) return { list: [], total: 0 }
  const out: Line[] = []
  const want = (k: string) => filter.value === 'all' || filter.value === k
  const at = (rows: Value[][], i: number) => r.cols.map((_, c) => rows[i][c])
  if (want('u')) r.diff.changed.forEach((c, i) => out.push({ id: `u${i}`, kind: 'u', cells: r.cols.map((_, j) => ({ v: r.A[c.a][r.diff.cols[j].a], w: r.B[c.b][r.diff.cols[j].b], diff: c.cols.includes(j) })) }))
  if (want('i')) r.diff.onlyA.forEach((a, i) => out.push({ id: `i${i}`, kind: 'i', cells: at(r.A, a).map(v => ({ v, diff: false })) }))
  if (want('d')) r.diff.onlyB.forEach((b, i) => out.push({ id: `d${i}`, kind: 'd', cells: at(r.B, b).map(v => ({ v, diff: false })) }))
  return { list: out.slice(0, CAP), total: out.length }
})
// anchos de columna (px) que se arrastran desde el borde del encabezado; se reinician al comparar de nuevo
const widths = ref<Record<string, number>>({})
const wOf = (n: string) => widths.value[n] ?? 140
const tableW = computed(() => 30 + 80 + (res.value?.cols ?? []).reduce((a, c) => a + wOf(c.name), 0))
function startResize(e: MouseEvent, n: string) {
  const x0 = e.clientX, w0 = wOf(n)
  const move = (m: MouseEvent) => { widths.value = { ...widths.value, [n]: Math.max(40, w0 + m.clientX - x0) } }
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
}
const KIND = { u: 'Actualizar', i: 'Insertar', d: 'Eliminar' }
const show = (v: Value | undefined) => (v === null || v === undefined ? 'NULL' : String(v))
const toggle = (id: string) => { const s = new Set(sel.value); if (s.has(id)) s.delete(id); else s.add(id); sel.value = s }
function setAll(kind: 'u' | 'i' | 'd', on: boolean) {
  const r = res.value
  if (!r) return
  const n = kind === 'u' ? r.diff.changed.length : kind === 'i' ? r.diff.onlyA.length : r.diff.onlyB.length
  const s = new Set(sel.value)
  for (let i = 0; i < n; i++) { if (on) s.add(`${kind}${i}`); else s.delete(`${kind}${i}`) }
  sel.value = s
}
const count = (k: 'u' | 'i' | 'd') => [...sel.value].filter(x => x[0] === k).length

function ops(): Ops {
  const r = res.value!
  const d = r.diff
  const keyIdx = r.keys.map(k => r.cols.findIndex(c => c.name === k.name))
  const inSel = (k: string, i: number) => sel.value.has(`${k}${i}`)
  return {
    deletes: d.onlyB.filter((_, i) => inSel('d', i)).map(b => keyIdx.map(c => r.B[b][c])),
    updates: d.changed.filter((_, i) => inSel('u', i)).map(c => ({ key: keyIdx.map(k => r.A[c.a][k]), set: c.cols.map(j => ({ col: r.cols[j], value: r.A[c.a][j] })) })),
    inserts: d.onlyA.filter((_, i) => inSel('i', i)).map(a => r.A[a].slice(0, r.cols.length)),
  }
}
const total = computed(() => (res.value ? count('u') + count('i') + count('d') : 0))
const script = () => { const r = res.value!; return buildDataScript(r.table, r.keys, r.cols, ops()) }
const tooMany = computed(() => res.value ? statementCount(ops()) > MAX_STATEMENTS : false)
const openScript = () => emit('open', script())

const confirming = ref(false)
const applying = ref(false)
async function apply() {
  const d = dst.value
  if (!d || !res.value) return
  confirming.value = false; applying.value = true; err.value = ''
  try {
    await execute('_cmp::apply', script(), d.db, undefined, d.profileId)
    status.value = `Se aplicaron ${total.value} cambios en ${nameOf(d)} (${full(d.db, tDst.value)}). Vuelve a comparar para verificar.`
    res.value = null
  } catch (e) {
    err.value = String(e)
  } finally {
    applying.value = false
  }
}

const esc = (e: KeyboardEvent) => e.key === 'Escape' && !confirming.value && !applying.value && emit('close')
onMounted(async () => {
  window.addEventListener('keydown', esc)
  profiles.value = (await listProfiles()).profiles
  if (src.value) void loadTables('src')
})
onUnmounted(() => { window.removeEventListener('keydown', esc); void closeTab('_cmp') })
</script>

<template>
  <div class="overlay">
    <div class="dc" role="dialog" aria-label="Comparar datos de tablas">
      <header>
        <h2>Comparar datos de tablas</h2>
        <span class="muted">Deja el destino igual que el origen (por llave)</span>
        <span class="sp" />
        <button class="ghost" title="Cerrar (Esc)" :disabled="applying" @click="emit('close')">×</button>
      </header>

      <div class="pickers">
        <div class="col">
          <DbPicker v-model="src" label="Origen" id="src" :profiles="profiles" />
          <select v-model="tSrc" :disabled="!tablesSrc.length"><option value="" disabled>Tabla…</option><option v-for="t in tablesSrc" :key="t" :value="t">{{ t }}</option></select>
        </div>
        <div class="col">
          <DbPicker v-model="dst" label="Destino" id="dst" :profiles="profiles" />
          <select v-model="tDst" :disabled="!tablesDst.length"><option value="" disabled>Tabla…</option><option v-for="t in tablesDst" :key="t" :value="t">{{ t }}</option></select>
        </div>
      </div>
      <div class="opts">
        <label class="grow">Filtro (opcional, se aplica a las dos tablas) <input v-model="where" placeholder="Ej. Activo = 1 AND Fecha >= '2026-01-01'" spellcheck="false" /></label>
        <button class="primary" :disabled="busy || !src || !dst || !tSrc || !tDst" @click="compare">{{ busy ? 'Comparando…' : 'Comparar' }}</button>
      </div>
      <div v-if="commonCols.length" class="keys">
        <span class="muted">Llave:</span>
        <label v-for="c in commonCols" :key="c" class="k"><input type="checkbox" :checked="keysPick.includes(c)" @change="keysPick = keysPick.includes(c) ? keysPick.filter(x => x !== c) : [...keysPick, c]" /> {{ c }}</label>
      </div>
      <div v-if="skippedNote" class="warn line">Columnas no comparadas — {{ skippedNote }}</div>
      <div v-if="status" class="muted line">{{ status }}</div>
      <div v-if="err" class="err">{{ err }}</div>

      <template v-if="res">
        <div v-if="!res.diff.changed.length && !res.diff.onlyA.length && !res.diff.onlyB.length" class="empty">Los datos son idénticos ({{ res.diff.same.toLocaleString() }} filas iguales).</div>
        <template v-else>
          <div class="sum">
            <span class="ok">{{ res.diff.same.toLocaleString() }} iguales</span> ·
            <button class="lnk" @click="filter = filter === 'u' ? 'all' : 'u'">{{ res.diff.changed.length }} distintas</button> ·
            <button class="lnk" @click="filter = filter === 'i' ? 'all' : 'i'">{{ res.diff.onlyA.length }} solo en el origen (insertar)</button> ·
            <button class="lnk" @click="filter = filter === 'd' ? 'all' : 'd'">{{ res.diff.onlyB.length }} solo en el destino (eliminar)</button>
            <span v-if="res.diff.duplicateKeysA || res.diff.duplicateKeysB" class="warn"> · llaves repetidas ({{ res.diff.duplicateKeysA }}/{{ res.diff.duplicateKeysB }}): agrega columnas a la llave</span>
          </div>
          <div class="sels">
            <template v-for="k in (['u', 'i', 'd'] as const)" :key="k">
              <span class="muted">{{ KIND[k] }}:</span>
              <button class="ghost sm" @click="setAll(k, true)">todas</button><button class="ghost sm" @click="setAll(k, false)">ninguna</button>
            </template>
          </div>
          <div class="tbl">
            <table :style="{ width: tableW + 'px' }">
              <colgroup><col style="width: 30px" /><col style="width: 80px" /><col v-for="c in res.cols" :key="c.name" :style="{ width: wOf(c.name) + 'px' }" /></colgroup>
              <thead><tr><th /><th>Acción</th><th v-for="c in res.cols" :key="c.name" :class="{ key: res.keys.some(k => k.name === c.name) }">{{ c.name }}<span class="rs" @mousedown.prevent="startResize($event, c.name)" /></th></tr></thead>
              <tbody>
                <tr v-for="l in lines.list" :key="l.id" :class="l.kind">
                  <td><input type="checkbox" :checked="sel.has(l.id)" @change="toggle(l.id)" /></td>
                  <td class="st">{{ KIND[l.kind] }}</td>
                  <td v-for="(c, j) in l.cells" :key="j" :class="{ df: c.diff, nul: c.v === null }">
                    <template v-if="l.kind === 'u' && c.diff"><span class="va">{{ show(c.w) }}</span> → <span class="vb">{{ show(c.v) }}</span></template>
                    <template v-else>{{ show(c.v) }}</template>
                  </td>
                </tr>
              </tbody>
            </table>
            <div v-if="lines.total > CAP" class="muted cap">Se muestran las primeras {{ CAP.toLocaleString() }} de {{ lines.total.toLocaleString() }}; las marcas valen para todas.</div>
          </div>
        </template>
      </template>

      <footer>
        <span class="muted">{{ total }} cambios elegidos<template v-if="res"> · {{ count('d') }} eliminaciones</template><template v-if="tooMany"> · <span class="bad">demasiados para aplicar de una vez (máx. {{ MAX_STATEMENTS }})</span></template></span>
        <span class="sp" />
        <button :disabled="!res || !total" @click="openScript">Abrir script en pestaña</button>
        <button :class="res && count('d') ? 'danger' : 'primary'" :disabled="!res || !total || applying || tooMany" @click="confirming = true">{{ applying ? 'Aplicando…' : `Aplicar en el destino (${total})` }}</button>
      </footer>

      <div v-if="confirming && res" class="confirm" @mousedown.self="confirming = false">
        <div class="box">
          <h3>Sincronizar {{ total }} filas en el destino</h3>
          <p>{{ nameOf(dst) }} — {{ res.table }}</p>
          <p>{{ count('u') }} actualizaciones · {{ count('i') }} inserciones · <b :class="{ bad: count('d') }">{{ count('d') }} eliminaciones</b></p>
          <p class="muted">Se ejecuta en una sola transacción. Cada sentencia debe afectar exactamente una fila; si alguna no, se revierte todo.</p>
          <div class="acts"><button autofocus @click="confirming = false">Cancelar</button><button :class="count('d') ? 'danger' : 'primary'" @click="apply">Aplicar</button></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--overlay); }
.dc { position: relative; display: flex; flex-direction: column; width: min(1400px, 98vw); height: min(900px, 96vh); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
header { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 16px; }
.muted { color: var(--muted); } .sp { flex: 1; }
.pickers { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; padding: 12px 16px 6px; }
.col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.col select { width: 100%; }
.opts { display: flex; align-items: flex-end; gap: 12px; padding: 6px 16px; }
.opts label { display: flex; flex-direction: column; gap: 3px; color: var(--muted); font-size: 12px; } .grow { flex: 1; }
.opts input { font-family: Consolas, monospace; }
.keys { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; padding: 6px 16px; }
.k { display: inline-flex; align-items: center; gap: 5px; font-family: Consolas, monospace; cursor: pointer; }
.line { padding: 0 16px 6px; }
.err { margin: 0 16px 8px; padding: 8px 10px; border-radius: 5px; background: var(--err-bg); color: var(--danger); white-space: pre-wrap; }
.empty { padding: 40px; text-align: center; color: var(--ok-fg); }
.sum { padding: 8px 16px; border-top: 1px solid var(--border); }
.lnk { background: none; border: 0; padding: 0; color: var(--accent); text-decoration: underline; cursor: pointer; }
.sels { display: flex; align-items: center; gap: 6px; padding: 0 16px 6px; }
.sm { padding: 0 8px; font-size: 12px; }
.ok { color: var(--ok-fg); } .bad { color: var(--danger); font-weight: 600; } .warn { color: var(--warn-fg); }
.tbl { flex: 1; min-height: 0; overflow: auto; margin: 0 16px 8px; border: 1px solid var(--border); border-radius: 6px; }
.cap { padding: 6px 10px; }
table { table-layout: fixed; border-collapse: collapse; font: 12px/1.6 Consolas, monospace; }
th { position: sticky; top: 0; padding: 3px 10px; text-align: left; background: var(--panel2); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rs { position: absolute; top: 0; right: 0; width: 6px; height: 100%; cursor: col-resize; } .rs:hover { background: var(--accent); }
th.key { color: var(--accent); }
td { padding: 2px 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-top: 1px solid var(--border); }
.st { font-family: 'Segoe UI', sans-serif; font-size: 11px; }
tr.i td { background: color-mix(in srgb, var(--ok-fg) 16%, transparent); } tr.d td { background: color-mix(in srgb, var(--del-fg) 16%, transparent); }
tr.u .st { color: var(--warn-fg); } tr.i .st { color: var(--ok-fg); } tr.d .st { color: var(--del-fg); }
td.df { background: color-mix(in srgb, var(--warn-fg) 30%, transparent); } .va { color: var(--del-fg); } .vb { color: var(--ok-fg); }
.nul { color: var(--muted); font-style: italic; }
footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); margin-top: auto; }
.confirm { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; background: var(--overlay); border-radius: 10px; }
.box { width: min(480px, 92%); padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
.box h3 { margin: 0 0 8px; } .box p { margin: 6px 0; line-height: 1.45; }
.acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
</style>
