<script setup lang="ts">
// Copiar una base a otra conexión (p. ej. producción → desarrollo) leyendo por una y escribiendo por la otra: no hace falta acceso al disco de los servidores.
// Crea las tablas, carga los datos por páginas (con máscara opcional en columnas de texto) y al final agrega índices, claves foráneas, CHECK y módulos.
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { cancel, closeTab, execute, listProfiles, run as stream, type Profile } from './api'
import { BATCH_CHARS, copyCols, dropTableSql, ensureSchema, insertSql, makeMasker, maskedColumns, orderModules, pageKey, pageSize, pageSql, rowChars, tableExistsSql } from './copydb'
import DbPicker from './DbPicker.vue'
import type { Target } from './multi'
import { buildSnapshot, schemaSql, type Snapshot } from './schemacmp'
import { alterFromCreate, fullName, scriptCreateTableOnly, scriptTableExtras, type TableDdl } from './scriptgen'

const props = defineProps<{ source: Target }>()
const emit = defineEmits<{ close: [] }>()

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")
const S = '_copy::src', D = '_copy::dst', M = '_copy::mst'

interface Row { key: string; ddl: TableDdl; count: number; on: boolean; data: boolean }
const profiles = ref<Profile[]>([])
const dst = ref<Target | null>(null)
const newDb = ref('')
const replace = ref(false)
const withModules = ref(true)
const maskTerms = ref('tel, cel, movil, phone, mail, correo')
const maxRows = ref('')
const filter = ref('')
const rows = ref<Row[]>([])
const snap = ref<Snapshot | null>(null)
const loading = ref(true)
const loadErr = ref('')

const phase = ref<'setup' | 'running' | 'done'>('setup')
const status = ref('')
const rowsDone = ref(0)
const rowsTotal = computed(() => chosen.value.filter(r => r.data).reduce((a, r) => a + Math.min(r.count, maxRows.value ? Number(maxRows.value) || Infinity : Infinity), 0))
const log = ref<{ ok: boolean; text: string }[]>([])
let cancelled = false

const srcP = computed(() => profiles.value.find(p => p.id === props.source.profileId))
const dstP = computed(() => profiles.value.find(p => p.id === dst.value?.profileId))
const dstDb = computed(() => newDb.value.trim() || dst.value?.db || '')
const shown = computed(() => rows.value.filter(r => r.ddl.name.toLowerCase().includes(filter.value.toLowerCase()) || r.ddl.schema.toLowerCase().includes(filter.value.toLowerCase())))
const chosen = computed(() => rows.value.filter(r => r.on))
const masked = computed(() => chosen.value.filter(r => r.data).flatMap(r => maskedColumns(r.ddl, maskTerms.value).map(i => `${r.ddl.name}.${copyCols(r.ddl)[i].name}`)))
const label = (r: Row) => `${r.ddl.schema}.${r.ddl.name}`

