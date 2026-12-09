// Herramientas que la app ofrece al asistente (Claude Code las ve como «mcp__sms__*»). Aquí está la lógica y la política de datos;
// lo que toca la app (catálogo, conexiones, editor) llega inyectado en `ToolDeps`, así se prueba con Node sin DOM ni Tauri.
//
// Política de datos de la conexión:  off = nada sale · schema = estructura (nombres, columnas, definiciones, planes y el SQL del usuario) · data = además filas de muestra.
import type { Catalog, Routine, Table } from '../sql/intellisense.ts'
import { flatten, type Plan } from '../plan.ts'
import { writeFindings } from '../readonly.ts'

export type Policy = 'off' | 'schema' | 'data'
export interface Rows { columns: string[]; rows: (string | number | boolean | null)[][]; truncated: boolean }
export interface LintLine { rule: string; level: string; line: number; title: string }
export interface Related { db: string; schema: string; name: string; type: string; how: string }
export interface ObjRef { kind: 'table' | 'module'; schema: string; name: string }

export interface ToolDeps {
  policy: Policy
  prod: boolean
  conn: string
  db: string
  tab(): { sql: string; selection: string; message: string; error: boolean } | null
  catalog(): Promise<Catalog>
  definition(o: ObjRef): Promise<string>
  /** ejecuta un SELECT ya validado; el límite de filas lo aplica quien implementa */
  query(sql: string): Promise<Rows>
  confirm(message: string): Promise<boolean>
  lint(sql: string): Promise<LintLine[]>
  plan(sql: string): Promise<Plan>
  related(o: { schema: string; name: string }): Promise<{ usedBy: Related[]; uses: Related[] }>
}
export interface ToolOut { text: string; isError: boolean }

