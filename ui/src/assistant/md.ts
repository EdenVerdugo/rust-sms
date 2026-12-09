// Texto del asistente → bloques (texto y código) y HTML seguro para el texto. Puro y sin DOM: se prueba con Node.

export type Block = { kind: 'text'; text: string } | { kind: 'code'; lang: string; text: string }

/** Parte el texto por vallas ``` en bloques de texto y de código. Una valla sin cerrar (respuesta a medias) cuenta como código hasta el final. */
export function blocks(src: string): Block[] {
  const out: Block[] = []
  let text: string[] = []
  let code: string[] | null = null
  let lang = ''
  const flush = () => {
    const t = text.join('\n').replace(/^\n+|\n+$/g, '')
    if (t) out.push({ kind: 'text', text: t })
    text = []
  }
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const fence = /^```(.*)$/.exec(line)
    if (code === null) {
      if (fence) { flush(); code = []; lang = fence[1].trim().toLowerCase() } else text.push(line)
    } else if (fence && fence[1].trim() === '') {
      out.push({ kind: 'code', lang, text: code.join('\n') })
      code = null
    } else code.push(line)
  }
  if (code !== null) out.push({ kind: 'code', lang, text: code.join('\n') })
  else flush()
  return out
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Una línea de texto a HTML. Todo se escapa primero, así que solo salen las etiquetas de aquí: `código`, **negrita**, *cursiva* / _cursiva_, ~~tachado~~
 * y [texto](https://…) (solo http, https y mailto; el enlace lleva data-href: la interfaz lo abre fuera, sin navegar la ventana).
 */
export function inline(line: string): string {
  const codes: string[] = []
  // los `código` se apartan primero: lo que llevan dentro no se interpreta
  let t = esc(line).replace(/`([^`]+)`/g, (_m, c: string) => `\u0000${codes.push(`<code>${c}</code>`) - 1}\u0000`)
  t = t
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>') // snake_case no cuenta: el guion bajo debe abrir tras un espacio
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, '<a href="#" data-href="$2">$1</a>')
  return t.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => codes[Number(n)])
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()) // ponytail: un | escapado dentro de una celda no se admite

function renderList(items: { indent: number; ordered: boolean; text: string }[]): string {
  let html = ''
  const stack: { indent: number; tag: string }[] = []
  for (const it of items) {
    while (stack.length && it.indent < stack[stack.length - 1].indent) html += `</li></${stack.pop()!.tag}>`
    const top = stack[stack.length - 1]
    if (!top || it.indent > top.indent) {
      const tag = it.ordered ? 'ol' : 'ul'
      stack.push({ indent: it.indent, tag })
      html += `<${tag}><li>${inline(it.text)}`
    } else html += `</li><li>${inline(it.text)}`
  }
  while (stack.length) html += `</li></${stack.pop()!.tag}>`
  return html
}

/** Markdown (sin bloques de código: esos los separa `blocks`) a HTML seguro: títulos, listas con anidado, tablas, citas, línea, párrafos y el formato en línea de `inline`. */
export function render(src: string): string {
  const lines = src.split('\n').map(l => l.replace(/\r$/, ''))
  const out: string[] = []
  const startsBlock = (l: string, next?: string) => /^#{1,6}\s/.test(l) || LIST.test(l) || /^\s*>/.test(l) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(l) || (l.includes('|') && next !== undefined && SEP.test(next))
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (!l.trim()) { i++; continue }
    const h = /^(#{1,6})\s+(.*)$/.exec(l)
    if (h) { const n = Math.min(h[1].length + 2, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue } // # → h3: el panel es angosto
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; continue }
    if (l.includes('|') && i + 1 < lines.length && SEP.test(lines[i + 1])) {
      const head = cells(l)
      const align = cells(lines[i + 1]).map(c => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''))
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]))
      const td = (tag: string, c: string, k: number) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`
      out.push(`<table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => td('td', r[k] ?? '', k)).join('')}</tr>`).join('')}</tbody></table>`)
      continue
    }
    if (/^\s*>/.test(l)) {
      const q: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(`<blockquote>${render(q.join('\n'))}</blockquote>`)
      continue
    }
    if (LIST.test(l)) {
      const items: { indent: number; ordered: boolean; text: string }[] = []
      while (i < lines.length) {
        const m = LIST.exec(lines[i])
        if (m) { items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] }); i++ }
        else if (items.length && lines[i].trim() && /^\s{2,}\S/.test(lines[i])) { items[items.length - 1].text += ' ' + lines[i].trim(); i++ } // continuación sangrada del elemento
        else break
      }
      out.push(renderList(items))
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i], lines[i + 1]))) para.push(lines[i++])
    out.push(`<p>${para.map(inline).join('<br>')}</p>`)
  }
  return out.join('')
}
