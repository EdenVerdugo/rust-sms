// Herramientas que la app ofrece al asistente (Claude Code las ve como «mcp__sms__*»). Aquí está la lógica y la política de datos;
// lo que toca la app (catálogo, conexiones, editor) llega inyectado en `ToolDeps`, así se prueba con Node sin DOM ni Tauri.
//
// Política de datos de la conexión:  off = nada sale · schema = estructura (nombres, columnas, definiciones, planes y el SQL del usuario) · data = además filas de muestra.
import type { Catalog, Routine, Table } from '../sql/intellisense.ts'
import { flatten, type Plan } from '../plan.ts'
import { writeFindings } from '../readonly.ts'
import { formatTableMeta, type TableMeta } from '../tablemeta.ts'

export type Policy = 'off' | 'schema' | 'data'
export interface Rows { columns: string[]; rows: (string | number | boolean | null)[][]; truncated: boolean }
export interface LintLine { rule: string; level: string; line: number; title: string }
export interface Related { db: string; schema: string; name: string; type: string; how: string }
/** Objeto ya resuelto: `db` es siempre la base donde está (puede no ser la activa). */
export interface ObjRef { kind: 'table' | 'module'; db: string; schema: string; name: string }

export interface ToolDeps {
  policy: Policy
  prod: boolean
  conn: string
  db: string
  tab(): { sql: string; selection: string; message: string; error: boolean } | null
  /** catálogo de una base del servidor de la pestaña (sin argumento: la base activa); rechaza si no existe o no hay acceso */
  catalog(db?: string): Promise<Catalog>
  /** nombres de las bases del servidor */
  databases(): Promise<string[]>
  definition(o: ObjRef): Promise<string>
  /** ejecuta un SELECT ya validado; el límite de filas lo aplica quien implementa */
  query(sql: string): Promise<Rows>
  confirm(message: string): Promise<boolean>
  lint(sql: string): Promise<LintLine[]>
  plan(sql: string): Promise<Plan>
  /** plan de ejecución REAL: ejecuta la consulta (SELECT) y descarta sus filas; solo trae el plan */
  planReal(sql: string): Promise<Plan>
  /** índices, claves foráneas, restricciones y triggers de una tabla */
  tableMeta(o: { db: string; schema: string; name: string }): Promise<TableMeta>
  /** el panel de resultados de la pestaña activa (null si no hay pestaña) */
  results(): ResultsView | null
  related(o: { db: string; schema: string; name: string }): Promise<{ usedBy: Related[]; uses: Related[] }>
}
/** Lo que muestra el panel de resultados de la pestaña activa (la consulta, sus result sets y los mensajes del servidor). */
export interface ResultsView {
  sets: { columns: string[]; types: string[]; total: number; rows(from: number, to: number): (string | number | boolean | null)[][] }[]
  selected: number
  messages: { text: string; error?: boolean; warn?: boolean }[]
  lastSql: string
  status: string
  running: boolean
  db: string
}
export interface ToolOut { text: string; isError: boolean }

