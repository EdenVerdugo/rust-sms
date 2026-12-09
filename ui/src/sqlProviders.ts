// Conecta el autocompletado y el hover (sql/intellisense.ts) con Monaco.
import { monaco } from './monaco'
import { complete, crossDbNames, detectDbRef, hover, type Catalog, type Hover, type Item, type Table } from './sql/intellisense.ts'
import { inCommentOrString } from './sql/lexer.ts'
import { catalogDiags, lint, nolintEdit } from './sql/lint.ts'
import { formatSql } from './sql/format.ts'
import { expand, type Snippet } from './snippets'
import type { BinVar } from './binvars'
import { humanSize } from './binary'

export interface SqlContext {
  /** Base activa de la pestaña ('' si aún no se sabe: no se sugiere nada). */
  database(): string
  databases(): string[]
  catalog(db: string): Promise<Catalog>
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const K = monaco.languages.CompletionItemKind
const KIND = { table: K.Struct, view: K.Interface, column: K.Field, keyword: K.Keyword, procedure: K.Method, function: K.Function, snippet: K.Snippet, database: K.Folder }
// orden en el widget: snippets, columnas, tablas, rutinas, bases, keywords
const PRIO = { snippet: 0, column: 1, table: 2, view: 2, procedure: 3, function: 3, database: 4, keyword: 5 }

/** catálogo de la base activa + tablas de otras bases que el statement referencia ("otraBase..tabla"), para resolver sus alias. */
async function catalogForCtx(ctx: SqlContext, db: string, sql: string, skip?: string): Promise<Catalog> {
  let cat = await ctx.catalog(db)
  for (const d of crossDbNames(sql)) {
    if (eq(d, db) || (skip && eq(d, skip))) continue
    try {
      const o = await ctx.catalog(d)
      cat = { ...cat, tables: [...cat.tables, ...o.tables], routines: [...cat.routines, ...o.routines] }
    } catch { /* base inexistente o sin permisos: se ignora */ }
  }
  return { ...cat, databases: ctx.databases() }
}

/**
 * Tab expande directo, sin abrir el widget: "SELECT *|", "INSERT INTO t|", "UPDATE t SET|" o "EXEC proc|".
 * Monaco solo pide sugerencias al TECLEAR un carácter disparador: con el cursor puesto a mano tras el "*" y Tab no pasaba nada.
 * Sin snippet que expandir, Tab sigue siendo Tab (indentar).
 */
export function registerTabExpand(editor: monaco.editor.IStandaloneCodeEditor, ctx: SqlContext, getSnippets: () => Snippet[] = () => []) {
  // filtro local para no meterle latencia al Tab de indentar; el motor decide si de verdad hay snippet
  const looksExpandable = (l: string) =>
    /\*$/.test(l) || /\bSET\s*$/i.test(l) || /\bINSERT\s+INTO\s+[[\]"\w.]+\s*$/i.test(l) || /\bEXEC(UTE)?\s+[[\]"\w.]+\s*$/i.test(l) // con espacios al final también (el motor valida)

  editor.addCommand(
    monaco.KeyCode.Tab,
    async () => {
      const indent = () => editor.trigger('keyboard', 'tab', {})
      const model = editor.getModel()
      const pos = editor.getPosition()
      const db = ctx.database()
      if (!model || !pos) return indent()
      const before = model.getValueInRange({ startLineNumber: pos.lineNumber, startColumn: 1, endLineNumber: pos.lineNumber, endColumn: pos.column })
      // prefijo de snippet propio justo antes del cursor: se expande aunque el widget no esté abierto (comentarios, sin conexión...)
      const w = /\S+$/.exec(before)?.[0].toLowerCase()
      const mine = w && getSnippets().find(s => s.prefix && s.prefix.toLowerCase() === w)
      if (mine) {
        const sc = editor.getContribution('snippetController2') as { insert: (t: string, o?: { overwriteBefore?: number }) => void } | null
        if (sc?.insert) return sc.insert(expand(mine.sql), { overwriteBefore: mine.prefix.length })
      }
      if (!db) return indent()
      if (!looksExpandable(before) || inCommentOrString(model.getValue(), model.getOffsetAt(pos))) return indent()

      try {
        let sql = model.getValue()
        let off = model.getOffsetAt(pos)
        // "INSERT INTO tabla|" / "EXEC proc|" / "UPDATE t SET|" pegado al nombre: el motor solo ofrece el snippet con el nombre ya terminado, así que se sondea con un espacio
        // (si no, el nombre se trata como palabra a medio escribir y no hay snippet: Tab solo indentaba)
        if (/\b(INSERT\s+INTO|EXEC(UTE)?)\s+[[\]"\w.]+$|\bSET$/i.test(before)) { sql = sql.slice(0, off) + ' ' + sql.slice(off); off++ }
        const items = complete(sql, off, await catalogForCtx(ctx, db, sql))
        const snip = items.find(i => i.kind === 'snippet')
        if (!snip) return indent()

        // "*" o "alias.*" se reemplazan; si no, se separa de la palabra anterior
        const charBefore = before.slice(-1)
        const overwriteBefore = /\w+\.\*$/.exec(before)?.[0].length ?? (charBefore === '*' ? 1 : 0)
        let text = snip.insert ?? snip.label
        if (overwriteBefore === 0 && charBefore !== '' && !/\s/.test(charBefore)) text = ` ${text}`

        // "DECLARE @p ..." de los OUTPUT va antes del EXEC; al caer antes del cursor, lo desplaza: se recalcula su posición
        let at = pos
        if (snip.leading !== undefined && snip.leadingAt !== undefined) {
          const ep = model.getPositionAt(snip.leadingAt)
          const shift = (snip.leading.match(/\n/g) ?? []).length
          at = new monaco.Position(pos.lineNumber + shift, ep.lineNumber === pos.lineNumber ? pos.column - (ep.column - 1) : pos.column)
          editor.executeEdits('exec-declare', [{ range: new monaco.Range(ep.lineNumber, ep.column, ep.lineNumber, ep.column), text: snip.leading }], [new monaco.Selection(at.lineNumber, at.column, at.lineNumber, at.column)])
        }

        // snippetController2 es el mismo que usa el widget: da la navegación con Tab entre los valores ($1, $2...)
        const sc = editor.getContribution('snippetController2') as { insert: (t: string, o?: { overwriteBefore?: number }) => void } | null
        if (sc?.insert) sc.insert(text, { overwriteBefore })
        else editor.executeEdits('tab-expand', [{ range: new monaco.Range(at.lineNumber, at.column - overwriteBefore, at.lineNumber, at.column), text: text.replace(/\$\{\d+:?([^}]*)\}|\$\d+/g, '$1') }])
      } catch {
        indent()
      }
    },
    '!suggestWidgetVisible && !inSnippetMode && editorTextFocus',
  )
}

/**
 * Snippets propios con prefijo: se resuelven local y sin esperar al servidor (funcionan aunque no haya conexión ni catálogo) y van
 * arriba del widget de sugerencias; Tab o Enter los expande con marcadores navegables con Tab.
 */
export function registerUserSnippets(get: () => Snippet[]) {
  return monaco.languages.registerCompletionItemProvider('sql', {
    provideCompletionItems: (model, position) => {
      const word = model.getWordUntilPosition(position)
      if (!word.word) return { suggestions: [] }
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn }
      return {
        suggestions: get().filter(s => s.prefix).map(s => ({
          label: s.prefix,
          kind: K.Snippet,
          detail: s.name,
          documentation: { value: '```sql\n' + s.sql + '\n```' },
          insertText: expand(s.sql),
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          filterText: s.prefix,
          sortText: '', // antes que cualquier otra sugerencia (el autocompletado usa '0…')
          preselect: true,
          range,
        })),
      }
    },
  })
}

/** Sugiere @Nombre de las variables binarias (local, sin servidor). "@" no es parte de la palabra para Monaco: el rango se arma a mano. */
export function registerBinVarCompletions(get: () => BinVar[]) {
  return monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['@'],
    provideCompletionItems: (model, position) => {
      const m = /@(\w*)$/.exec(model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column }))
      if (!m) return { suggestions: [] }
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: position.column - m[0].length, endColumn: position.column }
      return {
        suggestions: get().map(v => ({ label: '@' + v.name, kind: K.Variable, detail: 'Variable binaria · ' + (v.path.split(/[\\/]/).pop() ?? ''), insertText: '@' + v.name, range })),
      }
    },
  })
}

