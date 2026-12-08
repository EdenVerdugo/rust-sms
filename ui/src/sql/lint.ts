// Linter de T-SQL: reglas sobre los tokens del lexer (sin parser completo). Cada diagnóstico lleva su explicación;
// el editor lo muestra subrayado y, al pasar el cursor, con el motivo y cómo corregirlo.
// Silenciar: `-- nolint` (todo) o `-- nolint: regla1, regla2` en la misma línea o en la anterior; o desactivar la regla en Opciones.
// ponytail: heurísticas sobre tokens, no un análisis semántico; ante la duda una regla calla. Mejorar si hay falsos positivos reales.
import { lex, type Tok } from './lexer.ts'
import { catalogIssues, missingTables, type Catalog } from './intellisense.ts'

export type Level = 'error' | 'warning' | 'info'
export interface Rule { id: string; level: Level; title: string; why: string }
/** Arreglo de un clic (Ctrl+. en el editor): cambios de texto sobre desplazamientos del script. */
export interface Fix { title: string; edits: { s: number; e: number; text: string }[] }
export interface Diag { rule: string; level: Level; s: number; e: number; message: string; fixes?: Fix[] }

export const RULES: Rule[] = [
  { id: 'update-sin-where', level: 'error', title: 'UPDATE sin WHERE', why: 'Modifica todas las filas de la tabla. Agrega un WHERE (o un JOIN que filtre); si de verdad quieres actualizar todo, silénciala en esa línea.' },
  { id: 'delete-sin-where', level: 'error', title: 'DELETE sin WHERE', why: 'Borra todas las filas de la tabla. Agrega un WHERE (o un JOIN que filtre); si de verdad quieres vaciarla, silénciala en esa línea.' },
  { id: 'igual-null', level: 'error', title: 'Comparación con NULL usando = o <>', why: '«col = NULL» nunca es verdadero (da UNKNOWN), así que el filtro no devuelve filas. Usa IS NULL o IS NOT NULL.' },
  { id: 'begin-tran-sin-cierre', level: 'error', title: 'BEGIN TRAN sin COMMIT ni ROLLBACK', why: 'Si la rutina termina sin cerrar la transacción, queda abierta y bloquea a otros usuarios. Agrega COMMIT y ROLLBACK (idealmente dentro de TRY/CATCH).' },
  { id: 'columna-inexistente', level: 'error', title: 'La columna no existe en la tabla', why: 'El nombre no está entre las columnas de la tabla en esta base: la sentencia fallará con «Invalid column name». Revisa la ortografía (si hay una parecida se ofrece corregirla con Ctrl+.). Se revisan las columnas con alias o tabla (alias.columna) y las del INSERT.' },
  { id: 'insert-columnas', level: 'error', title: 'INSERT: columnas y valores no coinciden', why: 'El número de columnas no es el de los valores (o el de las columnas del SELECT): SQL Server rechaza la sentencia. Sin lista de columnas se compara con las columnas de la tabla que se pueden insertar (sin IDENTITY ni calculadas).' },
  { id: 'exec-parametro', level: 'error', title: 'EXEC: el procedimiento no tiene ese parámetro', why: 'El parámetro con nombre no existe en el procedimiento, o se pasan más argumentos que parámetros: fallará al ejecutar. Revisa los nombres con el tooltip del procedimiento.' },
  { id: 'conversion-implicita', level: 'warning', title: 'Conversión implícita de la columna', why: 'Comparar una columna VARCHAR con un número, o con un texto N\'…\' (nvarchar), convierte la columna fila por fila: no se usa el índice y puede fallar con valores no numéricos. Convierte el valor, no la columna: usa un literal del mismo tipo (\'123\' en vez de 123, sin la N).' },
  { id: 'select-star', level: 'warning', title: 'SELECT *', why: 'Trae columnas que quizá no usas y se rompe o cambia si la tabla cambia. Escribe las columnas que necesitas. En consultas sueltas no se avisa el SELECT TOP n * (exploración), pero sí dentro de procedimientos, funciones, vistas y triggers.' },
  { id: 'nolock', level: 'warning', title: 'NOLOCK / READ UNCOMMITTED', why: 'Permite lecturas sucias: puede devolver datos no confirmados, filas repetidas o faltantes. Considera READ_COMMITTED_SNAPSHOT o un índice adecuado.' },
  { id: 'insert-sin-columnas', level: 'warning', title: 'INSERT sin lista de columnas', why: 'Depende del orden de las columnas de la tabla: si alguien agrega o reordena una, el INSERT falla o guarda datos en la columna equivocada. Escribe INSERT INTO tabla (col1, col2…).' },
  { id: 'set-nocount', level: 'warning', title: 'Procedimiento sin SET NOCOUNT ON', why: 'Cada sentencia envía al cliente el mensaje «n filas afectadas»; con SET NOCOUNT ON al inicio se evita ese tráfico y ciertos errores en aplicaciones.' },
  { id: 'funcion-en-columna', level: 'warning', title: 'Función sobre una columna en WHERE / JOIN', why: 'Aplicar una función a la columna (YEAR(col), CONVERT(col), ISNULL(col…), UPPER(col)…) impide usar el índice y recorre toda la tabla. Cómo corregirlo: ISNULL(col, 0) = 0 → (col = 0 OR col IS NULL); YEAR(col) = 2026 → col >= \'2026-01-01\' AND col < \'2027-01-01\'; pasa la función al otro lado (col = UPPER(@x)). Las comparaciones con <> o != no se avisan: ahí no hay índice que usar.' },
  { id: 'tabla-inexistente', level: 'error', title: 'La tabla no existe en el servidor', why: 'No hay ninguna tabla, vista ni sinónimo con ese nombre en la base elegida de la pestaña: la sentencia fallará con «Invalid object name». Revisa el nombre, la base de la barra superior o el servidor de la pestaña. (Se revisa contra el catálogo de la base; si está recién creada, refresca el explorador.)' },
  { id: 'identity', level: 'warning', title: '@@IDENTITY', why: 'Devuelve el último identity generado en la sesión, aunque venga de un trigger. Usa SCOPE_IDENTITY() o la cláusula OUTPUT.' },
  { id: 'exec-dinamico', level: 'warning', title: 'EXEC (cadena) dinámico', why: 'Concatenar texto en SQL dinámico abre la puerta a inyección y no reutiliza planes. Usa sp_executesql con parámetros.' },
  { id: 'tipo-sin-longitud', level: 'warning', title: 'Tipo de texto sin longitud', why: 'VARCHAR/CHAR sin (n) vale 1 carácter al declarar y 30 al convertir (CAST/CONVERT): recorta los datos en silencio. Indica la longitud, p. ej. VARCHAR(50) o VARCHAR(MAX).' },
  { id: 'like-comodin-inicial', level: 'warning', title: 'LIKE que empieza con %', why: 'Un comodín al inicio impide usar el índice y recorre toda la tabla. Si es inevitable, valora un índice de texto completo.' },
  { id: 'cursor', level: 'info', title: 'Cursor', why: 'Los cursores procesan fila por fila y suelen ser mucho más lentos que una sentencia basada en conjuntos (UPDATE/INSERT … SELECT).' },
  { id: 'order-by-numero', level: 'info', title: 'ORDER BY con número de columna', why: 'Ordenar por posición se rompe si cambias la lista del SELECT. Usa el nombre o el alias de la columna.' },
  { id: 'union-all', level: 'info', title: 'UNION sin ALL', why: 'UNION elimina duplicados y para eso ordena o agrupa todo el resultado. Si no hay duplicados o no importan, UNION ALL es más rápido.' },
  { id: 'prefijo-sp', level: 'info', title: 'Nombre que empieza con sp_', why: 'SQL Server busca primero los sp_ en master (más lento) y se confunde con los procedimientos de sistema. Usa otro prefijo, como usp_ o ninguno.' },
]
const rule = Object.fromEntries(RULES.map(r => [r.id, r]))