export const MAX_ROWS = 50
export const DEF_LINES = 400 // líneas por defecto de ver_definicion
const MAX_LINES = 1500
const CAP_DEF = 30_000 // tope de caracteres por respuesta de ver_definicion
const CAP_TAB = 20_000
const ok = (text: string): ToolOut => ({ text, isError: false })
const fail = (text: string): ToolOut => ({ text, isError: true })
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (recortado: ${s.length - n} caracteres más)` : s)
const POLICY_TXT: Record<Policy, string> = { off: 'desactivado', schema: 'solo estructura (sin filas de datos)', data: 'estructura y filas de muestra' }
const int = (v: unknown, def: number, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(Number(v)) || def))

interface Found { kind: 'table' | 'view' | 'proc' | 'func'; schema: string; name: string; table?: Table; routine?: Routine }

/** «dbo.Tabla», «[dbo].[Tabla]» o «Tabla» → el objeto del catálogo (tablas y vistas primero, luego rutinas). */
export function findObject(cat: Catalog, name: string): Found | null {
  const parts = name.split('.').map(p => p.trim().replace(/^\[|\]$/g, '')).filter(Boolean)
  if (!parts.length) return null
  const n = parts[parts.length - 1].toLowerCase()
  const sc = parts.length >= 2 ? parts[parts.length - 2].toLowerCase() : ''
  const same = (o: { name: string; schema: string }) => o.name.toLowerCase() === n && (!sc || o.schema.toLowerCase() === sc)
  const t = cat.tables.find(same)
  if (t) return { kind: t.kind === 'View' ? 'view' : 'table', schema: t.schema, name: t.name, table: t }
  const r = cat.routines.find(same)
  return r ? { kind: r.kind === 'Function' ? 'func' : 'proc', schema: r.schema, name: r.name, routine: r } : null
}

/**
 * Un nombre de objeto escrito como en T-SQL: `base.esquema.objeto`, `base..objeto` (esquema por defecto), `esquema.objeto` u `objeto`, con o sin corchetes.
 * `db` vacío = la base activa.
 */
export function splitName(name: string): { db: string; schema: string; name: string } | null {
  const parts = name.trim().split('.').map(p => p.trim().replace(/^\[|\]$/g, ''))
  const obj = parts[parts.length - 1]
  if (!obj) return null
  if (parts.length >= 3) return { db: parts[parts.length - 3], schema: parts[parts.length - 2], name: obj }
  if (parts.length === 2) return { db: '', schema: parts[0], name: obj }
  return { db: '', schema: '', name: obj }
}

interface Located { found: Found; db: string; cat: Catalog }
/** Busca el objeto en la base que diga el nombre (o la activa). Devuelve el objeto o el error listo para el modelo. */
async function locate(name: string, d: ToolDeps): Promise<Located | ToolOut> {
  const sp = splitName(name)
  if (!sp) return fail('Falta «nombre».')
  const db = sp.db || d.db
  let cat: Catalog
  try { cat = await d.catalog(sp.db || undefined) } catch (e) {
    return fail(sp.db ? `No pude leer la base «${sp.db}» (¿existe y hay acceso?): ${e instanceof Error ? e.message : String(e)}. Usa listar_bases para ver las que hay.` : (e instanceof Error ? e.message : String(e)))
  }
  const found = findObject(cat, sp.schema ? `${sp.schema}.${sp.name}` : sp.name)
  return found ? { found, db, cat } : notFound(cat, name, db)
}
const isOut = (x: Located | ToolOut): x is ToolOut => 'isError' in x

const notFound = (cat: Catalog, name: string, db: string): ToolOut => {
  const n = name.split('.').pop()!.replace(/[[\]]/g, '').toLowerCase()
  const near = [...cat.tables.map(t => `${t.schema}.${t.name}`), ...cat.routines.map(r => `${r.schema}.${r.name}`)].filter(x => n.length >= 3 && x.toLowerCase().includes(n.slice(0, Math.max(3, Math.floor(n.length / 2))))).slice(0, 8)
  return fail(`No existe «${name}» en la base «${db}».${near.length ? ` Nombres parecidos: ${near.join(', ')}.` : ' Usa listar_objetos con un filtro para buscarlo.'}`)
}

const cell = (v: string | number | boolean | null) => (v === null ? 'NULL' : String(v).replace(/\s+/g, ' ').slice(0, 200))
const full = (db: string, activa: string, f: { schema: string; name: string }) => `${db !== activa ? db + '.' : ''}${f.schema}.${f.name}`

/** Resumen de un plan. Si es real (la consulta se ejecutó) añade las filas reales de cada operador y dónde la estimación se desvió mucho. */
export function summarizePlan(plan: Plan): string {
  if (!plan.statements.length) return 'El servidor no devolvió operadores.'
  const r0 = (x: number) => Math.round(x).toLocaleString('es')
  return plan.statements.map((s, i) => {
    const all = s.root ? [...flatten(s.root)] : []
    const ops = [...all].sort((a, b) => b.own - a.own).slice(0, 5)
    const lines = [`Sentencia ${i + 1}${s.type ? ` (${s.type})` : ''}: costo estimado ${s.cost.toFixed(4)}${s.estRows !== null ? `, filas estimadas ${r0(s.estRows)}` : ''}${s.dop ? `, DOP ${s.dop}` : ''}`]
    if (s.warnings.length) lines.push(`Avisos del plan: ${s.warnings.join('; ')}`)
    if (ops.length) {
      lines.push('Operadores más caros:')
      for (const o of ops) {
        const real = plan.actual && o.actRows !== null ? `, ${r0(o.actRows)} filas reales${o.actExec !== null && o.actExec > 1 ? ` en ${r0(o.actExec)} ejecuciones` : ''}${o.elapsedMs !== null ? `, ${r0(o.elapsedMs)} ms` : ''}` : ''
        lines.push(`- ${o.physical}${o.logical && o.logical !== o.physical ? ` (${o.logical})` : ''}${o.object ? ` sobre ${o.object}` : ''}: ${o.pct.toFixed(1)} % del costo${o.estRows !== null ? `, ${r0(o.estRows)} filas estimadas` : ''}${real}${o.warnings.length ? `, avisos: ${o.warnings.join('; ')}` : ''}`)
      }
    }
    if (plan.actual) {
      // la estimación se desvía mucho de lo real (≥ 10 veces y con volumen): suele ser estadísticas viejas o un predicado que el optimizador no entiende
      const off = all.filter(o => o.actRows !== null && o.estRows !== null && Math.max(o.actRows, o.estRows) >= 100 && Math.max(o.actRows, o.estRows) / Math.max(1, Math.min(o.actRows, o.estRows)) >= 10)
      if (off.length) {
        lines.push('Estimaciones muy desviadas (estadísticas o predicados que el optimizador no estima bien):')
        for (const o of off.slice(0, 5)) lines.push(`- ${o.physical}${o.object ? ` sobre ${o.object}` : ''}: estimó ${r0(o.estRows!)}, leyó ${r0(o.actRows!)}`)
      }
    }
    for (const m of s.missing) lines.push(`Índice faltante sugerido (impacto ${m.impact.toFixed(1)} %) en ${m.table}: ${m.sql.replace(/\s+/g, ' ')}`)
    return lines.join('\n')
  }).join('\n\n')
}

/** Un trozo de una definición larga: líneas `from`.. (hasta `n` líneas y CAP_DEF caracteres), con el rango y cómo pedir lo que sigue. */
export function pageDefinition(text: string, from: number, n: number): string {
  const lines = text.split('\n')
  if (from > lines.length) return `La definición tiene ${lines.length} líneas: desde_linea=${from} está fuera de rango.`
  let end = Math.min(lines.length, from - 1 + n)
  let body = lines.slice(from - 1, end).join('\n')
  if (body.length > CAP_DEF) { // por caracteres: se corta en el último salto de línea que quepa
    const cut = body.lastIndexOf('\n', CAP_DEF)
    body = body.slice(0, cut > 0 ? cut : CAP_DEF)
    end = from - 1 + body.split('\n').length
  }
  const more = end < lines.length
  return `Líneas ${from}–${end} de ${lines.length}${more ? ` — hay más: vuelve a llamar con desde_linea=${end + 1}` : ' (fin)'}\n${body}`
}

/** Las líneas que contienen `texto` (sin distinguir mayúsculas), con contexto, para no tener que leer una definición entera. */
export function searchDefinition(text: string, needle: string, ctx: number, max: number): string {
  const lines = text.split('\n')
  const n = needle.toLowerCase()
  const hits: number[] = []
  lines.forEach((l, i) => { if (l.toLowerCase().includes(n)) hits.push(i) })
  if (!hits.length) return `«${needle}» no aparece en la definición (${lines.length} líneas).`
  const blocks: [number, number][] = []
  for (const h of hits.slice(0, max)) {
    const a = Math.max(0, h - ctx), b = Math.min(lines.length - 1, h + ctx)
    const last = blocks[blocks.length - 1]
    if (last && a <= last[1] + 1) last[1] = b
    else blocks.push([a, b])
  }
  const out = blocks.map(([a, b]) => lines.slice(a, b + 1).map((l, k) => `${a + k + 1}${hits.includes(a + k) ? ':' : '-'} ${l}`).join('\n'))
  return `${hits.length} línea(s) con «${needle}»${hits.length > max ? ` (se muestran las ${max} primeras)` : ''}; «N:» marca la coincidencia y «N-» el contexto:\n${out.join('\n…\n')}`
}

export async function runTool(name: string, args: Record<string, unknown>, d: ToolDeps): Promise<ToolOut> {
  if (d.policy === 'off') return fail('El asistente está desactivado para esta conexión (en la conexión: «Asistente (Claude)» → «Sin acceso»). No tengo acceso a nada de ella.')
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string).trim() : '')

  switch (name) {
    case 'contexto': {
      const t = d.tab()
      return ok([
        `Conexión: ${d.conn}${d.prod ? ' (PRODUCCIÓN)' : ''} · base: ${d.db || '(sin elegir)'}`,
        `Política de datos de esta conexión: ${POLICY_TXT[d.policy]}.`,
        t ? `Consulta de la pestaña actual:\n${t.sql.trim() ? cap(t.sql, CAP_TAB) : '(vacía)'}` : 'No hay una pestaña abierta.',
        t?.selection.trim() ? `Texto seleccionado en el editor:\n${cap(t.selection, CAP_TAB)}` : '',
        t?.message ? `${t.error ? 'Último error' : 'Último mensaje'} de la pestaña: ${t.message}` : '',
      ].filter(Boolean).join('\n\n'))
    }

    case 'listar_bases': {
      try {
        const dbs = await d.databases()
        return ok(`${dbs.length} base(s) en el servidor (activa: ${d.db || '—'}):\n${dbs.map(x => `${x}${x.toLowerCase() === d.db.toLowerCase() ? ' (activa)' : ''}`).join('\n')}`)
      } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
    }

    case 'listar_objetos': {
      const base = str('base')
      let cat: Catalog
      try { cat = await d.catalog(base || undefined) } catch (e) { return fail(base ? `No pude leer la base «${base}»: ${e instanceof Error ? e.message : String(e)}. Usa listar_bases.` : (e instanceof Error ? e.message : String(e))) }
      const filtro = str('filtro').toLowerCase()
      const tipo = str('tipo')
      const all: { text: string; type: string }[] = [
        ...cat.tables.map(t => ({ text: `${t.schema}.${t.name}`, type: t.kind === 'View' ? 'vista' : 'tabla' })),
        ...cat.routines.map(r => ({ text: `${r.schema}.${r.name}`, type: r.kind === 'Function' ? 'funcion' : 'procedimiento' })),
      ].filter(o => (!filtro || o.text.toLowerCase().includes(filtro)) && (!tipo || o.type === tipo)).sort((a, b) => a.text.localeCompare(b.text))
      if (!all.length) return ok('Sin coincidencias.')
      const shown = all.slice(0, 200)
      return ok(`${all.length} objeto(s) en ${base || d.db}${all.length > shown.length ? ` (se muestran 200; afina con un filtro)` : ''}:\n${shown.map(o => `${o.text} (${o.type})`).join('\n')}`)
    }

    case 'describir_objeto': {
      const nombre = str('nombre')
      if (!nombre) return fail('Falta «nombre».')
      const loc = await locate(nombre, d)
      if (isOut(loc)) return loc
      const { found: f, db } = loc
      if (f.table) {
        const t = f.table
        const cols = t.cols.slice(0, 300).map(c => `- ${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.pk ? ' PK' : ''}${c.identity ? ' IDENTITY' : ''}${c.computed ? ' (calculada)' : ''}`)
        // índices, claves foráneas, restricciones y triggers (solo tablas): lo que hace falta para optimizar y entender el modelo
        let extra = ''
        if (f.kind === 'table' && !t.synonym) {
          try { extra = `\n\n${formatTableMeta(await d.tableMeta({ db, schema: t.schema, name: t.name }))}` } catch (e) { extra = `\n\n(No pude leer índices ni claves foráneas: ${e instanceof Error ? e.message : String(e)})` }
        }
        return ok(`${f.kind === 'view' ? 'Vista' : 'Tabla'} ${full(db, d.db, t)}${t.synonym ? ` (sinónimo de ${t.synonym})` : ''} · ${t.cols.length} columna(s):\n${cols.join('\n') || '(sin columnas)'}${t.cols.length > 300 ? '\n… (más columnas)' : ''}${extra}`)
      }
      const r = f.routine!
      return ok(`${r.kind === 'Function' ? 'Función' : 'Procedimiento'} ${full(db, d.db, r)} · ${r.params.length} parámetro(s):\n${r.params.map(p => `- ${p.name} ${p.type}${p.out ? ' OUTPUT' : ''}`).join('\n') || '(sin parámetros)'}`)
    }

    case 'ver_definicion':
    case 'buscar_en_definicion': {
      const nombre = str('nombre')
      if (!nombre) return fail('Falta «nombre».')
      const needle = str('texto')
      if (name === 'buscar_en_definicion' && !needle) return fail('Falta «texto» (lo que se busca dentro de la definición).')
      const loc = await locate(nombre, d)
      if (isOut(loc)) return loc
      const { found: f, db } = loc
      let text: string
      try { text = await d.definition({ kind: f.kind === 'table' ? 'table' : 'module', db, schema: f.schema, name: f.name }) } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
      return ok(name === 'buscar_en_definicion'
        ? `${full(db, d.db, f)}: ${searchDefinition(text, needle, int(args.contexto, 2, 0, 10), int(args.max, 20, 1, 60))}`
        : `${full(db, d.db, f)} · ${pageDefinition(text, int(args.desde_linea, 1, 1, 1_000_000), int(args.lineas, DEF_LINES, 1, MAX_LINES))}`)
    }

    case 'consultar': {
      if (d.policy !== 'data') return fail('La política de esta conexión no permite que el asistente lea filas de datos (solo estructura). No uses consultar para leer metadatos ni definiciones: para eso están listar_bases, listar_objetos, describir_objeto, ver_definicion (con desde_linea para leer por trozos) y buscar_en_definicion. Si el usuario quiere datos, puede cambiarlo en la conexión («Asistente (Claude)» → «Estructura y filas»).')
      const sql = str('sql')
      if (!sql) return fail('Falta «sql».')
      if (sql.length > 8000) return fail('La consulta es demasiado larga (máximo 8000 caracteres).')
      const w = writeFindings(sql)
      if (w.length) return fail(`Solo se permiten consultas de lectura: ${[...new Set(w.map(h => h.what))].slice(0, 3).join('; ')}. Si hace falta una sentencia que modifique datos, propónla en un bloque de código para que el usuario la revise y la ejecute él.`)
      if (d.prod && !(await d.confirm(`El asistente quiere ejecutar esta consulta en PRODUCCIÓN (${d.conn} / ${d.db}) y leer sus filas:\n\n${cap(sql, 1500)}`))) return fail('El usuario no autorizó esta consulta.')
      try {
        const r = await d.query(sql)
        if (!r.columns.length) return ok('La consulta no devolvió un conjunto de filas.')
        const rows = r.rows.slice(0, MAX_ROWS)
        return ok(`${r.columns.join(' | ')}\n${rows.map(row => row.map(cell).join(' | ')).join('\n') || '(0 filas)'}\n${r.truncated || r.rows.length > MAX_ROWS ? `(solo las primeras ${MAX_ROWS} filas; hay más)` : `(${rows.length} fila(s))`}`)
      } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
    }

    case 'ver_resultados': {
      const rv = d.results()
      if (!rv) return fail('No hay una pestaña abierta.')
      if (!rv.sets.length && !rv.messages.length) return ok(`El panel de resultados está vacío: en esta pestaña no se ha ejecutado nada${rv.running ? ' (hay una ejecución en curso)' : ''}.`)
      const out: string[] = []
      if (rv.lastSql.trim()) out.push(`Última consulta ejecutada${rv.db ? ` (base ${rv.db})` : ''}:\n${cap(rv.lastSql.trim(), 4000)}`)
      out.push(`Estado: ${rv.status || (rv.running ? 'ejecutando…' : 'listo')}`)
      const k = rv.sets.length ? int(args.conjunto, rv.selected + 1, 1, rv.sets.length) - 1 : -1
      if (k >= 0) {
        const ds = rv.sets[k]
        out.push(`Resultado ${k + 1} de ${rv.sets.length}${k === rv.selected ? ' (el que se ve)' : ''}: ${ds.total.toLocaleString('es')} fila(s) · columnas: ${ds.columns.map((c, i) => `${c}${ds.types[i] ? ` (${ds.types[i]})` : ''}`).join(', ')}`)
        if (d.policy === 'data') {
          const from = int(args.desde_fila, 1, 1, Math.max(1, ds.total)), n = int(args.filas, 20, 1, MAX_ROWS)
          const rows = ds.rows(from - 1, from - 1 + n)
          out.push(rows.length ? `Filas ${from}–${from + rows.length - 1} de ${ds.total.toLocaleString('es')} (tal como llegaron, sin el filtro ni el orden de la grilla)${from + rows.length - 1 < ds.total ? `; para seguir usa desde_fila=${from + rows.length}` : ''}:\n${rows.map(r => r.map(cell).join(' | ')).join('\n')}` : '(sin filas)')
        } else out.push('(Las filas no se envían: la política de esta conexión es solo estructura. Puedes seguir con las columnas, el número de filas y los mensajes.)')
      }
      if (rv.messages.length) out.push(`Mensajes del servidor (${rv.messages.length}):\n${rv.messages.slice(0, 30).map(m => `- ${m.error ? '[error] ' : m.warn ? '[aviso] ' : ''}${cap(m.text, 600)}`).join('\n')}${rv.messages.length > 30 ? '\n… (más mensajes)' : ''}`)
      return ok(out.join('\n\n'))
    }

    case 'plan_real': {
      const sql = str('sql')
      if (!sql) return fail('Falta «sql».')
      if (sql.length > 8000) return fail('La consulta es demasiado larga (máximo 8000 caracteres).')
      const w = writeFindings(sql)
      if (w.length) return fail(`El plan real EJECUTA la consulta, así que solo se permite lectura (SELECT): ${[...new Set(w.map(h => h.what))].slice(0, 3).join('; ')}. Para ver el plan de algo que escribe o de un procedimiento usa plan_estimado, que no ejecuta nada.`)
      if (d.prod && !(await d.confirm(`El asistente quiere obtener el PLAN REAL de esta consulta en PRODUCCIÓN (${d.conn} / ${d.db}). Eso la EJECUTA de verdad (las filas se descartan, pero la consulta corre completa y puede tardar o cargar el servidor):\n\n${cap(sql, 1500)}`))) return fail('El usuario no autorizó ejecutar esta consulta.')
      try { return ok(`Plan REAL (la consulta se ejecutó; las filas no se envían):\n${summarizePlan(await d.planReal(sql))}`) } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
    }

    case 'revisar_sql': {
      const sql = str('sql') || d.tab()?.sql || ''
      if (!sql.trim()) return fail('No hay SQL que revisar: la pestaña está vacía y no se dio «sql».')
      const ds = await d.lint(sql)
      return ok(ds.length ? `${ds.length} hallazgo(s):\n${ds.map(x => `- línea ${x.line}: ${x.title} [${x.level}, regla ${x.rule}]`).join('\n')}` : 'El linter no encontró nada.')
    }

    case 'plan_estimado': {
      const sql = str('sql')
      if (!sql) return fail('Falta «sql».')
      try { return ok(summarizePlan(await d.plan(sql))) } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
    }

    case 'donde_se_usa': {
      const nombre = str('nombre')
      if (!nombre) return fail('Falta «nombre».')
      const loc = await locate(nombre, d)
      if (isOut(loc)) return loc
      const { found: f, db } = loc
      try {
        const r = await d.related({ db, schema: f.schema, name: f.name })
        const fmt = (x: Related) => `- ${x.db !== db ? x.db + '.' : ''}${x.schema ? x.schema + '.' : ''}${x.name}${x.type ? ` (${x.type.replace(/^SQL_/, '').replace(/_/g, ' ').toLowerCase()})` : ''}${x.how && x.how !== 'dependencia' ? ` · ${x.how}` : ''}`
        return ok(`${full(db, d.db, f)}\nLo usan (${r.usedBy.length}):\n${r.usedBy.map(fmt).join('\n') || '(nadie, según el catálogo)'}\n\nUsa (${r.uses.length}):\n${r.uses.map(fmt).join('\n') || '(nada)'}`)
      } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
    }

    default:
      return fail(`Herramienta desconocida: ${name}`)
  }
}

/** Instrucciones de sistema del asistente (se añaden a las del CLI). */
export const SYSTEM_PROMPT = `Eres el asistente de SQL Server integrado en rust-sms, un cliente de escritorio para SQL Server. Hablas con una persona que desarrolla y administra bases de datos.

