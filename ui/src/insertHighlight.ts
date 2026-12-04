// Resaltado cruzado de un INSERT: con el cursor en una columna de "(col1, col2)" se ilumina su valor en VALUES (...) o SELECT, y al revés.
// Portado de OrbitariumSQL (Workspace.tsx). Solo mira texto + cursor, así que sirve para cualquier INSERT (a mano, pegado o del snippet de Tab). Puro y sin DOM.

// separa por comas de nivel superior, respetando strings 'entre comillas' (con '' como escape),
// paréntesis anidados y comentarios de línea "-- ..." (para no partir mal un valor tipo
// 'Doe, John', una llamada a función, o una coma que en realidad está adentro de un comentario,
// ej. una columna comentada "--a.Row," en medio de una lista de SELECT).
function splitTopLevel(text: string): { value: string; start: number; end: number }[] {
  const parts: { value: string; start: number; end: number }[] = []
  let depth = 0
  let inString = false
  let inLineComment = false
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inString) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++
        else inString = false
      }
      continue
    }
    if (ch === "'") inString = true
    else if (ch === '-' && text[i + 1] === '-') inLineComment = true
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ',' && depth === 0) {
      parts.push({ value: text.slice(start, i), start, end: i })
      start = i + 1
    }
  }
  parts.push({ value: text.slice(start), start, end: text.length })
  return parts
}

// "INSERT INTO Tabla (col1, col2) OUTPUT INSERTED.col1 INTO @Temp SELECT 1, 2" — el OUTPUT (con
// su propio INTO, que no es el VALUES/SELECT que se busca) puede meterse entre la lista de
// columnas y el VALUES/SELECT real. Devuelve la posición justo después del OUTPUT completo (y su
// INTO + destino, si tiene), o la misma `pos` tal cual si ahí no hay ningún OUTPUT.
function skipOutputClause(text: string, pos: number): number {
  let i = pos
  // espacios y comentarios de línea antes de OUTPUT — ej. "(...) --#3\nOUTPUT ...", un comentario
  // numerando el paso (estilo muy usado en los SPs reales) justo después de la lista de columnas,
  // antes de llegar al OUTPUT. Sin saltarlos acá, el chequeo de abajo nunca reconoce el OUTPUT.
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (text[i] === '-' && text[i + 1] === '-') {
      while (i < text.length && text[i] !== '\n') i++
    } else {
      break
    }
  }
  if (text.slice(i, i + 6).toUpperCase() !== 'OUTPUT' || /\w/.test(text[i + 6] ?? '')) return pos
  i += 6

  // recorre la lista de columnas del OUTPUT (ej. "INSERTED.Col1, INSERTED.Col2 AS X") hasta el
  // INTO/VALUES/SELECT de nivel superior — mismo criterio que el resto de esta función: respeta
  // paréntesis (funciones dentro de la lista), strings y comentarios de línea.
  let depth = 0
  let inString = false
  let inLineComment = false
  for (; i < text.length; i++) {
    const ch = text[i]
    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inString) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++
        else inString = false
      }
      continue
    }
    if (ch === "'") {
      inString = true
      continue
    }
    if (ch === '-' && text[i + 1] === '-') {
      inLineComment = true
      continue
    }
    if (ch === '(') {
      depth++
      continue
    }
    if (ch === ')') {
      depth--
      continue
    }
    if (depth !== 0) continue

    const boundaryBefore = !/\w/.test(text[i - 1] ?? ' ')
    if (boundaryBefore && text.slice(i, i + 4).toUpperCase() === 'INTO' && !/\w/.test(text[i + 4] ?? ' ')) {
      // el destino del OUTPUT ("INTO @Temp" / "INTO #Temp (Col1)") — un identificador (con
      // puntos/@/#) y, si sigue, una lista de columnas entre paréntesis, ninguno de los dos es el
      // VALUES/SELECT que se busca.
      i += 4
      while (i < text.length && /\s/.test(text[i])) i++
      while (i < text.length && /[\w.@#$]/.test(text[i])) i++
      while (i < text.length && /\s/.test(text[i])) i++
      if (text[i] === '(') {
        let pd = 1
        i++
        while (i < text.length && pd > 0) {
          if (text[i] === '(') pd++
          else if (text[i] === ')') pd--
          i++
        }
      }
      return i
    }
    if (
      boundaryBefore &&
      ((text.slice(i, i + 6).toUpperCase() === 'VALUES' && !/\w/.test(text[i + 6] ?? ' ')) ||
        (text.slice(i, i + 6).toUpperCase() === 'SELECT' && !/\w/.test(text[i + 6] ?? ' ')))
    ) {
      // OUTPUT sin INTO (las filas insertadas se devuelven al cliente en vez de guardarse en una
      // tabla) — el propio VALUES/SELECT del INSERT cierra la lista de columnas del OUTPUT.
      return i
    }
  }
  return i
}

