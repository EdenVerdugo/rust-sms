// Planes de ejecución: lee el XML de showplan (SET SHOWPLAN_XML / SET STATISTICS XML) y lo deja como un árbol de operadores
// con su costo propio, filas estimadas y reales, avisos e índices faltantes. Puro y sin DOM: se prueba con Node.

// ---------- lector mínimo de XML (el showplan siempre está bien formado) ----------
export interface El { name: string; attrs: Record<string, string>; kids: El[]; text: string }

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENT[e] ?? m
  })

export function parseXml(xml: string): El {
  const root: El = { name: '#root', attrs: {}, kids: [], text: '' }
  const stack = [root]
  const tag = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  const attr = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = tag.exec(xml))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[2] !== undefined) { if (stack.length > 1) stack.pop() }
    else if (m[3] !== undefined) {
      const el: El = { name: m[3].replace(/^.*:/, ''), attrs: {}, kids: [], text: '' }
      for (let a: RegExpExecArray | null; (a = attr.exec(m[4]));) el.attrs[a[1].replace(/^.*:/, '')] = decode(a[2] ?? a[3])
      top.kids.push(el)
      if (!m[5]) stack.push(el)
    } else if (m[6] !== undefined) top.text += decode(m[6])
  }
  return root.kids[0] ?? root
}

const num = (s: string | undefined) => { const n = Number(s); return s !== undefined && s !== '' && Number.isFinite(n) ? n : null }
const kid = (e: El, name: string) => e.kids.find(k => k.name === name)
function* walk(e: El): Generator<El> { yield e; for (const k of e.kids) yield* walk(k) }

// ---------- modelo ----------
export interface Op {
  id: string
  physical: string
  logical: string
  object: string // Base.Esquema.Tabla.Índice, sin corchetes
  estRows: number | null
  actRows: number | null
  actExec: number | null
  elapsedMs: number | null
  cost: number // costo del subárbol
  own: number // costo del operador solo
  pct: number // own / costo de la instrucción, en %
  parallel: boolean
  warnings: string[]
  details: [string, string][]
  children: Op[]
}
export interface MissingIndex { impact: number; table: string; sql: string }
export interface Stmt {
  text: string
  type: string
  cost: number
  estRows: number | null
  dop: number | null
  root: Op | null
  warnings: string[]
  missing: MissingIndex[]
}
export interface Plan { statements: Stmt[]; actual: boolean }

const SKIP = new Set(['RunTimeInformation', 'RunTimePartitionSummary', 'OutputList', 'Warnings', 'MemoryFractions', 'DefinedValues'])
const bare = (s: string | undefined) => (s ?? '').replace(/[[\]]/g, '')

/** Los RelOp de debajo de `e` sin entrar en otro RelOp (sus hijos directos en el árbol del plan). */
function relOps(e: El): El[] {
  const out: El[] = []
  for (const k of e.kids) { if (k.name === 'RelOp') out.push(k); else if (!SKIP.has(k.name)) out.push(...relOps(k)) }
  return out
}

function ownEls(op: El): El[] { return op.kids.filter(k => !SKIP.has(k.name)) }

/** Primer elemento con ese nombre dentro del operador, sin cruzar a otro RelOp. */
function findOwn(e: El, name: string): El | undefined {
  for (const k of e.kids) {
    if (k.name === 'RelOp') continue
    if (k.name === name) return k
    const f = findOwn(k, name)
    if (f) return f
  }
}

function predicates(op: El): [string, string][] {
  const out: [string, string][] = []
  const labels: [string, string][] = [['SeekPredicates', 'Seek'], ['Predicate', 'Predicado'], ['Residual', 'Residual']]
  const visit = (e: El) => {
    for (const k of e.kids) {
      if (k.name === 'RelOp') continue
      const lab = labels.find(l => l[0] === k.name)
      if (lab) {
        const s = [...walk(k)].map(x => x.attrs.ScalarString).filter(Boolean)
        if (s.length) out.push([lab[1], [...new Set(s)].join(' AND ')])
      } else visit(k)
    }
  }
  visit(op)
  return out
}

function warningsOf(e: El | undefined): string[] {
  if (!e) return []
  const out = [...Object.entries(e.attrs).filter(([, v]) => v === 'true' || v === '1').map(([k]) => k)]
  for (const k of e.kids) out.push(k.name + (k.attrs.ConvertIssue ? ` (${k.attrs.ConvertIssue})` : ''))
  return out
}

