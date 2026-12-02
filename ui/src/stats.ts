// Estadísticas de SET STATISTICS IO / TIME: llegan como mensajes de texto del servidor, en el idioma de la sesión
// (inglés o español). Se acumulan por tabla al vuelo, así un ciclo que ejecuta miles de instrucciones no llena la memoria.
// Puro y sin DOM: se prueba con Node.

export interface IoRow { table: string; scans: number; logical: number; physical: number; readAhead: number; lobLogical: number; lobPhysical: number }
export interface Times { cpu: number; elapsed: number; count: number }

export class StatsAcc {
  private io = new Map<string, IoRow>()
  compile: Times = { cpu: 0, elapsed: 0, count: 0 }
  exec: Times = { cpu: 0, elapsed: 0, count: 0 }

  /** Procesa un mensaje del servidor; devuelve true si era de estadísticas (y por tanto no hace falta mostrarlo como mensaje). */
  add(text: string): boolean {
    return this.addIo(text) || this.addTime(text)
  }

  private addIo(text: string): boolean {
    // "Table 'Orders'. Scan count 1, logical reads 3, ..." / "Tabla 'Orders'. Recuento de exámenes 1, lecturas lógicas 3, ..."
    const m = /^\s*(?:Table|Tabla)\s+'((?:[^']|'')*)'\.\s*(.*?)\s*$/is.exec(text)
    if (!m) return false
    const row: IoRow = { table: m[1].replace(/''/g, "'"), scans: 0, logical: 0, physical: 0, readAhead: 0, lobLogical: 0, lobPhysical: 0 }
    let any = false
    for (const part of m[2].replace(/\.$/, '').split(',')) {
      const kv = /^\s*(.*?)\s+(\d+)\s*$/.exec(part)
      if (!kv) continue
      const label = kv[1].toLowerCase(), n = Number(kv[2])
      const lob = /\blob\b/.test(label)
      const server = /page server|servidor de p/.test(label) // lecturas del servidor de páginas (Hyperscale): no se cuentan
      if (/scan count|exámenes|exámen|examenes|recuento de ex/.test(label)) { row.scans = n; any = true }
      else if (server) continue
      else if (/logical reads|lecturas lógicas|lecturas logicas/.test(label)) { if (lob) row.lobLogical = n; else row.logical = n; any = true }
      else if (/physical reads|lecturas físicas|lecturas fisicas/.test(label)) { if (lob) row.lobPhysical = n; else row.physical = n; any = true }
      else if (/read-ahead|anticipad/.test(label)) { if (!lob) row.readAhead = n; any = true }
    }
    if (!any) return false
    const cur = this.io.get(row.table)
    if (!cur) this.io.set(row.table, row)
    else for (const k of ['scans', 'logical', 'physical', 'readAhead', 'lobLogical', 'lobPhysical'] as const) cur[k] += row[k]
    return true
  }

  private addTime(text: string): boolean {
    // "SQL Server Execution Times:\n CPU time = 0 ms, elapsed time = 0 ms." / "Tiempos de ejecución de SQL Server: Tiempo de CPU = 0 ms, tiempo transcurrido = 0 ms."
    const t = /(\d+)\s*ms\D+(\d+)\s*ms/s.exec(text)
    if (!t || !/(execution times|parse and compile|tiempos de ejecuci|an[aá]lisis y compilaci)/i.test(text)) return false
    const target = /parse and compile|an[aá]lisis y compilaci/i.test(text) ? this.compile : this.exec
    target.cpu += Number(t[1]); target.elapsed += Number(t[2]); target.count++
    return true
  }

  /** Tablas ordenadas por lecturas lógicas (las que más pesan primero). */
  rows(): IoRow[] {
    return [...this.io.values()].sort((a, b) => b.logical + b.lobLogical - (a.logical + a.lobLogical))
  }

  totals(): IoRow {
    const t: IoRow = { table: 'Total', scans: 0, logical: 0, physical: 0, readAhead: 0, lobLogical: 0, lobPhysical: 0 }
    for (const r of this.io.values()) for (const k of ['scans', 'logical', 'physical', 'readAhead', 'lobLogical', 'lobPhysical'] as const) t[k] += r[k]
    return t
  }

  get empty() { return !this.io.size && !this.compile.count && !this.exec.count }
}

export interface Stats { io: IoRow[]; total: IoRow; compile: Times; exec: Times }
export const snapshot = (a: StatsAcc): Stats => ({ io: a.rows(), total: a.totals(), compile: { ...a.compile }, exec: { ...a.exec } })