export function findInsertColumnHighlight(text: string, cursorOffset: number): { start: number; end: number } | null {
  // el "INSERT INTO Tabla (col1, col2)" más cercano ANTES (o encima) del cursor — común a las dos
  // formas, que recién se distinguen por lo que sigue después de la lista de columnas.
  const insertRe = /INSERT\s+INTO\s+[^\s(]+\s*\(/gi
  let lastInsert: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = insertRe.exec(text))) {
    if (m.index > cursorOffset) break
    lastInsert = m
  }
  if (!lastInsert) return null

  const columnsOpen = lastInsert.index + lastInsert[0].length - 1
  let depth = 0
  let columnsClose = -1
  for (let i = columnsOpen; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) {
      columnsClose = i
      break
    }
  }
  if (columnsClose === -1) return null

  // "OUTPUT INSERTED.col INTO @Temp" (o sin INTO) entre la lista de columnas y el VALUES/SELECT
  // real — sin esto, afterCols nunca matchea VALUES/SELECT (hay texto del OUTPUT de por medio) y
  // el resaltado simplemente no aparece en un INSERT con OUTPUT.
  const contentStart = skipOutputClause(text, columnsClose + 1)
  const afterCols = text.slice(contentStart)
  const valuesMatch = afterCols.match(/^\s*VALUES\s*\(/i)
  // DISTINCT/TOP(n)[PERCENT] opcionales entre SELECT y la lista de columnas — mismo orden que
  // acepta T-SQL de verdad. WITH TIES no se contempla (correría el resaltado unas posiciones si
  // aparece, caso raro para esto).
  const selectMatch = !valuesMatch && afterCols.match(/^\s*SELECT\b\s*(DISTINCT\s+)?(TOP\s*\(?\s*\d+\s*\)?\s*(PERCENT\s+)?)?/i)

  let listStart: number
  let listEnd: number
  if (valuesMatch) {
    listStart = contentStart + valuesMatch[0].length
    let vDepth = 1
    listEnd = -1
    for (let i = listStart; i < text.length; i++) {
      if (text[i] === '(') vDepth++
      else if (text[i] === ')' && --vDepth === 0) {
        listEnd = i
        break
      }
    }
    if (listEnd === -1) return null
  } else if (selectMatch) {
    listStart = contentStart + selectMatch[0].length
    // el FROM de nivel superior que cierra la lista de columnas del SELECT — respeta paréntesis
    // (subqueries dentro de la lista), strings y comentarios de línea, igual que splitTopLevel. Un
    // SELECT sin FROM (armando una fila a mano, ej. "SELECT @Id, GETDATE(), 'msg'" para un log) es
    // válido y común — sin más límite, esta búsqueda seguiría de largo por el resto del
    // procedimiento hasta encontrar CUALQUIER FROM posterior (de otra sentencia, quién sabe
    // cuántas líneas después), iluminando ese tramo entero como si fuera parte de este INSERT. Un
    // ';' o un renglón en blanco (separador natural entre sentencias en un batch T-SQL sin ';')
    // también cierran la lista, lo que aparezca primero.
    let sDepth = 0
    let inString = false
    let inLineComment = false
    listEnd = -1
    for (let i = listStart; i < text.length; i++) {
      const ch = text[i]
      if (inLineComment) {
        if (ch === '\n') inLineComment = false
        continue
      }
      if (inString) {
        if (ch === "'") {
          if (text[i + 1] === "'") i++
          else inString = false
        }
        continue
      }
      if (ch === "'") inString = true
      else if (ch === '-' && text[i + 1] === '-') inLineComment = true
      else if (ch === '(') sDepth++
      else if (ch === ')') sDepth--
      else if (sDepth === 0 && ch === ';') {
        listEnd = i
        break
      } else if (
        sDepth === 0 &&
        text.slice(i, i + 4).toLowerCase() === 'from' &&
        !/\w/.test(text[i - 1] ?? ' ') &&
        !/\w/.test(text[i + 4] ?? ' ')
      ) {
        listEnd = i
        break
      } else if (sDepth === 0 && ch === '\n') {
        let j = i + 1
        while (j < text.length && (text[j] === ' ' || text[j] === '\t' || text[j] === '\r')) j++
        if (j >= text.length || text[j] === '\n') {
          listEnd = i
          break
        }
      }
    }
    if (listEnd === -1) return null
  } else {
    return null
  }

  const columnParts = splitTopLevel(text.slice(columnsOpen + 1, columnsClose))
  const valueParts = splitTopLevel(text.slice(listStart, listEnd))

  // recorta espacios/saltos de línea Y comentarios de línea "-- ..." del segmento (para no
  // iluminar la indentación ni una columna comentada que haya quedado pegada al mismo segmento
  // que el valor real — ej. "--a.Row,\n  COALESCE(...) CP" es UN solo segmento porque la coma de
  // "--a.Row," está adentro del comentario, pero solo "COALESCE(...) CP" es lo que corresponde
  // iluminar) y traduce sus offsets, relativos al slice de donde salió, a offsets del texto completo.
  const trimmedRange = (part: { value: string; start: number; end: number }, base: number) => {
    const value = part.value
    // salta espacios y, si sigue un comentario de línea completo, lo salta también — se repite
    // por si hay varias líneas comentadas seguidas antes del código real.
    let from = 0
    for (;;) {
      while (from < value.length && /\s/.test(value[from])) from++
      if (value[from] === '-' && value[from + 1] === '-') {
        while (from < value.length && value[from] !== '\n') from++
      } else {
        break
      }
    }
    // si después del código real queda un comentario colgado (el valor no tiene coma que lo separe
    // de un "-- nota" en la misma línea, ej. el último de la lista), se corta ahí — respeta strings
    // igual que splitTopLevel, para no cortar un '--' que en realidad está adentro de un literal.
    let to = value.length
    let inString = false
    for (let i = from; i < value.length; i++) {
      const ch = value[i]
      if (inString) {
        if (ch === "'") {
          if (value[i + 1] === "'") i++
          else inString = false
        }
        continue
      }
      if (ch === "'") inString = true
      else if (ch === '-' && value[i + 1] === '-') {
        to = i
        break
      }
    }
    while (to > from && /\s/.test(value[to - 1])) to--
    return { start: base + part.start + from, end: base + part.start + to }
  }

  if (cursorOffset >= columnsOpen + 1 && cursorOffset <= columnsClose) {
    // cursor sobre una columna de "(col1, col2)" — ilumina el valor/columna que le corresponde en
    // VALUES(...)/SELECT.
    const cursorInCols = cursorOffset - (columnsOpen + 1)
    const columnIndex = columnParts.findIndex((p) => cursorInCols >= p.start && cursorInCols <= p.end)
    if (columnIndex === -1) return null
    const target = valueParts[columnIndex]
    return target ? trimmedRange(target, listStart) : null
  }

  if (cursorOffset >= listStart && cursorOffset <= listEnd) {
    // cursor sobre un valor/columna de VALUES(...)/SELECT — ilumina la columna que le corresponde
    // en "(col1, col2)" (comportamiento original de esta función).
    const cursorInValues = cursorOffset - listStart
    const valueIndex = valueParts.findIndex((p) => cursorInValues >= p.start && cursorInValues <= p.end)
    if (valueIndex === -1) return null
    const target = columnParts[valueIndex]
    return target ? trimmedRange(target, columnsOpen + 1) : null
  }

  return null
}

/** Ilumina, mientras se mueve el cursor, el valor/columna que le corresponde del otro lado del INSERT. */
export function registerInsertHighlight(editor: import('monaco-editor').editor.IStandaloneCodeEditor) {
  const deco = editor.createDecorationsCollection()
  editor.onDidChangeCursorPosition(() => {
    const model = editor.getModel()
    const pos = editor.getPosition()
    const m = model && pos ? findInsertColumnHighlight(model.getValue(), model.getOffsetAt(pos)) : null
    if (!model || !m) return deco.clear()
    const a = model.getPositionAt(m.start), b = model.getPositionAt(m.end)
    deco.set([{ range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column }, options: { inlineClassName: 'insert-column-highlight' } }])
  })
}