const OPEN_BINVAR = 'sms.openBinVar'
/** Tooltip de @Nombre sobre una variable binaria: archivo, tamaño y enlace para abrirlo. El hover del motor no la conoce (el DECLARE solo se arma al ejecutar). */
export function registerBinVarHover(get: () => BinVar[], open: (path: string) => void, size: (path: string) => Promise<number | null>) {
  const cmd = monaco.editor.registerCommand(OPEN_BINVAR, (_a, name: string) => { const v = get().find(x => x.name === name); if (v) open(v.path) })
  const hov = monaco.languages.registerHoverProvider('sql', {
    provideHover: async (model, position) => {
      const word = model.getWordAtPosition(position)
      if (!word || model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: word.startColumn - 1, endLineNumber: position.lineNumber, endColumn: word.startColumn }) !== '@') return null
      const v = get().find(x => eq(x.name, word.word))
      if (!v) return null
      const n = await size(v.path).catch(() => null)
      const file = v.path.split(/[\\/]/).pop() ?? v.path
      const uri = `command:${OPEN_BINVAR}?${encodeURIComponent(JSON.stringify([v.name]))}`
      return {
        range: new monaco.Range(position.lineNumber, word.startColumn - 1, position.lineNumber, word.endColumn),
        // isTrusted con la lista exacta de comandos: es lo único que permite que el enlace del tooltip ejecute código
        contents: [{ isTrusted: { enabledCommands: [OPEN_BINVAR] }, value: `📎 **@${v.name}** \`Variable binaria\`\n\n---\n\n[${file}](${uri}) · ${n === null ? 'el archivo no existe' : humanSize(n)}` }],
      }
    },
  })
  return () => { cmd.dispose(); hov.dispose() }
}