// Nivel propio por regla (p. ej. el equipo sube `select-star` a error): sustituye al de fábrica en todos los diagnósticos.
// ponytail: estado de módulo (como las variables de snippets); pasarlo por parámetro si hubiera varias configuraciones a la vez.
let levelOverrides: Partial<Record<string, Level>> = {}
export const setLintLevels = (m: Partial<Record<string, Level>>) => { levelOverrides = m }
/** Nivel efectivo de una regla: el propio si lo hay, si no el de fábrica. */
export const levelOf = (id: string): Level => levelOverrides[id] ?? rule[id].level

// ---------- configuración compartida (archivo .json que el equipo reparte) ----------
export interface LintConfig { lint: boolean; off: string[]; levels: Record<string, Level> }
const LEVELS: Level[] = ['error', 'warning', 'info']

export const exportLintConfig = (c: LintConfig) => JSON.stringify({ v: 1, lint: c.lint, off: c.off, levels: c.levels }, null, 2)

/** Lee un archivo de configuración. Se ignora lo desconocido (reglas que esta versión no tiene, niveles inválidos) y se cuenta en `ignored`. null = no es una configuración del linter. */
export function parseLintConfig(raw: string): (LintConfig & { ignored: number }) | null {
  let v: { v?: unknown; lint?: unknown; off?: unknown; levels?: unknown } | null
  try { v = JSON.parse(raw) } catch { return null }
  if (!v || typeof v !== 'object' || v.v !== 1 || (v.off === undefined && v.levels === undefined && v.lint === undefined)) return null
  let ignored = 0
  const off = Array.isArray(v.off) ? [...new Set(v.off.filter((x): x is string => typeof x === 'string'))].filter(id => rule[id] || (ignored++, false)) : []
  const levels: Record<string, Level> = {}
  if (v.levels && typeof v.levels === 'object') {
    for (const [id, lv] of Object.entries(v.levels as Record<string, unknown>)) {
      if (!rule[id] || !LEVELS.includes(lv as Level)) { ignored++; continue }
      if (lv !== rule[id].level) levels[id] = lv as Level // solo lo que difiere del de fábrica
    }
  }
  return { lint: v.lint !== false, off, levels, ignored }
}

