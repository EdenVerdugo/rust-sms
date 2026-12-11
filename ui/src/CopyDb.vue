<script setup lang="ts">
// Copiar una base a otra conexión (p. ej. producción → desarrollo) leyendo por una y escribiendo por la otra: no hace falta acceso al disco de los servidores.
// Crea las tablas, carga los datos por páginas (con máscara opcional en columnas de texto) y al final agrega índices, claves foráneas, CHECK y módulos.
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { cancel, closeTab, execute, listProfiles, run as stream, type Profile } from './api'
import { BATCH_CHARS, MAX_BATCH, MIN_BATCH, MAX_STMT_ROWS, PAGE, copyCols, columnHint, countSql, probeSql, whereError, dropTableSql, ensureSchema, fmtSize, insertSql, makeMasker, maskedColumns, orderModules, pageKey, pageSize, pageSql, parseBatch, rowChars, sortTables, tableExistsSql, type SortKey } from './copydb'
import DbPicker from './DbPicker.vue'
import type { Target } from './multi'
import { buildSnapshot, schemaSql, type Snapshot } from './schemacmp'
import { alterFromCreate, fullName, scriptCreateTableOnly, scriptTableExtras, type TableDdl } from './scriptgen'

const props = defineProps<{ source: Target }>()
const emit = defineEmits<{ close: [] }>()

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")
const S = '_copy::src', D = '_copy::dst', M = '_copy::mst'

// where: filtro (condición WHERE) de las filas a copiar; wcount: filas que lo cumplen, tras «Probar y contar» (null = sin contar); open: editor del filtro abierto
interface Row { key: string; ddl: TableDdl; count: number; mb: number; on: boolean; data: boolean; where: string; wcount: number | null; open: boolean; busy: boolean; werr: string }
interface Info { dataMb: number; logMb: number; collation: string; compat: string; recovery: string }
const info = ref<Info | null>(null)
const batch = ref(String(PAGE)) // filas por lote (lectura e INSERT); lo recomendado sirve para la mayoría de redes
const batchN = computed(() => parseBatch(batch.value) ?? PAGE)
const mini = ref(false) // segundo plano: el diálogo se reduce a una tarjeta y se puede seguir trabajando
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
const limitN = computed(() => (maxRows.value && Number(maxRows.value) > 0 ? Number(maxRows.value) : Infinity))
// lo que de verdad se copiará de una tabla: nada si no está marcada o sin «datos» (solo estructura); con tope de filas, la parte proporcional del peso
// con filtro contado, las filas son las que lo cumplen y el peso se escala igual; sin contar, el filtro no se estima (queda el total como cota)
const baseRows = (r: Row) => (r.where.trim() && r.wcount !== null ? r.wcount : r.count)
const effRows = (r: Row) => (r.on && r.data ? Math.min(baseRows(r), limitN.value) : 0)
const effMb = (r: Row) => {
  if (!r.on || !r.data || !r.count) return r.on && r.data ? r.mb : 0
  return (r.mb * Math.min(baseRows(r), limitN.value)) / r.count
}
const rowsTotal = computed(() => rows.value.reduce((a, r) => a + effRows(r), 0))
const log = ref<{ ok: boolean; text: string }[]>([])
let cancelled = false