export function registerSqlProviders(ctx: SqlContext) {
  let latest = 0 // respuestas fuera de orden: solo vale la del último pedido
  const catalogFor = (db: string, sql: string, skip?: string) => catalogForCtx(ctx, db, sql, skip)

  const completion = monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' ', '*', '(', '@'],
    provideCompletionItems: async (model, position, context) => {
      const id = ++latest
      const db = ctx.database()
      if (!db) return { suggestions: [] }
      const sql = model.getValue()
      const cursor = model.getOffsetAt(position)
      if (inCommentOrString(sql, cursor)) return { suggestions: [] }

      try {
        let cat: Catalog
        // "otraBase.." / "otraBase.esquema." → solo tablas de esa base y esquema
        const ref = detectDbRef(sql, cursor)
        if (ref && !eq(ref.db, db)) {
          try {
            const other = await ctx.catalog(ref.db)
            cat = {
              ...other,
              tables: other.tables.filter(t => eq(t.schema, ref.schema)),
              routines: other.routines.filter(r => eq(r.schema, ref.schema)),
              databases: ctx.databases(),
            }
          } catch {
            cat = await catalogFor(db, sql)
          }
        } else {
          cat = await catalogFor(db, sql, ref?.db)
        }
        if (id !== latest) return { suggestions: [] }

        // solo se tecleó un espacio y no hay contexto claro: mejor callar que abrir el widget a cada espacio
        const spaceTyped = context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter && context.triggerCharacter === ' '
        const items = complete(sql, cursor, cat, { quietGeneric: spaceTyped })

        const line = position.lineNumber
        const lineBefore = model.getValueInRange({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: position.column })
        const word = model.getWordUntilPosition(position)
        const typed = /[\w#$]*$/.exec(lineBefore)![0].length // incluye # y $, que Monaco no cuenta como parte de la palabra
        const wordRange = { startLineNumber: line, endLineNumber: line, startColumn: position.column - typed, endColumn: Math.max(position.column, word.endColumn) }
        const cursorRange = { startLineNumber: line, endLineNumber: line, startColumn: position.column, endColumn: position.column }
        const charBefore = lineBefore.slice(-1)
        // "*" o "alias.*" se reemplazan al expandir columnas
        const starLen = /\w+\.\*$/.exec(lineBefore)?.[0].length ?? (charBefore === '*' ? 1 : 0)
        const starRange = { ...cursorRange, startColumn: position.column - starLen }
        // "@" no cuenta como parte de la palabra: el rango debe cubrirlo
        const at = /@@?\w*$/.exec(lineBefore)
        const atRange = at ? { ...cursorRange, startColumn: position.column - at[0].length } : null
        // pegar el snippet a la palabra anterior ("SETId = ...") sería un error
        const needsSpace = charBefore !== '' && charBefore !== '*' && charBefore !== '(' && !/\s/.test(charBefore)

        return {
          suggestions: items.map((it: Item, i) => {
            const snippet = it.kind === 'snippet'
            const star = snippet && starLen > 0
            const raw = it.insert ?? it.label
            let additionalTextEdits
            if (it.leading !== undefined && it.leadingAt !== undefined) {
              const p = model.getPositionAt(it.leadingAt)
              additionalTextEdits = [{ range: { startLineNumber: p.lineNumber, startColumn: p.column, endLineNumber: p.lineNumber, endColumn: p.column }, text: it.leading }]
            }
            return {
              label: it.label,
              kind: KIND[it.kind],
              detail: it.detail,
              insertText: snippet && !star && needsSpace ? ` ${raw}` : raw,
              // tabstops ($1, ${1:0}): Monaco los interpreta como snippet
              insertTextRules: snippet || raw.includes('${') ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              preselect: snippet || undefined,
              sortText: `${PRIO[it.kind]}${String(i).padStart(5, '0')}`,
              range: snippet ? (star ? starRange : cursorRange) : (atRange ?? wordRange),
              // "Base.." se inserta solo: al aceptarla se vuelve a abrir el widget para listar sus tablas
              command: it.kind === 'database' ? { id: 'editor.action.triggerSuggest', title: '' } : undefined,
              additionalTextEdits,
            }
          }),
        }
      } catch {
        return { suggestions: [] } // sin catálogo (sin permisos, sin conexión): mejor sin sugerencias que romper el editor
      }
    },
  })

  const hov = monaco.languages.registerHoverProvider('sql', {
    provideHover: async (model, position) => {
      const db = ctx.database()
      if (!db) return null
      const sql = model.getValue()
      const off = model.getOffsetAt(position)
      if (inCommentOrString(sql, off)) return null
      try {
        const h = hover(sql, off, await catalogFor(db, sql))
        if (!h) return null
        const a = model.getPositionAt(h.s), b = model.getPositionAt(h.e)
        return { range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), contents: [{ value: markdown(h, db) }] }
      } catch {
        return null
      }
    },
  })

  return () => { completion.dispose(); hov.dispose() }
}