/** Convierte hallazgos que dependen del catálogo en diagnósticos (nivel, tooltip y arreglo), respetando reglas desactivadas y `-- nolint`. */
export function issueDiags(sql: string, issues: { rule: string; s: number; e: number; detail: string; fix?: { title: string; text: string } }[], disabled: readonly string[] = []): Diag[] {
  const ds: Diag[] = issues.filter(x => rule[x.rule] && !disabled.includes(x.rule)).map(x => ({
    rule: x.rule, level: levelOf(x.rule), s: x.s, e: x.e, message: explain(x.rule, x.detail),
    ...(x.fix ? { fixes: [{ title: x.fix.title, edits: [{ s: x.s, e: x.e, text: x.fix.text }] }] } : {}),
  }))
  return applyNolint(sql, ds)
}

/** Diagnósticos que necesitan el catálogo de la base `db`: tablas inexistentes, columnas, INSERT, EXEC y conversiones implícitas. */
export function catalogDiags(sql: string, cat: Catalog, db: string, disabled: readonly string[] = []): Diag[] {
  const issues = [
    ...missingTables(sql, cat).map(x => ({ rule: 'tabla-inexistente', s: x.s, e: x.e, detail: `«${x.full}» en la base «${db}»` })),
    ...catalogIssues(sql, cat),
  ]
  return issueDiags(sql, issues, disabled)
}