Cómo trabajar:
- Responde en español, claro y breve. No repitas la pregunta.
- Tienes herramientas (mcp__sms__*) que leen la conexión y las bases del servidor: contexto, ver_resultados, listar_bases, listar_objetos, describir_objeto, ver_definicion, buscar_en_definicion, consultar, revisar_sql, plan_estimado, plan_real y donde_se_usa. Úsalas en vez de suponer. Si la pregunta es sobre «esta consulta» o «esta pestaña», empieza con contexto.
- Los objetos de otras bases se nombran como en T-SQL: base.esquema.objeto o base..objeto (esquema por defecto). Funcionan en describir_objeto, ver_definicion, buscar_en_definicion y donde_se_usa; listar_objetos acepta «base». Si un nombre del SQL lleva prefijo de base, úsalo tal cual.
- Una definición larga se lee por trozos: ver_definicion devuelve un rango de líneas e indica el desde_linea para continuar. Para localizar algo concreto dentro de una definición grande usa buscar_en_definicion en vez de leerla entera.
- NO uses consultar para leer metadatos ni definiciones (OBJECT_DEFINITION, sys.*, INFORMATION_SCHEMA): para eso están las otras herramientas, y consultar puede estar desactivada en la conexión.
- Antes de escribir una consulta sobre tablas, comprueba nombres y columnas con describir_objeto o listar_objetos. No inventes nombres.
- NO puedes modificar nada. Toda sentencia que cambie datos o esquema (INSERT, UPDATE, DELETE, DDL…) la propones en un bloque \`\`\`sql para que la persona la revise y la ejecute; adviértele de lo que afecta, de si falta WHERE o conviene una transacción.
- Propón el SQL en un solo bloque \`\`\`sql con el script completo, listo para pegar en el editor (T-SQL, nombres con esquema).
- consultar solo lee (máximo 50 filas). Si una herramienta dice que la política de la conexión no lo permite, explícalo y sigue sin esos datos.
- Para optimizar: describir_objeto da columnas, índices (con su uso), claves foráneas y filas estimadas de una tabla; plan_estimado no ejecuta nada; plan_real ejecuta la consulta (solo SELECT) y trae las filas reales de cada operador, útil cuando la estimación puede estar desviada; revisar_sql pasa el linter. Explica el porqué de cada cambio.
- Si la pregunta es sobre lo que se ve en pantalla («por qué falló», «qué devolvió»), usa ver_resultados: trae la última consulta, los mensajes y errores del servidor y, si la política lo permite, las filas.
- Si no estás seguro de algo, o no pudiste leer una parte, dilo; no afirmes lo que no verificaste con las herramientas.`