// ---------- tooltip ----------

const cell = (s: string) => s.replace(/\|/g, '\\|')
const MAX_ROWS = 60

const TABLE_KIND: Record<Table['kind'], [string, string]> = {
  Table: ['🗄️', 'Tabla'],
  View: ['👁️', 'Vista'],
  TableVariable: ['🧮', 'Variable tabla'],
  TempTable: ['🗃️', 'Tabla temporal'],
  Cursor: ['🔁', 'Cursor (columnas de su SELECT)'],
  Derived: ['🧩', 'CTE / subconsulta'],
}

function markdown(h: Hover, db = ''): string {
  const head = (icon: string, title: string, label: string) => `${icon} **${cell(title)}** \`${label}\`\n\n---\n\n`
  const more = (n: number) => (n > MAX_ROWS ? `\n\n… y ${n - MAX_ROWS} más` : '')

  if (h.kind === 'missing') return `${head('⚠️', h.full ?? h.name, 'No existe')}No hay ninguna tabla, vista ni sinónimo con ese nombre en la base «${cell(db)}» del servidor.`

  if (h.kind === 'variable') return `${head('🔤', h.name, 'Variable')}\`${h.col?.type ?? ''}\``

  if (h.kind === 'param' && h.param && h.routine) {
    return `${head('🔧', h.param.name, 'Parámetro')}\`${h.param.type}\`${h.param.out ? ' · OUTPUT' : ''}\n\nde ${h.routine.schema}.${h.routine.name}`
  }

  if (h.kind === 'routine' && h.routine) {
    const r = h.routine
    const title = head(r.kind === 'Function' ? '📐' : '⚙️', `${r.schema}.${r.name}`, r.kind === 'Function' ? 'Función' : 'Procedimiento')
    if (!r.params.length) return `${title}Sin parámetros.`
    const rows = r.params.slice(0, MAX_ROWS).map(p => `| ${cell(p.name)} | \`${p.type}\` | ${p.out ? 'OUTPUT' : ''} |`)
    return `${title}| Parámetro | Tipo | |\n|:---|:---|:---|\n${rows.join('\n')}${more(r.params.length)}`
  }

  if (h.kind === 'column' && h.col) {
    const title = head('📌', h.qualifier ? `${h.qualifier}.${h.name}` : h.name, 'Columna')
    const c = h.col
    return `${title}| Columna | Tipo | |\n|:---|:---|:---|\n| ${c.pk ? '🔑 ' : ''}${cell(c.name)} | \`${c.type}\` | ${c.nullable ? '' : 'NOT NULL'} |${h.table ? `\n\nde ${h.table.schema ? `${h.table.schema}.` : ''}${h.table.name}` : ''}`
  }

  if (h.table) {
    const t = h.table
    const [icon, label] = TABLE_KIND[t.kind]
    const title = head(icon, t.schema ? `${t.schema}.${t.name}` : t.name, t.synonym ? `Sinónimo → ${t.synonym}` : label)
    if (!t.cols.length) return `${title}Sin columnas.`
    const rows = t.cols.slice(0, MAX_ROWS).map(c => `| ${c.pk ? '🔑 ' : ''}${cell(c.name)} | \`${c.type}\` | ${c.nullable ? '' : 'NOT NULL'} |`)
    return `${title}| Columna | Tipo | |\n|:---|:---|:---|\n${rows.join('\n')}${more(t.cols.length)}`
  }
  return ''
}