const blocked = computed(() => {
  if (!dst.value || !dstDb.value) return 'Elige la conexión y la base destino.'
  if (/[\]'"]/.test(dstDb.value)) return 'Nombre de base inválido.'
  if (dstP.value?.prod) return 'El destino es PRODUCCIÓN: no se copia hacia ahí.'
  if (dstP.value?.read_only) return 'El destino es de solo lectura.'
  if (dst.value.profileId === props.source.profileId && dstDb.value.toLowerCase() === props.source.db.toLowerCase()) return 'El origen y el destino son la misma base.'
  if (maxRows.value && !(Number(maxRows.value) > 0)) return 'El tope de filas debe ser un número positivo (o vacío para todas).'
  if (!chosen.value.length && !withModules.value) return 'No hay nada que copiar.'
  return ''
})

onMounted(async () => {
  try {
    profiles.value = (await listProfiles()).profiles
    const db = props.source.db, id = props.source.profileId
    const [sets, counts] = await Promise.all([
      execute(S, schemaSql(db), db, undefined, id),
      execute(S, `SELECT s.name, t.name, SUM(p.rows) FROM ${q(db)}.sys.tables t JOIN ${q(db)}.sys.schemas s ON s.schema_id = t.schema_id JOIN ${q(db)}.sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) WHERE t.is_ms_shipped = 0 GROUP BY s.name, t.name`, db, undefined, id).catch(() => []),
    ])
    snap.value = buildSnapshot(db, sets)
    const n = new Map((counts[0]?.rows ?? []).map(r => [`${r[0]}.${r[1]}`.toLowerCase(), Number(r[2])]))
    rows.value = [...snap.value.tables].sort(([a], [b]) => a.localeCompare(b)).map(([key, ddl]) => ({ key, ddl, count: n.get(key) ?? 0, on: true, data: true }))
  } catch (e) { loadErr.value = String(e) } finally { loading.value = false }
})
onUnmounted(() => { for (const t of [S, D, M]) void closeTab(t) })

const setAll = (on: boolean) => { for (const r of shown.value) r.on = on }
const say = (ok: boolean, text: string) => log.value.push({ ok, text })

async function start() {
  if (blocked.value || !snap.value) return
  phase.value = 'running'; cancelled = false; log.value = []; rowsDone.value = 0
  const sId = props.source.profileId, dId = dst.value!.profileId, sDb = props.source.db, tDb = dstDb.value
  const run = (sql: string) => execute(D, sql, tDb, undefined, dId)
  const limit = maxRows.value ? Number(maxRows.value) : Infinity
  const mask = makeMasker()
  try {
    // ---- base destino
    status.value = 'Preparando la base destino…'
    const [ex] = await execute(M, `SELECT COUNT(*) FROM sys.databases WHERE name = N'${lit(tDb)}'`, undefined, undefined, dId)
    if (Number(ex.rows[0][0]) === 0) {
      if (!newDb.value.trim()) throw new Error(`La base «${tDb}» no existe en el destino.`)
      const [c] = await execute(S, `SELECT collation_name FROM sys.databases WHERE name = N'${lit(sDb)}'`, undefined, undefined, sId)
      await execute(M, `CREATE DATABASE ${q(tDb)}${c?.rows[0]?.[0] ? ` COLLATE ${c.rows[0][0]}` : ''}`, undefined, undefined, dId)
      say(true, `Base «${tDb}» creada.`)
    }

    // ---- tablas
    const made: Row[] = []
    for (const r of chosen.value) {
      if (cancelled) break
      status.value = `Creando ${label(r)}…`
      try {
        const [e] = await run(tableExistsSql(r.ddl))
        if (e.rows[0][0] !== null) {
          if (!replace.value) { say(false, `${label(r)}: ya existe en el destino, se omitió (marca «Reemplazar» para recrearla).`); continue }
          await run(dropTableSql(r.ddl))
        }
        const sch = ensureSchema(r.ddl.schema)
        if (sch) await run(sch)
        await run(scriptCreateTableOnly(r.ddl))
        made.push(r)
      } catch (e) { say(false, `${label(r)}: no se pudo crear. ${e}`) }
    }

    // ---- datos
    const withData = made.filter(r => r.data)
    for (const [n, r] of withData.entries()) {
      if (cancelled) break
      const m = r.ddl, cols = copyCols(m), keys = pageKey(m), page = pageSize(m)
      const maskIdx = new Set(maskedColumns(m, maskTerms.value))
      let copied = 0
      const where = `Copiando ${label(r)} (${n + 1} de ${withData.length})`
      const progress = () => { status.value = `${where} · ${copied.toLocaleString()}${r.count ? ` de ${r.count.toLocaleString()}` : ''} filas` }
      const write = async (rows: unknown[][], types: string[]) => {
        const out = maskIdx.size ? rows.map(x => x.map((v, i) => (maskIdx.has(i) ? mask(v as never) : v))) : rows
        for (const sql of insertSql(m, out as never, types)) { if (cancelled) return; await run(sql) }
        copied += rows.length; rowsDone.value += rows.length
        progress()
      }
      try {
        if (keys) {
          const keyIdx = keys.map(k => cols.findIndex(c => c.name === k))
          let last: { values: never[]; types: string[] } | null = null
          while (!cancelled && copied < limit) {
            progress()
            const top = Math.min(page, limit - copied)
            const [rs] = await execute(S, pageSql(m, keys, last, top), sDb, undefined, sId)
            if (!rs?.rows.length) break
            const lr = rs.rows[rs.rows.length - 1]
            last = { values: keyIdx.map(i => lr[i]) as never[], types: keyIdx.map(i => rs.types[i]) }
            await write(rs.rows, rs.types)
            if (rs.rows.length < top) break
          }
        } else {
          // sin llave única no se puede paginar: se lee en streaming y se escribe a medida que llegan las filas (la lectura no se frena si el destino es más lento)
          let types: string[] = [], buf: unknown[][] = [], chars = 0, read = 0, chain = Promise.resolve(), failure: unknown = null
          const push = (rows: unknown[][]) => {
            chain = chain.then(async () => {
              if (failure || cancelled) return
              try { await write(rows, types) } catch (e) { failure = e; void cancel(S) }
            })
          }
          status.value = `${where} · leyendo (sin llave única)…`
          try {
            await stream(S, pageSql(m, null, null, Number.isFinite(limit) ? limit : undefined), e => {
              if (e.kind === 'columns') types = e.types
              else if (e.kind === 'rows') {
                for (const row of e.rows) {
                  buf.push(row); chars += rowChars(row); read++
                  if (buf.length >= page || chars >= BATCH_CHARS) { push(buf); buf = []; chars = 0 }
                }
                status.value = `${where} · leídas ${read.toLocaleString()} · escritas ${copied.toLocaleString()}${r.count ? ` de ${r.count.toLocaleString()}` : ''}`
              }
            }, { db: sDb, profile: sId })
          } catch (e) { if (!failure) failure = e }
          if (buf.length && !failure) push(buf)
          await chain
          if (failure) throw failure
        }
        say(!cancelled, `${label(r)}: ${copied.toLocaleString()} filas${cancelled ? ' (cancelado)' : ''}${maskIdx.size ? ` · ${maskIdx.size} columna(s) enmascarada(s)` : ''}`)
      } catch (e) { say(false, `${label(r)}: falló tras ${copied.toLocaleString()} filas. ${e}`) }
    }

    // ---- índices, claves foráneas y CHECK (después de los datos: más rápido); FK y CHECK sin validar lo ya cargado
    for (const r of made) {
      if (cancelled) break
      status.value = `Índices y claves de ${label(r)}…`
      for (const sql of scriptTableExtras(r.ddl, true)) {
        try { await run(sql) } catch (e) { say(false, `${label(r)}: ${sql.slice(0, 90)}… falló. ${e}`) }
      }
    }

    // ---- vistas, funciones, procedimientos y triggers: varias pasadas porque dependen unos de otros
    if (withModules.value && !cancelled) {
      let pending = orderModules([...snap.value.modules.values()])
      const total = pending.length
      for (let pass = 1; pending.length && pass <= 4 && !cancelled; pass++) {
        const failed: { m: (typeof pending)[0]; err: string }[] = []
        for (const m of pending) {
          status.value = `Módulos (pasada ${pass}): ${m.schema}.${m.name}`
          try {
            const [e] = await run(`SELECT OBJECT_ID(N'${lit(fullName(m.schema, m.name))}')`)
            if (e.rows[0][0] !== null && !replace.value) continue // ya existe: se conserva
            await run(e.rows[0][0] !== null ? alterFromCreate(m.definition) : m.definition)
          } catch (err) { failed.push({ m, err: String(err) }) }
        }
        if (failed.length === pending.length) { for (const f of failed) say(false, `${f.m.group} ${f.m.schema}.${f.m.name}: ${f.err}`); break }
        pending = failed.map(f => f.m)
        if (pass === 4) for (const f of failed) say(false, `${f.m.group} ${f.m.schema}.${f.m.name}: ${f.err}`)
      }
      say(true, `${total} módulos procesados.`)
    }
    status.value = cancelled ? 'Cancelado.' : 'Listo.'
  } catch (e) {
    say(false, String(e)); status.value = 'Se detuvo por un error.'
  } finally {
    phase.value = 'done'
  }
}

function stop() { cancelled = true; void cancel(S); void cancel(D) }
const fails = computed(() => log.value.filter(l => !l.ok).length)
</script>

<template>
  <div class="overlay">
    <div class="dialog" role="dialog" aria-label="Copiar base a otra conexión">
      <h2>Copiar base a otra conexión</h2>
      <p v-if="loading" class="note">Leyendo el esquema del origen…</p>
      <p v-else-if="loadErr" class="err">{{ loadErr }}</p>

      <template v-else-if="phase === 'setup'">
        <div class="two">
          <div>
            <label class="cap">Origen (solo se lee)</label>
            <div class="box">{{ srcP?.name ?? source.profileId }} <b v-if="srcP?.prod" class="prodtag">PROD</b> / <b>{{ source.db }}</b></div>
          </div>
          <div>
            <DbPicker id="copy-dst" v-model="dst" label="Destino" :profiles="profiles.filter(p => !p.prod)" skip-system />
            <input v-model="newDb" type="text" class="newdb" placeholder="…o escribe un nombre para crear una base nueva" autocomplete="off" />
          </div>
        </div>

        <div class="opts">
          <label class="check"><input v-model="replace" type="checkbox" /> Reemplazar tablas y módulos que ya existan en el destino (borra sus datos; las claves foráneas de otras tablas hacia ellas se eliminan)</label>
          <label class="check"><input v-model="withModules" type="checkbox" /> Copiar vistas, funciones, procedimientos y triggers ({{ snap?.modules.size ?? 0 }})</label>
          <label>Enmascarar columnas de texto cuyo nombre contenga (separadas por comas; vacío = no enmascarar)</label>
          <input v-model="maskTerms" type="text" autocomplete="off" />
          <p class="note"><template v-if="masked.length">Se enmascararán {{ masked.length }} columnas: {{ masked.slice(0, 8).join(', ') }}{{ masked.length > 8 ? '…' : '' }}. Letras y dígitos se cambian por otros (mismo valor → mismo resultado) y los signos se conservan.</template><template v-else>Ninguna columna se enmascarará: los datos viajan tal cual.</template></p>
          <label>Máximo de filas por tabla (vacío = todas)</label>
          <input v-model="maxRows" type="text" inputmode="numeric" autocomplete="off" class="short" />
        </div>

        <div class="listbar">
          <b>Tablas ({{ chosen.length }} de {{ rows.length }})</b>
          <input v-model="filter" type="text" placeholder="Filtrar…" autocomplete="off" />
          <button @click="setAll(true)">Todas</button><button @click="setAll(false)">Ninguna</button>
        </div>
        <div class="tables">
          <div v-for="r in shown" :key="r.key" class="trow">
            <label class="check"><input v-model="r.on" type="checkbox" /> {{ label(r) }}</label>
            <span class="cnt">{{ r.count.toLocaleString() }} filas</span>
            <label class="check small"><input v-model="r.data" type="checkbox" :disabled="!r.on" /> datos</label>
          </div>
        </div>
        <p class="note">No copia usuarios ni permisos. Los INSERT van por lotes con el valor original de las columnas IDENTITY; las claves foráneas se crean sin validar. Una tabla sin clave única se lee completa en memoria.</p>
        <p v-if="blocked" class="err">{{ blocked }}</p>
      </template>

      <template v-else>
        <p class="status">{{ status }}</p>
        <div v-if="phase === 'running' && rowsTotal" class="bar" :title="`${rowsDone.toLocaleString()} de ~${rowsTotal.toLocaleString()} filas`"><i :style="{ width: Math.min(100, (rowsDone / rowsTotal) * 100) + '%' }" /></div>
        <p v-if="phase === 'running' && rowsTotal" class="note">{{ rowsDone.toLocaleString() }} de ~{{ rowsTotal.toLocaleString() }} filas en total</p>
        <div class="log">
          <div v-for="(l, i) in log" :key="i" :class="l.ok ? 'okl' : 'badl'">{{ l.ok ? '✓' : '⚠' }} {{ l.text }}</div>
        </div>
        <p v-if="phase === 'done'" :class="fails ? 'err' : 'okm'">{{ fails ? `${fails} aviso(s) o error(es): revísalos arriba.` : 'Sin errores.' }}</p>
      </template>

      <footer>
        <template v-if="phase === 'running'"><button @click="stop">Cancelar</button></template>
        <template v-else>
          <button @click="emit('close')">{{ phase === 'done' ? 'Cerrar' : 'Cancelar' }}</button>
          <button v-if="phase === 'setup'" class="primary" :disabled="loading || !!blocked" @click="start">Copiar</button>
        </template>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; width: min(760px, 96vw); max-height: 92vh; padding: 18px 20px; overflow: auto; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
h2 { margin: 0 0 12px; font-size: 16px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.cap { display: block; margin-bottom: 4px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
.box { padding: 5px 8px; border: 1px solid var(--border); border-radius: 5px; background: var(--panel2); }
.newdb { width: 100%; margin-top: 6px; }
.opts { margin-top: 12px; }
.opts > label { display: block; margin: 10px 0 4px; color: var(--muted); }
.opts input[type='text'] { display: block; width: 100%; }
.opts input.short { width: 140px; }
label.check { display: flex; gap: 6px; align-items: flex-start; margin: 8px 0 0; color: inherit; }
label.check.small { color: var(--muted); }
.listbar { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.listbar b { flex: 1; }
.listbar input { width: 160px; }
.tables { max-height: 220px; margin-top: 6px; overflow: auto; border: 1px solid var(--border); border-radius: 5px; }
.trow { display: flex; align-items: center; gap: 10px; padding: 2px 8px; }
.trow:hover { background: var(--hover); }
.trow > label:first-child { flex: 1; margin: 0; min-width: 0; }
.trow .small { margin: 0; }
.cnt { color: var(--muted); font-size: 12px; }
.note { margin: 10px 0 0; color: var(--muted); line-height: 1.45; }
.err { margin: 10px 0 0; color: var(--danger); white-space: pre-wrap; }
.okm { margin: 10px 0 0; color: var(--accent); }
.status { margin: 0 0 8px; }
.bar { height: 6px; border-radius: 3px; background: var(--panel2); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--accent); transition: width 0.2s; }
.log { flex: 1; min-height: 80px; max-height: 50vh; margin-top: 10px; overflow: auto; font: 12px Consolas, monospace; }
.log div { padding: 1px 0; white-space: pre-wrap; }
.okl { color: var(--muted); }
.badl { color: var(--danger); }
.prodtag { margin-left: 6px; padding: 0 6px; border-radius: 3px; background: #b91c1c; color: #fff; font-size: 10px; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