/** Texto del tooltip de una regla; `detail` (opcional) va entre el título y la explicación. */
export function explain(id: string, detail = '') {
  const r = rule[id]
  return `${r.title}${detail ? `\n${detail}` : ''}\n\n${r.why}\n\nPara silenciarla en esta línea: -- nolint: ${id}`
}

const W = (t: Tok | undefined, ...n: string[]) => t?.t === 'word' && n.includes(t.u)
const isName = (t: Tok | undefined) => !!t && (t.t === 'ident' || t.t === 'word' || t.t === 'var')
// una sentencia nueva (en el nivel 0) corta la búsqueda del WHERE de un UPDATE/DELETE
const STOP = new Set(['SELECT', 'INSERT', 'DELETE', 'UPDATE', 'EXEC', 'EXECUTE', 'DECLARE', 'IF', 'WHILE', 'BEGIN', 'PRINT', 'RETURN', 'MERGE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'COMMIT', 'ROLLBACK', 'THROW', 'RAISERROR', 'SET', 'OPEN', 'FETCH', 'CLOSE', 'DEALLOCATE', 'USE', 'WAITFOR', 'GOTO', 'BREAK', 'CONTINUE'])
const SARG_FUNCS = new Set(['YEAR', 'MONTH', 'DAY', 'DATEPART', 'DATEDIFF', 'DATEADD', 'CONVERT', 'CAST', 'ISNULL', 'COALESCE', 'UPPER', 'LOWER', 'LTRIM', 'RTRIM', 'TRIM', 'LEFT', 'RIGHT', 'SUBSTRING', 'REPLACE', 'LEN', 'FORMAT', 'ABS', 'ROUND'])
const FIRST_ARG_SKIP = new Set(['DATEPART', 'DATEDIFF', 'DATEADD', 'CONVERT']) // el primer argumento es una parte de fecha o un tipo
const CLAUSES = new Set(['SELECT', 'FROM', 'WHERE', 'ON', 'HAVING', 'SET', 'VALUES', 'JOIN', 'GROUP', 'ORDER'])
const TEXT_TYPES = new Set(['VARCHAR', 'NVARCHAR', 'CHAR', 'NCHAR', 'VARBINARY', 'BINARY'])

/** Índice del paréntesis que cierra al de `open`. */
function closeOf(t: Tok[], open: number) {
  let d = 0
  for (let i = open; i < t.length; i++) {
    if (t[i].t === 'lp') d++
    else if (t[i].t === 'rp' && --d === 0) return i
  }
  return t.length - 1
}

/** ¿Entre `from` y el fin de la sentencia hay un WHERE o un JOIN a nivel 0? */
function filtered(t: Tok[], from: number) {
  let depth = 0, cases = 0
  for (let k = from; k < t.length; k++) {
    const x = t[k]
    if (x.t === 'lp') depth++
    else if (x.t === 'rp') { if (--depth < 0) break }
    else if (depth === 0) {
      if (x.t === 'semi' || x.t === 'go') break
      if (x.t !== 'word') continue
      if (x.u === 'CASE') cases++
      else if (x.u === 'END') { if (cases-- === 0) break }
      else if (x.u === 'ELSE' && cases === 0) break
      else if (x.u === 'WHERE' || x.u === 'JOIN') return true
      else if (STOP.has(x.u)) break
    }
  }
  return false
}

/** Nombre (con puntos) que empieza en i: devuelve el índice siguiente y el último token, o null. */
function readName(t: Tok[], i: number) {
  if (!isName(t[i])) return null
  let last = i
  while (t[last + 1]?.t === 'dot' && isName(t[last + 2])) last += 2
  return { first: t[i], last: t[last], next: last + 1 }
}

const temp = (n: Tok) => n.text.startsWith('#') || n.t === 'var'

export function lint(sql: string, disabled: readonly string[] = []): Diag[] {
  const t = lex(sql)
  const out: Diag[] = []
  const off = new Set(disabled)
  const add = (id: string, s: number, e: number, fixes?: Fix[]) => {
    if (off.has(id)) return
    out.push({ rule: id, level: levelOf(id), s, e, message: explain(id), ...(fixes?.length ? { fixes } : {}) })
  }
  const fix = (title: string, ...edits: Fix['edits']): Fix[] => [{ title, edits }]

  // ¿hay una rutina (o vista) en el texto? Algunas reglas solo tienen sentido ahí.
  const routine = t.some((x, i) => W(x, 'CREATE', 'ALTER') && (W(t[i + 1], 'PROC', 'PROCEDURE', 'FUNCTION', 'TRIGGER', 'VIEW') || (W(t[i + 1], 'OR') && W(t[i + 2], 'ALTER'))))
  const closes = t.some(x => W(x, 'COMMIT', 'ROLLBACK'))
  const nocount = t.some((x, i) => W(x, 'SET') && W(t[i + 1], 'NOCOUNT') && W(t[i + 2], 'ON'))

  // pila de cláusulas para saber si estamos en WHERE/ON/HAVING/ORDER BY (los paréntesis restauran la cláusula de fuera)
  let clause = '', cl: string[] = []

  for (let i = 0; i < t.length; i++) {
    const x = t[i], p = t[i - 1], n = t[i + 1]
    if (x.t === 'lp') { cl.push(clause); continue }
    if (x.t === 'rp') { clause = cl.pop() ?? ''; continue }

    if (x.t === 'var') { if (x.text.toUpperCase() === '@@IDENTITY') add('identity', x.s, x.e, fix('Usar SCOPE_IDENTITY()', { s: x.s, e: x.e, text: 'SCOPE_IDENTITY()' })); continue }
    if (x.t === 'str') { if (W(p, 'LIKE') && x.text.startsWith("'%")) add('like-comodin-inicial', x.s, x.e); continue }
    if (x.t === 'num') { if (clause === 'ORDER' && (W(p, 'BY') || p?.t === 'comma')) add('order-by-numero', x.s, x.e); continue }

    if (x.t === 'star') {
      // lista del SELECT: tras SELECT/DISTINCT/ALL, TOP n, coma o «alias.»; no COUNT(*), no a * b, no EXISTS (SELECT *)
      const top = p?.t === 'num' && W(t[i - 2], 'TOP')
      const topPar = p?.t === 'rp' && (() => { let d = 0; for (let k = i - 1; k >= 0; k--) { if (t[k].t === 'rp') d++; else if (t[k].t === 'lp' && --d === 0) return W(t[k - 1], 'TOP') } return false })()
      if ((routine || !(top || topPar)) && (W(p, 'SELECT', 'DISTINCT', 'ALL') || top || topPar || p?.t === 'comma' || p?.t === 'dot')) { // consulta suelta: «TOP n *» es exploración y no se avisa
        let d = 0, exists = false
        for (let k = i - 1; k >= 0; k--) { // ¿el paréntesis que lo envuelve es de un EXISTS?
          if (t[k].t === 'rp') d++
          else if (t[k].t === 'lp' && d-- === 0) { exists = W(t[k - 1], 'EXISTS'); break }
        }
        if (!exists) add('select-star', x.s, x.e)
      }
      continue
    }

    if (x.t !== 'word') continue
    if (CLAUSES.has(x.u)) clause = x.u

    switch (x.u) {
      case 'UPDATE': {
        let j = i + 1
        if (W(t[j], 'TOP') && t[j + 1]?.t === 'lp') j = closeOf(t, j + 1) + 1
        const nm = isName(t[j]) && !W(t[j], 'SET') ? readName(t, j) : null
        if (!nm || temp(nm.first)) break
        let k = nm.next
        if (W(t[k], 'WITH') && t[k + 1]?.t === 'lp') k = closeOf(t, k + 1) + 1
        if (W(t[k], 'SET') && !filtered(t, k + 1)) add('update-sin-where', x.s, nm.last.e)
        break
      }
      case 'DELETE': {
        if (W(p, 'ON', 'FOR', 'AFTER', 'OF', 'THEN') || p?.t === 'comma') break // evento de trigger, ON DELETE CASCADE, MERGE
        let j = i + 1
        if (W(t[j], 'TOP') && t[j + 1]?.t === 'lp') j = closeOf(t, j + 1) + 1
        if (W(t[j], 'FROM')) j++
        const nm = isName(t[j]) && !W(t[j], 'WHERE') ? readName(t, j) : null
        if (!nm || temp(nm.first)) break
        if (!filtered(t, nm.next)) add('delete-sin-where', x.s, nm.last.e)
        break
      }
      case 'INSERT': {
        let j = i + 1
        if (W(t[j], 'INTO')) j++
        const nm = readName(t, j)
        if (!nm || temp(nm.first) || W(t[j], 'AS')) break
        let k = nm.next
        if (W(t[k], 'WITH') && t[k + 1]?.t === 'lp') k = closeOf(t, k + 1) + 1
        if (W(t[k], 'SELECT', 'VALUES', 'EXEC', 'EXECUTE')) add('insert-sin-columnas', x.s, nm.last.e)
        break
      }
      case 'NULL': {
        // «= NULL» / «<> NULL» en una condición (WHERE, ON, HAVING, IF, WHILE, CASE WHEN), no en SET/SELECT @x =/DECLARE
        const op = p?.t === 'op' && (p.text === '=' || p.text === '>' || p.text === '<') ? p : n?.t === 'op' && n.text === '=' ? n : null
        if (!op) break
        for (let k = i - 1; k >= 0; k--) {
          const y = t[k]
          if (y.t === 'rp') { let d = 0; for (; k >= 0; k--) { if (t[k].t === 'rp') d++; else if (t[k].t === 'lp' && --d === 0) break } continue }
          if (y.t === 'go' || y.t === 'semi') break
          if (W(y, 'WHERE', 'ON', 'HAVING', 'WHEN', 'IF', 'WHILE')) {
            const p2 = t[i - 2]
            const neg = op === p && p2?.t === 'op' && ((p2.text === '<' && p.text === '>') || (p2.text === '!' && p.text === '='))
            const eq = op === p && p.text === '=' && !(p2?.t === 'op' && ['<', '>', '!'].includes(p2.text))
            add('igual-null', x.s, x.e, neg || eq ? fix(neg ? 'Usar IS NOT NULL' : 'Usar IS NULL', { s: neg ? p2!.s : p!.s, e: x.e, text: neg ? 'IS NOT NULL' : 'IS NULL' }) : undefined)
            break
          }
          if (W(y, 'SET', 'SELECT', 'DECLARE', 'VALUES', 'INSERT', 'DEFAULT', 'THEN', 'ELSE', 'RETURN', 'EXEC', 'EXECUTE', 'UPDATE', 'DELETE', 'CREATE', 'ALTER', 'PROC', 'PROCEDURE', 'FUNCTION')) break
        }
        break
      }
      case 'NOLOCK': case 'READUNCOMMITTED': {
        // «WITH (NOLOCK)» o «(NOLOCK)» sola: se quita la sugerencia de tabla con los espacios que la preceden
        let fixes: Fix[] | undefined
        if (p?.t === 'lp' && n?.t === 'rp') {
          let s0 = W(t[i - 2], 'WITH') ? t[i - 2].s : p.s
          while (s0 > 0 && (sql[s0 - 1] === ' ' || sql[s0 - 1] === '\t')) s0--
          fixes = fix(`Quitar ${x.text}`, { s: s0, e: n.e, text: '' })
        }
        add('nolock', x.s, x.e, fixes)
        break
      }
      case 'READ': if (W(n, 'UNCOMMITTED')) add('nolock', x.s, n!.e, fix('Usar READ COMMITTED', { s: x.s, e: n!.e, text: 'READ COMMITTED' })); break
      case 'EXEC': case 'EXECUTE': if (n?.t === 'lp') add('exec-dinamico', x.s, x.e); break
      case 'UNION': if (!W(n, 'ALL')) add('union-all', x.s, x.e, fix('Usar UNION ALL', { s: x.e, e: x.e, text: ' ALL' })); break
      case 'CURSOR': if (W(t[i - 2], 'DECLARE')) add('cursor', x.s, x.e); break
      case 'BEGIN': {
        if (routine && W(n, 'TRAN', 'TRANSACTION') && !closes) add('begin-tran-sin-cierre', x.s, n!.e)
        break
      }
      case 'CREATE': case 'ALTER': {
        let j = i + 1
        if (W(t[j], 'OR') && W(t[j + 1], 'ALTER')) j += 2
        if (!W(t[j], 'PROC', 'PROCEDURE')) break
        const nm = readName(t, j + 1)
        if (!nm) break
        if (!nocount) {
          // tras el AS del encabezado (o tras el BEGIN que le sigue); los AS de los parámetros («@p AS int») no cuentan
          let d = 0, at = -1
          for (let k = nm.next; k < t.length; k++) {
            if (t[k].t === 'lp') d++
            else if (t[k].t === 'rp') d--
            else if (d === 0 && W(t[k], 'AS') && t[k - 1]?.t !== 'var' && !W(t[k - 1], 'WITH')) { at = k; break }
          }
          const begin = at >= 0 && W(t[at + 1], 'BEGIN')
          add('set-nocount', t[j].s, nm.last.e, at < 0 ? undefined : fix('Agregar SET NOCOUNT ON', { s: t[at + (begin ? 1 : 0)].e, e: t[at + (begin ? 1 : 0)].e, text: begin ? '\n        SET NOCOUNT ON;' : '\n    SET NOCOUNT ON;' }))
        }
        if (/^\[?sp_/i.test(nm.last.text)) add('prefijo-sp', nm.last.s, nm.last.e)
        break
      }
      default:
        if (TEXT_TYPES.has(x.u) && n?.t !== 'lp' && !(p?.t === 'dot')) {
          const sizes = /^(N?VAR|VARBINARY)/.test(x.u) ? ['50', 'MAX'] : ['50']
          add('tipo-sin-longitud', x.s, x.e, sizes.map(z => ({ title: `Usar ${x.text}(${z})`, edits: [{ s: x.e, e: x.e, text: `(${z})` }] })))
        }
        else if (SARG_FUNCS.has(x.u) && n?.t === 'lp' && (clause === 'WHERE' || clause === 'ON' || clause === 'HAVING') && p?.t !== 'dot') {
          const close = closeOf(t, i + 1)
          let skipTo = -1 // tras AS (CAST) o la primera coma (partes de fecha / tipo de CONVERT) no hay columnas
          if (FIRST_ARG_SKIP.has(x.u)) { let d = 0; for (let k = i + 2; k < close; k++) { if (t[k].t === 'lp') d++; else if (t[k].t === 'rp') d--; else if (d === 0 && t[k].t === 'comma') { skipTo = k; break } } }
          let col = false
          for (let k = skipTo >= 0 ? skipTo + 1 : i + 2; k < close && !col; k++) {
            const y = t[k]
            if ((W(y, 'AS') && x.u === 'CAST') || W(y, 'SELECT')) break // CAST(col AS tipo): el tipo no cuenta; una subconsulta es otro asunto
            col = y.t === 'ident' || (y.t === 'word' && t[k + 1]?.t !== 'lp' && !/^(NULL|AS|CASE|WHEN|THEN|ELSE|END|AND|OR|NOT|IS|IN|DISTINCT|ALL|TOP|BOTH|LEADING|TRAILING|FROM)$/.test(y.u))
          }
          const ne = (a?: Tok, b?: Tok) => a?.t === 'op' && b?.t === 'op' && ((a.text === '<' && b.text === '>') || (a.text === '!' && b.text === '='))
          if (col && !ne(t[close + 1], t[close + 2]) && !ne(t[i - 2], p)) { // «<>» no usa índice: no hay nada que mejorar
            // ISNULL(col, a) = b  →  col = b  (si a ≠ b los NULL no cuentan)  /  (col = a OR col IS NULL)  (si a = b)
            let fixes: Fix[] | undefined
            const comma = t.findIndex((y, k) => k > i + 1 && k < close && y.t === 'comma')
            const lit = (y?: Tok) => y?.t === 'num' || y?.t === 'str'
            const cols = comma > i + 2 ? t.slice(i + 2, comma) : []
            const isCol = cols.length > 0 && cols.length % 2 === 1 && cols.every((y, k) => (k % 2 ? y.t === 'dot' : isName(y)))
            const eqOp = t[close + 1]?.t === 'op' && t[close + 1].text === '=' && lit(t[close + 2])
            if (x.u === 'ISNULL' && isCol && comma === close - 2 && lit(t[comma + 1]) && eqOp && p?.t !== 'op') {
              const c = sql.slice(cols[0].s, cols[cols.length - 1].e), a = t[comma + 1].text, b = t[close + 2].text
              fixes = a.toLowerCase() === b.toLowerCase()
                ? fix(`Usar (${c} = ${a} OR ${c} IS NULL)`, { s: x.s, e: t[close + 2].e, text: `(${c} = ${a} OR ${c} IS NULL)` })
                : fix(`Usar ${c} = ${b}`, { s: x.s, e: t[close + 2].e, text: `${c} = ${b}` })
            }
            add('funcion-en-columna', x.s, x.e, fixes)
          }
        }
    }
  }

  return applyNolint(sql, out)
}

/**
 * Cambio que silencia una regla en la línea de `at`: agrega « -- nolint: regla» al final de la línea o, si ya hay una lista, la regla a esa lista.
 * null si la línea ya silencia todo (« -- nolint» sin lista).
 */
export function nolintEdit(sql: string, at: number, ruleId: string): { s: number; e: number; text: string } | null {
  const ls = sql.lastIndexOf('\n', at - 1) + 1
  let le = sql.indexOf('\n', at)
  if (le < 0) le = sql.length
  if (sql[le - 1] === '\r') le--
  const m = /--\s*nolint(?::\s*([\w\-,\s]*[\w\-]))?/i.exec(sql.slice(ls, le))
  if (!m) return { s: le, e: le, text: ` -- nolint: ${ruleId}` }
  if (!m[1]) return null
  const end = ls + m.index + m[0].length
  return { s: end, e: end, text: `, ${ruleId}` }
}

/** «-- nolint» en la línea (o sola en la anterior) silencia: todo, o las reglas que liste. */
export function applyNolint<T extends { rule: string; s: number }>(sql: string, out: T[]): T[] {
  if (out.length && /nolint/i.test(sql)) {
    const lines = sql.split(/\r?\n/)
    const starts: number[] = []
    let acc = 0
    for (const l of lines) { starts.push(acc); acc += l.length + (sql[acc + l.length] === '\r' ? 2 : 1) }
    const lineOf = (off: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= off) lo = m; else hi = m - 1 } return lo }
    const silences = (line: number, id: string) => {
      const m = /--\s*nolint(?::\s*([\w\-,\s]+))?/i.exec(lines[line] ?? '')
      if (!m) return false
      return !m[1] || m[1].split(',').map(s => s.trim().toLowerCase()).includes(id)
    }
    return out.filter(d => { const l = lineOf(d.s); return !(silences(l, d.rule) || (l > 0 && /^\s*--/.test(lines[l - 1]) && silences(l - 1, d.rule))) })
  }
  return out
}