function buildOp(el: El, stmtCost: number): Op {
  const children = ownEls(el).flatMap(relOps).map(c => buildOp(c, stmtCost))
  const cost = num(el.attrs.EstimatedTotalSubtreeCost) ?? 0
  const own = Math.max(0, cost - children.reduce((a, c) => a + c.cost, 0))

  const rt = kid(el, 'RunTimeInformation')?.kids.filter(k => k.name === 'RunTimeCountersPerThread') ?? []
  const threads = rt.length > 1 ? rt.filter(t => t.attrs.Thread !== '0') : rt // en un plan paralelo el hilo 0 es el coordinador
  const sum = (a: string) => (rt.length ? threads.reduce((s, t) => s + (num(t.attrs[a]) ?? 0), 0) : null)
  const elapsed = rt.length ? Math.max(...rt.map(t => num(t.attrs.ActualElapsedms) ?? 0)) : null

  const obj = findOwn(el, 'Object')
  const object = obj ? [obj.attrs.Database, obj.attrs.Schema, obj.attrs.Table, obj.attrs.Index].filter(Boolean).map(bare).join('.') : ''
  const actRows = sum('ActualRows')

  const details: [string, string][] = [
    ['Operación física', el.attrs.PhysicalOp ?? ''],
    ['Operación lógica', el.attrs.LogicalOp ?? ''],
  ]
  if (actRows !== null) details.push(['Filas reales', String(actRows)], ['Ejecuciones reales', String(sum('ActualExecutions'))])
  if (elapsed !== null) details.push(['Tiempo real (ms)', String(elapsed)], ['CPU real (ms)', String(sum('ActualCPUms'))])
  details.push(
    ['Filas estimadas', el.attrs.EstimateRows ?? ''],
    ['Costo de E/S estimado', el.attrs.EstimateIO ?? ''],
    ['Costo de CPU estimado', el.attrs.EstimateCPU ?? ''],
    ['Costo del operador', own.toFixed(6)],
    ['Costo del subárbol', el.attrs.EstimatedTotalSubtreeCost ?? ''],
    ['Tamaño medio de fila (B)', el.attrs.AvgRowSize ?? ''],
  )
  if (object) details.push(['Objeto', object])
  details.push(...predicates(el))
  details.push(['Núm. de nodo', el.attrs.NodeId ?? ''])

  return {
    id: el.attrs.NodeId ?? '',
    physical: el.attrs.PhysicalOp ?? '?',
    logical: el.attrs.LogicalOp ?? '',
    object,
    estRows: num(el.attrs.EstimateRows),
    actRows,
    actExec: sum('ActualExecutions'),
    elapsedMs: elapsed,
    cost,
    own,
    pct: stmtCost > 0 ? (own / stmtCost) * 100 : 0,
    parallel: el.attrs.Parallel === 'true' || el.attrs.Parallel === '1',
    warnings: warningsOf(kid(el, 'Warnings')),
    details,
    children,
  }
}

function missingIndexes(qp: El): MissingIndex[] {
  const out: MissingIndex[] = []
  for (const g of qp.kids.filter(k => k.name === 'MissingIndexes').flatMap(m => m.kids.filter(k => k.name === 'MissingIndexGroup'))) {
    const impact = num(g.attrs.Impact) ?? 0
    for (const mi of g.kids.filter(k => k.name === 'MissingIndex')) {
      const cols = (u: string) => mi.kids.filter(c => c.name === 'ColumnGroup' && c.attrs.Usage === u).flatMap(c => c.kids.filter(x => x.name === 'Column').map(x => x.attrs.Name))
      const key = [...cols('EQUALITY'), ...cols('INEQUALITY')]
      const inc = cols('INCLUDE')
      const table = [mi.attrs.Database, mi.attrs.Schema, mi.attrs.Table].filter(Boolean).join('.')
      if (!key.length) continue
      out.push({
        impact,
        table: bare(table),
        sql: `CREATE NONCLUSTERED INDEX [IX_${bare(mi.attrs.Table)}_${key.map(bare).join('_')}]\nON ${table} (${key.join(', ')})${inc.length ? `\nINCLUDE (${inc.join(', ')})` : ''};`,
      })
    }
  }
  return out
}

/** Une los XML de showplan (uno por instrucción o lote) en un solo plan. */
export function parsePlans(xmls: string[]): Plan {
  const statements: Stmt[] = []
  let actual = false
  for (const xml of xmls) {
    const root = parseXml(xml)
    for (const e of walk(root)) {
      if (e.attrs.StatementText === undefined) continue
      const qp = kid(e, 'QueryPlan')
      const first = qp ? relOps(qp)[0] : undefined
      const cost = num(e.attrs.StatementSubTreeCost) ?? (first ? num(first.attrs.EstimatedTotalSubtreeCost) ?? 0 : 0)
      const op = first ? buildOp(first, cost) : null
      if (op && [...flatten(op)].some(o => o.actRows !== null)) actual = true
      statements.push({
        text: e.attrs.StatementText.trim(),
        type: e.attrs.StatementType ?? '',
        cost,
        estRows: num(e.attrs.StatementEstRows),
        dop: qp ? num(qp.attrs.DegreeOfParallelism) : null,
        root: op,
        warnings: qp ? warningsOf(kid(qp, 'Warnings')) : [],
        missing: qp ? missingIndexes(qp) : [],
      })
    }
  }
  return { statements, actual }
}

export function* flatten(op: Op): Generator<Op> { yield op; for (const c of op.children) yield* flatten(c) }

/** ¿Es este texto un plan de ejecución? */
export const isPlanXml = (v: unknown): v is string => typeof v === 'string' && /^\s*(<\?xml[^>]*\?>\s*)?<ShowPlanXML[\s>]/.test(v)

// ---------- disposición para dibujar: raíz a la izquierda, hijos a la derecha ----------
export interface Placed { op: Op; x: number; y: number; parent: Placed | null }
export const CARD = { w: 180, h: 84, gx: 56, gy: 14 }

export function layout(root: Op): { nodes: Placed[]; width: number; height: number } {
  const nodes: Placed[] = []
  let row = 0
  const place = (op: Op, depth: number, parent: Placed | null): Placed => {
    const p: Placed = { op, x: depth * (CARD.w + CARD.gx), y: 0, parent }
    nodes.push(p)
    if (!op.children.length) p.y = row++ * (CARD.h + CARD.gy)
    else {
      const ks = op.children.map(c => place(c, depth + 1, p))
      p.y = (ks[0].y + ks[ks.length - 1].y) / 2 // centrado frente a sus hijos
    }
    return p
  }
  place(root, 0, null)
  return { nodes, width: Math.max(...nodes.map(n => n.x)) + CARD.w, height: Math.max(row, 1) * (CARD.h + CARD.gy) }
}

/** Grosor de la línea entre operadores según las filas que pasan (como en SSMS). */
export const lineWidth = (rows: number | null) => (rows === null ? 1.5 : Math.min(9, 1.5 + Math.log10(rows + 1) * 1.3))