const srcP = computed(() => profiles.value.find(p => p.id === props.source.profileId))
const dstP = computed(() => profiles.value.find(p => p.id === dst.value?.profileId))
const dstDb = computed(() => newDb.value.trim() || dst.value?.db || '')
const sortKey = ref<SortKey>('name')
const sortDir = ref<1 | -1>(1)
const sortBy = (k: SortKey) => { if (sortKey.value === k) sortDir.value = sortDir.value === 1 ? -1 : 1; else { sortKey.value = k; sortDir.value = k === 'name' ? 1 : -1 } } // filas y peso: primero las más grandes
const arrow = (k: SortKey) => (sortKey.value === k ? (sortDir.value === 1 ? ' ▲' : ' ▼') : '')
const shown = computed(() => sortTables(rows.value, sortKey.value, sortDir.value).filter(r => r.ddl.name.toLowerCase().includes(filter.value.toLowerCase()) || r.ddl.schema.toLowerCase().includes(filter.value.toLowerCase())))
const chosen = computed(() => rows.value.filter(r => r.on))
const masked = computed(() => chosen.value.filter(r => r.data).flatMap(r => maskedColumns(r.ddl, maskTerms.value).map(i => `${r.ddl.name}.${copyCols(r.ddl)[i].name}`)))
const label = (r: Row) => `${r.ddl.schema}.${r.ddl.name}`
const totalRows = computed(() => rows.value.reduce((a, r) => a + r.count, 0))
const totalMb = computed(() => rows.value.reduce((a, r) => a + r.mb, 0))
const biggest = computed(() => [...rows.value].sort((a, b) => b.mb - a.mb).slice(0, 5).filter(r => r.mb > 0))
const copyMb = computed(() => rows.value.reduce((a, r) => a + effMb(r), 0))
const dataTables = computed(() => chosen.value.filter(r => r.data).length)
const copyRows = computed(() => rowsTotal.value)