export const MAX_ROWS = 50
const CAP_DEF = 30_000
const CAP_TAB = 20_000
const ok = (text: string): ToolOut => ({ text, isError: false })
const fail = (text: string): ToolOut => ({ text, isError: true })
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (recortado: ${s.length - n} caracteres más)` : s)
const POLICY_TXT: Record<Policy, string> = { off: 'desactivado', schema: 'solo estructura (sin filas de datos)', data: 'estructura y filas de muestra' }
const TYPE_TXT = { table: 'tabla', view: 'vista', proc: 'procedimiento', func: 'funcion' } as const

interface Found { kind: keyof typeof TYPE_TXT; schema: string; name: string; table?: Table; routine?: Routine }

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

const notFound = (cat: Catalog, name: string): ToolOut => {
  const n = name.split('.').pop()!.replace(/[[\]]/g, '').toLowerCase()
  const near = [...cat.tables.map(t => `${t.schema}.${t.name}`), ...cat.routines.map(r => `${r.schema}.${r.name}`)].filter(x => n.length >= 3 && x.toLowerCase().includes(n.slice(0, Math.max(3, Math.floor(n.length / 2))))).slice(0, 8)
  return fail(`No existe «${name}» en esta base.${near.length ? ` Nombres parecidos: ${near.join(', ')}.` : ' Usa listar_objetos con un filtro para buscarlo.'}`)
}

const cell = (v: string | number | boolean | null) => (v === null ? 'NULL' : String(v).replace(/\s+/g, ' ').slice(0, 200))

export function summarizePlan(plan: Plan): string {
  if (!plan.statements.length) return 'El servidor no devolvió operadores.'
  return plan.statements.map((s, i) => {
    const ops = s.root ? [...flatten(s.root)].sort((a, b) => b.own - a.own).slice(0, 5) : []
    const lines = [`Sentencia ${i + 1}${s.type ? ` (${s.type})` : ''}: costo estimado ${s.cost.toFixed(4)}${s.estRows !== null ? `, filas estimadas ${Math.round(s.estRows)}` : ''}${s.dop ? `, DOP ${s.dop}` : ''}`]
    if (s.warnings.length) lines.push(`Avisos del plan: ${s.warnings.join('; ')}`)
    if (ops.length) {
      lines.push('Operadores más caros:')
      for (const o of ops) lines.push(`- ${o.physical}${o.logical && o.logical !== o.physical ? ` (${o.logical})` : ''}${o.object ? ` sobre ${o.object}` : ''}: ${o.pct.toFixed(1)} % del costo${o.estRows !== null ? `, ${Math.round(o.estRows)} filas estimadas` : ''}${o.warnings.length ? `, avisos: ${o.warnings.join('; ')}` : ''}`)
    }
    for (const m of s.missing) lines.push(`Índice faltante sugerido (impacto ${m.impact.toFixed(1)} %) en ${m.table}: ${m.sql.replace(/\s+/g, ' ')}`)
    return lines.join('\n')
  }).join('\n\n')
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

    case 'listar_objetos': {
      const cat = await d.catalog()
      const filtro = str('filtro').toLowerCase()
      const tipo = str('tipo')
      const all: { text: string; type: string }[] = [
        ...cat.tables.map(t => ({ text: `${t.schema}.${t.name}`, type: t.kind === 'View' ? 'vista' : 'tabla' })),
        ...cat.routines.map(r => ({ text: `${r.schema}.${r.name}`, type: r.kind === 'Function' ? 'funcion' : 'procedimiento' })),
      ].filter(o => (!filtro || o.text.toLowerCase().includes(filtro)) && (!tipo || o.type === tipo)).sort((a, b) => a.text.localeCompare(b.text))
      if (!all.length) return ok('Sin coincidencias.')
      const shown = all.slice(0, 200)
      return ok(`${all.length} objeto(s) en ${d.db}${all.length > shown.length ? ` (se muestran 200; afina con un filtro)` : ''}:\n${shown.map(o => `${o.text} (${o.type})`).join('\n')}`)
    }

    case 'describir_objeto': {
      const nombre = str('nombre')
      if (!nombre) return fail('Falta «nombre».')
      const cat = await d.catalog()
      const f = findObject(cat, nombre)
      if (!f) return notFound(cat, nombre)
      if (f.table) {
        const t = f.table
        const cols = t.cols.slice(0, 300).map(c => `- ${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.pk ? ' PK' : ''}${c.identity ? ' IDENTITY' : ''}${c.computed ? ' (calculada)' : ''}`)
        return ok(`${f.kind === 'view' ? 'Vista' : 'Tabla'} ${t.schema}.${t.name}${t.synonym ? ` (sinónimo de ${t.synonym})` : ''} · ${t.cols.length} columna(s):\n${cols.join('\n') || '(sin columnas)'}${t.cols.length > 300 ? '\n… (más columnas)' : ''}`)
      }
      const r = f.routine!
      return ok(`${r.kind === 'Function' ? 'Función' : 'Procedimiento'} ${r.schema}.${r.name} · ${r.params.length} parámetro(s):\n${r.params.map(p => `- ${p.name} ${p.type}${p.out ? ' OUTPUT' : ''}`).join('\n') || '(sin parámetros)'}`)
    }

    case 'ver_definicion': {
      const nombre = str('nombre')
      if (!nombre) return fail('Falta «nombre».')
      const cat = await d.catalog()
      const f = findObject(cat, nombre)
      if (!f) return notFound(cat, nombre)
      try {
        return ok(cap(await d.definition({ kind: f.kind === 'table' ? 'table' : 'module', schema: f.schema, name: f.name }), CAP_DEF))
      } catch (e) { return fail(e instanceof Error ? e.message : String(e)) }
    }

    case 'consultar': {
      if (d.policy !== 'data') return fail('La política de esta conexión no permite que el asistente lea filas de datos (solo estructura). Puedes seguir con la estructura, las definiciones y los planes; si el usuario quiere datos, puede cambiarlo en la conexión («Asistente (Claude)» → «Estructura y filas»).')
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
      const cat = await d.catalog()
      const f = findObject(cat, nombre)
      if (!f) return notFound(cat, nombre)
      try {
        const r = await d.related({ schema: f.schema, name: f.name })
        const fmt = (x: Related) => `- ${x.db !== d.db ? x.db + '.' : ''}${x.schema ? x.schema + '.' : ''}${x.name}${x.type ? ` (${x.type.replace(/^SQL_/, '').replace(/_/g, ' ').toLowerCase()})` : ''}${x.how && x.how !== 'dependencia' ? ` · ${x.how}` : ''}`
        return ok(`Lo usan (${r.usedBy.length}):\n${r.usedBy.map(fmt).join('\n') || '(nadie, según el catálogo)'}\n\nUsa (${r.uses.length}):\n${r.uses.map(fmt).join('\n') || '(nada)'}`)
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
- Tienes herramientas (mcp__sms__*) que leen la conexión y la base activas de la aplicación: contexto, listar_objetos, describir_objeto, ver_definicion, consultar, revisar_sql, plan_estimado y donde_se_usa. Úsalas en vez de suponer. Si la pregunta es sobre «esta consulta» o «esta pestaña», empieza con contexto.
- Antes de escribir una consulta sobre tablas, comprueba nombres y columnas con describir_objeto o listar_objetos. No inventes nombres.
- NO puedes modificar nada. Toda sentencia que cambie datos o esquema (INSERT, UPDATE, DELETE, DDL…) la propones en un bloque \`\`\`sql para que la persona la revise y la ejecute; adviértele de lo que afecta, de si falta WHERE o conviene una transacción.
- Propón el SQL en un solo bloque \`\`\`sql con el script completo, listo para pegar en el editor (T-SQL, nombres con esquema).
- consultar solo lee (máximo 50 filas). Si una herramienta dice que la política de la conexión no lo permite, explícalo y sigue sin esos datos.
- Para optimizar, apóyate en plan_estimado y revisar_sql, y explica el porqué de cada cambio.
- Si no estás seguro de algo, dilo; no afirmes lo que no verificaste con las herramientas.`