// ---------- linter: correcciones automáticas (Ctrl+.) y formateador (Shift+Alt+F) ----------

/** Correcciones de un clic para los subrayados del linter, más «Silenciar la regla en esta línea». */
export function registerLintActions(disabled: () => readonly string[], catalog: () => Promise<{ cat: Catalog | null; db: string } | null>) {
  return monaco.languages.registerCodeActionProvider('sql', {
    async provideCodeActions(model, _range, context) {
      const text = model.getValue()
      const ds = lint(text, disabled())
      if (context.markers.some(x => x.source === 'lint')) { // reglas con catálogo: se recalculan igual que en el editor
        const c = await catalog().catch(() => null)
        if (c?.cat) ds.push(...catalogDiags(text, c.cat, c.db, disabled()))
      }
      const toRange = (e: { s: number; e: number }) => {
        const a = model.getPositionAt(e.s), b = model.getPositionAt(e.e)
        return new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column)
      }
      const act = (title: string, edits: { s: number; e: number; text: string }[], marker: monaco.editor.IMarkerData, preferred = false): monaco.languages.CodeAction => ({
        title, kind: 'quickfix', isPreferred: preferred, diagnostics: [marker],
        edit: { edits: edits.map(e => ({ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: toRange(e), text: e.text } })) },
      })
      const actions: monaco.languages.CodeAction[] = []
      for (const marker of context.markers) {
        if (marker.source !== 'lint' || typeof marker.code !== 'string') continue
        const start = model.getOffsetAt({ lineNumber: marker.startLineNumber, column: marker.startColumn })
        ds.find(d => d.rule === marker.code && d.s === start)?.fixes?.forEach((f, i) => actions.push(act(f.title, f.edits, marker, i === 0)))
        const sil = nolintEdit(text, start, marker.code)
        if (sil) actions.push(act(`Silenciar «${marker.code}» en esta línea`, [sil], marker))
      }
      return { actions, dispose() { /* nada que liberar */ } }
    },
  }, { providedCodeActionKinds: ['quickfix'] })
}

/** Formatear documento o selección. Si el texto no se puede interpretar se avisa con `onError` (Monaco no muestra nada por sí solo). */
export function registerFormatter(onError: (msg: string) => void) {
  const run = (sql: string) => { try { return formatSql(sql) } catch (e) { onError(`No se pudo formatear: ${e instanceof Error ? e.message.split('\n')[0] : e}`); return null } }
  const doc = monaco.languages.registerDocumentFormattingEditProvider('sql', {
    displayName: 'T-SQL (sql-formatter)',
    provideDocumentFormattingEdits: model => { const t = run(model.getValue()); return t === null ? [] : [{ range: model.getFullModelRange(), text: t }] },
  })
  const sel = monaco.languages.registerDocumentRangeFormattingEditProvider('sql', {
    displayName: 'T-SQL (sql-formatter)',
    provideDocumentRangeFormattingEdits: (model, range) => { const t = run(model.getValueInRange(range)); return t === null ? [] : [{ range, text: t }] },
  })
  return () => { doc.dispose(); sel.dispose() }
}