const blocked = computed(() => {
  if (!dst.value || !dstDb.value) return 'Elige la conexión y la base destino.'
  if (/[\]'"]/.test(dstDb.value)) return 'Nombre de base inválido.'
  if (dstP.value?.prod) return 'El destino es PRODUCCIÓN: no se copia hacia ahí.'
  if (dstP.value?.read_only) return 'El destino es de solo lectura.'
  if (dst.value.profileId === props.source.profileId && dstDb.value.toLowerCase() === props.source.db.toLowerCase()) return 'El origen y el destino son la misma base.'
  if (maxRows.value && !(Number(maxRows.value) > 0)) return 'El tope de filas debe ser un número positivo (o vacío para todas).'
  for (const r of chosen.value) { const e = r.data && whereError(r.where); if (e) return `Filtro de ${label(r)}: ${e}` }
  if (parseBatch(batch.value) === null) return `El tamaño de lote debe ser un entero entre ${MIN_BATCH} y ${MAX_BATCH.toLocaleString()}.`
  if (!chosen.value.length && !withModules.value) return 'No hay nada que copiar.'
  return ''
})

onMounted(async () => {
  try {
    profiles.value = (await listProfiles()).profiles
    const db = props.source.db, id = props.source.profileId
    const D_ = q(db), T_ = `${D_}.sys.tables t JOIN ${D_}.sys.schemas s ON s.schema_id = t.schema_id`
    const [sets, counts, files, meta] = await Promise.all([
      execute(S, schemaSql(db), db, undefined, id),
      // filas y tamaño por tabla; sin VIEW DATABASE STATE se cae a las filas de sys.partitions (sin tamaño)
      execute(S, `SELECT s.name, t.name, SUM(CASE WHEN ps.index_id IN (0, 1) THEN ps.row_count END), SUM(ps.reserved_page_count) * 8.0 / 1024 FROM ${T_} JOIN ${D_}.sys.dm_db_partition_stats ps ON ps.object_id = t.object_id WHERE t.is_ms_shipped = 0 GROUP BY s.name, t.name`, db, undefined, id)
        .catch(() => execute(S, `SELECT s.name, t.name, SUM(p.rows), 0 FROM ${T_} JOIN ${D_}.sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) WHERE t.is_ms_shipped = 0 GROUP BY s.name, t.name`, db, undefined, id)).catch(() => []),
      execute(S, `SELECT SUM(CASE WHEN type = 0 THEN size END) * 8.0 / 1024, SUM(CASE WHEN type = 1 THEN size END) * 8.0 / 1024 FROM ${D_}.sys.database_files`, db, undefined, id).catch(() => []),
      execute(S, `SELECT collation_name, compatibility_level, recovery_model_desc FROM sys.databases WHERE name = N'${lit(db)}'`, db, undefined, id).catch(() => []),
    ])
    snap.value = buildSnapshot(db, sets)
    const n = new Map((counts[0]?.rows ?? []).map(r => [`${r[0]}.${r[1]}`.toLowerCase(), { rows: Number(r[2]), mb: Number(r[3] ?? 0) }]))
    rows.value = [...snap.value.tables].sort(([a], [b]) => a.localeCompare(b)).map(([key, ddl]) => ({ key, ddl, count: n.get(key)?.rows ?? 0, mb: n.get(key)?.mb ?? 0, on: true, data: true, where: '', wcount: null, open: false, busy: false, werr: '' }))
    const f = files[0]?.rows[0], m = meta[0]?.rows[0]
    if (f || m) info.value = { dataMb: Number(f?.[0] ?? 0), logMb: Number(f?.[1] ?? 0), collation: String(m?.[0] ?? ''), compat: String(m?.[1] ?? ''), recovery: String(m?.[2] ?? '') }
  } catch (e) { loadErr.value = String(e) } finally { loading.value = false }
})
onUnmounted(() => { for (const t of [S, D, M]) void closeTab(t) })

const setAll = (on: boolean) => { for (const r of shown.value) r.on = on }

/** «Probar y contar»: valida el filtro en el origen y cuenta las filas que lo cumplen (una consulta; en tablas grandes puede tardar). */
async function testFilter(r: Row) {
  r.werr = ''; r.wcount = null
  const w = r.where.trim()
  if (!w) return
  r.werr = whereError(w) ?? ''
  if (r.werr) return
  r.busy = true
  try {
    const [rs] = await execute(S, countSql(r.ddl, w), props.source.db, undefined, props.source.profileId)
    r.wcount = Number(rs.rows[0][0])
  } catch (e) {
    const msg = String(e)
    // «nombre de columna no válido»: se muestra qué columnas tiene realmente esa tabla en el origen (y si es cuestión de mayúsculas)
    if (!/Msg 207\b|nombre de columna|Invalid column/i.test(msg)) r.werr = msg
    else {
      const cur = await execute(S, 'SELECT DB_NAME()', props.source.db, undefined, props.source.profileId).then(x => String(x[0]?.rows[0]?.[0] ?? '?'), () => '?') // base en la que corrió de verdad
      r.werr = `${msg}\nTabla consultada: ${fullName(r.ddl.schema, r.ddl.name)} · la conexión estaba en la base «${cur}»${cur.toLowerCase() === props.source.db.toLowerCase() ? '' : ` (¡no es «${props.source.db}»!)`}. ${columnHint(w, r.ddl.columns.map(c => c.name), /_CS_/i.test(info.value?.collation ?? ''))}`
    }
  } finally { r.busy = false }
}
const addColumn = (r: Row, name: string) => { r.where = `${r.where.trim() ? r.where.trimEnd() + ' ' : ''}${/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : q(name)}`; editFilter(r) }
const editFilter = (r: Row) => { r.wcount = null; r.werr = '' } // al editar, el conteo anterior ya no vale
const filtered = computed(() => chosen.value.filter(r => r.data && r.where.trim()).length)
const say = (ok: boolean, text: string) => log.value.push({ ok, text })

async function start() {
  if (blocked.value || !snap.value) return
  phase.value = 'running'; cancelled = false; log.value = []; rowsDone.value = 0
  const B = batchN.value
  const sId = props.source.profileId, dId = dst.value!.profileId, sDb = props.source.db, tDb = dstDb.value
  const run = (sql: string) => execute(D, sql, tDb, undefined, dId)
  const limit = maxRows.value ? Number(maxRows.value) : Infinity
  const mask = makeMasker()
  try {
    // ---- filtros: se compilan en el origen antes de tocar el destino (una columna mal escrita no debe dejar la copia a medias)
    for (const r of chosen.value.filter(r => r.data && r.where.trim())) {
      status.value = `Validando el filtro de ${label(r)}…`
      try { await execute(S, probeSql(r.ddl, r.where), sDb, undefined, sId) } catch (e) { throw new Error(`Filtro de ${label(r)}: ${e}`) }
    }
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
      const m = r.ddl, cols = copyCols(m), keys = pageKey(m), page = pageSize(m, B)
      const maskIdx = new Set(maskedColumns(m, maskTerms.value))
      let copied = 0
      const where = `Copiando ${label(r)} (${n + 1} de ${withData.length})`
      const progress = () => { status.value = `${where} · ${copied.toLocaleString()}${r.count ? ` de ${r.count.toLocaleString()}` : ''} filas` }
      const write = async (rows: unknown[][], types: string[]) => {
        const out = maskIdx.size ? rows.map(x => x.map((v, i) => (maskIdx.has(i) ? mask(v as never) : v))) : rows
        for (const sql of insertSql(m, out as never, types, Math.min(B, MAX_STMT_ROWS))) { if (cancelled) return; await run(sql) }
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
            const [rs] = await execute(S, pageSql(m, keys, last, top, r.where), sDb, undefined, sId)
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
            await stream(S, pageSql(m, null, null, Number.isFinite(limit) ? limit : undefined, r.where), e => {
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
        say(!cancelled, `${label(r)}: ${copied.toLocaleString()} filas${cancelled ? ' (cancelado)' : ''}${r.where.trim() ? ' · con filtro' : ''}${maskIdx.size ? ` · ${maskIdx.size} columna(s) enmascarada(s)` : ''}`)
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
const miniTitle = computed(() => (phase.value === 'setup' ? `Copiar «${props.source.db}»${dstDb.value ? ` → «${dstDb.value}»` : ''} (sin iniciar)` : phase.value === 'running' ? `Copiando a «${dstDb.value}»` : `Copia a «${dstDb.value}» terminada`))
const setupSummary = computed(() => (loading.value ? 'Leyendo el esquema del origen…' : `${chosen.value.length} de ${rows.value.length} tablas${filtered.value ? ` · ${filtered.value} con filtro` : ''} — la configuración se conserva`))
const pct = computed(() => (rowsTotal.value ? Math.min(100, (rowsDone.value / rowsTotal.value) * 100) : 0))
defineExpose({ expand: () => { mini.value = false } })
</script>

<template>
  <div v-if="mini" :class="['mini', { bad: phase === 'done' && fails, good: phase === 'done' && !fails }]" role="status" aria-label="Copiar base a otra conexión">
    <div class="mt"><b :title="miniTitle">{{ miniTitle }}</b><button class="ghost" title="Ampliar" aria-label="Ampliar" @click="mini = false">⤢</button></div>
    <p class="status">{{ phase === 'setup' ? setupSummary : status }}</p>
    <div v-if="phase === 'running' && rowsTotal" class="bar"><i :style="{ width: pct + '%' }" /></div>
    <p v-if="phase === 'running' && rowsTotal" class="note">{{ rowsDone.toLocaleString() }} de ~{{ rowsTotal.toLocaleString() }} filas ({{ Math.round(pct) }} %)</p>
    <p v-if="phase === 'done'" :class="fails ? 'err' : 'okm'">{{ fails ? `${fails} aviso(s) o error(es)` : 'Sin errores.' }}</p>
    <div class="mbtn">
      <template v-if="phase === 'setup'"><button title="Descarta lo configurado (destino, filtros, opciones)" @click="emit('close')">Descartar</button><button class="primary" @click="mini = false">Continuar</button></template>
      <template v-else-if="phase === 'running'"><button @click="mini = false">Ampliar</button><button @click="stop">Cancelar</button></template>
      <template v-else><button @click="mini = false">Ver registro</button><button @click="emit('close')">Cerrar</button></template>
    </div>
  </div>
  <!-- v-show y no v-if: al minimizar se conserva todo (filtros, scroll, destino elegido) -->
  <div v-show="!mini" class="overlay">
    <div class="dialog" role="dialog" aria-label="Copiar base a otra conexión">
      <div class="hd"><h2>Copiar base a otra conexión</h2><button class="ghost" title="Minimizar: sigue aquí abajo a la derecha y puedes seguir trabajando; vuelve con «Continuar»" aria-label="Minimizar" @click="mini = true">–</button></div>
      <div class="body">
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

        <div v-if="info || rows.length" class="info">
          <div v-if="info"><b>Tamaño:</b> datos {{ fmtSize(info.dataMb) }} · log {{ fmtSize(info.logMb) }} (archivos)<template v-if="totalMb"> · ≈ {{ fmtSize(totalMb) }} en tablas e índices</template></div>
          <div><b>Contenido:</b> {{ rows.length }} tablas · {{ totalRows.toLocaleString() }} filas · {{ snap?.modules.size ?? 0 }} módulos (vistas, funciones, procedimientos, triggers)</div>
          <div v-if="info?.collation"><b>Colación:</b> {{ info.collation }} · compatibilidad {{ info.compat }} · recuperación {{ info.recovery }}</div>
          <div v-if="biggest.length"><b>Más grandes:</b> {{ biggest.map(r => `${r.ddl.name} (${fmtSize(r.mb)})`).join(', ') }}</div>
        </div>

        <div class="opts">
          <label class="check"><input v-model="replace" type="checkbox" /> Reemplazar tablas y módulos que ya existan en el destino (borra sus datos; las claves foráneas de otras tablas hacia ellas se eliminan)</label>
          <label class="check"><input v-model="withModules" type="checkbox" /> Copiar vistas, funciones, procedimientos y triggers ({{ snap?.modules.size ?? 0 }})</label>
          <label>Enmascarar columnas de texto cuyo nombre contenga (separadas por comas; vacío = no enmascarar)</label>
          <input v-model="maskTerms" type="text" autocomplete="off" />
          <p class="note"><template v-if="masked.length">Se enmascararán {{ masked.length }} columnas: {{ masked.slice(0, 8).join(', ') }}{{ masked.length > 8 ? '…' : '' }}. Letras y dígitos se cambian por otros (mismo valor → mismo resultado) y los signos se conservan.</template><template v-else>Ninguna columna se enmascarará: los datos viajan tal cual.</template></p>
          <label>Máximo de filas por tabla (vacío = todas)</label>
          <input v-model="maxRows" type="text" inputmode="numeric" autocomplete="off" class="short" />
          <label>Filas por lote (recomendado {{ PAGE }}; de {{ MIN_BATCH }} a {{ MAX_BATCH.toLocaleString() }})</label>
          <input v-model="batch" type="text" inputmode="numeric" autocomplete="off" class="short" />
          <p class="note">Cada lote es una lectura en el origen y sus INSERT en el destino (máx. {{ MAX_STMT_ROWS }} filas por INSERT). Más grande = menos viajes de red pero más memoria; en redes lentas o tablas anchas, baja el valor. Las tablas con imágenes o texto largo usan la décima parte.</p>
        </div>

        <div class="listbar">
          <b>Tablas ({{ chosen.length }} de {{ rows.length }})</b>
          <input v-model="filter" type="text" placeholder="Filtrar…" autocomplete="off" />
          <button @click="setAll(true)">Todas</button><button @click="setAll(false)">Ninguna</button>
        </div>
        <div class="tables">
          <div class="trow thead">
            <button class="th name" :title="'Ordenar por nombre'" @click="sortBy('name')">Tabla{{ arrow('name') }}</button>
            <button class="th num" title="Ordenar por filas" @click="sortBy('rows')">Filas{{ arrow('rows') }}</button>
            <button class="th num" title="Ordenar por peso (datos e índices)" @click="sortBy('mb')">Peso{{ arrow('mb') }}</button>
            <span class="dat">datos</span>
          </div>
          <template v-for="r in shown" :key="r.key">
            <div class="trow">
              <label class="check"><input v-model="r.on" type="checkbox" /> {{ label(r) }}</label>
              <button :class="['fbtn', { on: r.where.trim() }]" :disabled="!r.on || !r.data" title="Filtro: solo se copian las filas que cumplan una condición WHERE" @click="r.open = !r.open">filtro{{ r.where.trim() ? ' •' : '' }}</button>
              <span :class="['cnt', 'num', { filt: r.where.trim() && r.wcount !== null }]" :title="r.where.trim() ? (r.wcount !== null ? `Cumplen el filtro: ${r.wcount.toLocaleString()} de ${r.count.toLocaleString()}` : 'Con filtro sin contar: se muestra el total de la tabla') : ''">{{ (r.where.trim() && r.wcount !== null ? r.wcount : r.count).toLocaleString() }}</span>
              <span :class="['cnt', 'num', { off: !effMb(r) }]" :title="r.mb ? `Peso en el origen: ${fmtSize(r.mb)}` : ''">{{ !r.on ? '' : !r.data ? 'solo estructura' : r.mb ? fmtSize(effMb(r)) : '' }}</span>
              <label class="check small dat"><input v-model="r.data" type="checkbox" :disabled="!r.on" /></label>
            </div>
            <div v-if="r.open && r.on && r.data" class="wrow">
              <span class="kw">WHERE</span>
              <input v-model="r.where" type="text" autocomplete="off" spellcheck="false" placeholder="Alta >= '2026-01-01'   ·   ClienteId IN (SELECT Id FROM dbo.Cliente WHERE Activo = 1)" @input="editFilter(r)" @keydown.enter="testFilter(r)" />
              <button :disabled="r.busy || !r.where.trim()" @click="testFilter(r)">{{ r.busy ? 'Contando…' : 'Probar y contar' }}</button>
              <span v-if="r.wcount !== null && !r.werr" class="okm">{{ r.wcount.toLocaleString() }} de {{ r.count.toLocaleString() }} filas</span>
              <span v-if="r.werr" class="err">{{ r.werr }}</span>
              <div class="chips"><span class="kw">columnas</span><button v-for="c in r.ddl.columns" :key="c.name" class="chip" :title="c.type" @click="addColumn(r, c.name)">{{ c.name }}</button></div>
            </div>
          </template>
        </div>
        <div class="tsum"><b>A copiar:</b> {{ chosen.length }} tablas ({{ dataTables }} con datos{{ filtered ? `, ${filtered} con filtro` : '' }}) · {{ copyRows.toLocaleString() }} filas<template v-if="copyMb"> · ≈ {{ fmtSize(copyMb) }}</template> <span class="muted">— el tiempo depende de la red</span></div>
        <p class="note">No copia usuarios ni permisos. Los INSERT van por lotes con el valor original de las columnas IDENTITY; las claves foráneas se crean sin validar. Una tabla sin clave única se lee en streaming y, si el destino es más lento que el origen, las filas pendientes se acumulan en memoria.</p>
        <p v-if="blocked" class="err">{{ blocked }}</p>
      </template>

      <template v-else>
        <p class="status">{{ status }}</p>
        <div v-if="phase === 'running' && rowsTotal" class="bar" :title="`${rowsDone.toLocaleString()} de ~${rowsTotal.toLocaleString()} filas`"><i :style="{ width: Math.min(100, (rowsDone / rowsTotal) * 100) + '%' }" /></div>
        <p v-if="phase === 'running' && rowsTotal" class="note">{{ rowsDone.toLocaleString() }} de ~{{ rowsTotal.toLocaleString() }} filas en total ({{ Math.round(pct) }} %)</p>
        <div class="log">
          <div v-for="(l, i) in log" :key="i" :class="l.ok ? 'okl' : 'badl'">{{ l.ok ? '✓' : '⚠' }} {{ l.text }}</div>
        </div>
        <p v-if="phase === 'done'" :class="fails ? 'err' : 'okm'">{{ fails ? `${fails} aviso(s) o error(es): revísalos arriba.` : 'Sin errores.' }}</p>
      </template>

      <footer>
        <template v-if="phase === 'running'"><button title="Sigue copiando en una tarjeta abajo a la derecha y puedes seguir trabajando" @click="mini = true">Segundo plano</button><button @click="stop">Cancelar</button></template>
        <template v-else>
          <button @click="emit('close')">{{ phase === 'done' ? 'Cerrar' : 'Cancelar' }}</button>
          <button v-if="phase === 'setup'" class="primary" :disabled="loading || !!blocked" @click="start">Copiar</button>
        </template>
      </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; background: var(--overlay); }
.dialog { display: flex; flex-direction: column; width: min(760px, 96vw); max-height: 92vh; overflow: hidden; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 40px #000a; }
/* el encabezado queda fijo (el botón de minimizar siempre a la mano) y scrollea solo el cuerpo */
.body { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; padding: 12px 20px 18px; overflow: auto; }
.body > * { flex: none; } /* si no, al crecer el contenido la lista de tablas se encoge hasta desaparecer */
.hd { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 8px; margin: 0; padding: 14px 20px 10px; border-bottom: 1px solid var(--border); }
.hd h2 { margin: 0; }
.hd button { padding: 0 10px; font-size: 16px; line-height: 1.3; }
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
.tables { min-height: 120px; max-height: 260px; margin-top: 6px; overflow: auto; border: 1px solid var(--border); border-radius: 5px; }
.trow { display: flex; align-items: center; gap: 10px; padding: 2px 8px; }
.trow:hover { background: var(--hover); }
.trow > label:first-child { flex: 1; margin: 0; min-width: 0; }
.trow .small { margin: 0; }
.cnt { color: var(--muted); font-size: 12px; }
.num { width: 96px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-align: right; }
.num.off { font-size: 11px; opacity: 0.7; }
.num.filt { color: var(--accent); }
.fbtn { padding: 0 8px; border: 1px solid var(--border); border-radius: 10px; background: none; color: var(--muted); font-size: 11px; cursor: pointer; }
.fbtn.on { border-color: var(--accent); color: var(--accent); }
.fbtn:disabled { opacity: 0.4; cursor: default; }
.wrow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 4px 8px 6px 26px; background: var(--panel2); border-bottom: 1px solid var(--border); }
.wrow .kw { color: var(--muted); font: 600 11px Consolas, monospace; }
.wrow input { flex: 1; min-width: 200px; font: 12px Consolas, monospace; }
.wrow .okm { margin: 0; font-size: 12px; }
.wrow .err { flex-basis: 100%; margin: 0; font-size: 12px; }
.chips { display: flex; flex-basis: 100%; flex-wrap: wrap; gap: 4px; max-height: 58px; overflow: auto; }
.chips .kw { align-self: center; }
.chip { padding: 0 6px; border: 1px solid var(--border); border-radius: 8px; background: none; color: var(--muted); font: 11px Consolas, monospace; cursor: pointer; }
.chip:hover { border-color: var(--accent); color: inherit; }
.tsum { margin-top: 6px; font-size: 12.5px; }
.tsum .muted { color: var(--muted); }
.dat { width: 44px; margin: 0; justify-content: center; text-align: center; color: var(--muted); font-size: 12px; }
.thead { position: sticky; top: 0; z-index: 1; padding-top: 3px; padding-bottom: 3px; background: var(--panel2); border-bottom: 1px solid var(--border); }
.thead:hover { background: var(--panel2); }
.th { padding: 0; border: 0; background: none; color: var(--muted); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.th.name { flex: 1; text-align: left; }
.th:hover { color: inherit; }
.note { margin: 10px 0 0; color: var(--muted); line-height: 1.45; }
.err { margin: 10px 0 0; color: var(--danger); white-space: pre-wrap; }
.okm { margin: 10px 0 0; color: var(--accent); }
.status { margin: 0 0 8px; }
.info { display: grid; gap: 3px; margin-top: 12px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 5px; background: var(--panel2); font-size: 12.5px; line-height: 1.45; }
.info b { color: var(--muted); font-weight: 600; }
.info .sel { margin-top: 3px; padding-top: 4px; border-top: 1px solid var(--border); }
.mini { position: fixed; right: 16px; bottom: 40px; z-index: 60; width: min(330px, 92vw); padding: 10px 12px; background: var(--panel); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 8px; box-shadow: 0 6px 24px #0008; font-size: 12.5px; }
.mini.bad { border-left-color: var(--danger); }
.mini.good { border-left-color: #16a34a; }
.mini .mt { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.mini .mt b { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.mini .status { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); }
.mini .note, .mini .err, .mini .okm { margin: 6px 0 0; }
.mbtn { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
.bar { height: 6px; border-radius: 3px; background: var(--panel2); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--accent); transition: width 0.2s; }
.log { flex: 1; min-height: 80px; max-height: 50vh; margin-top: 10px; overflow: auto; font: 12px Consolas, monospace; }
.log div { padding: 1px 0; white-space: pre-wrap; }
.okl { color: var(--muted); }
.badl { color: var(--danger); }
.prodtag { margin-left: 6px; padding: 0 6px; border-radius: 3px; background: #b91c1c; color: #fff; font-size: 10px; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
