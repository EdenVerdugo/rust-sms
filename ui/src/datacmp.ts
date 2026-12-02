// Sincronizar los datos de una tabla: del resultado de comparar origen y destino (por llave) sale el script que deja el destino igual.
// Puro y sin DOM: se prueba con Node.
import type { Value } from './api.ts'
import { literal } from './gridedit.ts'

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'

export interface Col { name: string; type: string; identity?: boolean } // type = categoría del servidor
export interface Update { key: Value[]; set: { col: Col; value: Value }[] }
export interface Ops { deletes: Value[][]; updates: Update[]; inserts: Value[][] }

export const MAX_STATEMENTS = 2000 // más que esto no se aplica de una vez: se abre el script para revisarlo y ejecutarlo por partes

const esc = (t: string) => t.replace(/'/g, "''").replace(/%/g, '%%')
const where = (keys: Col[], key: Value[]) => keys.map((k, i) => `${q(k.name)} ${key[i] === null ? 'IS NULL' : `= ${literal(key[i], k.type)}`}`).join(' AND ')
const keyText = (keys: Col[], key: Value[]) => keys.map((k, i) => `${k.name} = ${key[i]}`).join(', ')

/**
 * Script en una transacción: primero los DELETE (así no chocan con llaves únicas), luego los UPDATE y al final los INSERT.
 * Cada sentencia debe afectar exactamente una fila; si no, ROLLBACK y error. `cols` son las columnas que se insertan, en el orden de `inserts`.
 */
export function buildDataScript(table: string, keys: Col[], cols: Col[], ops: Ops): string {
  const out: string[] = ['SET XACT_ABORT ON;', 'DECLARE @n int;', 'BEGIN TRAN;']
  const check = (what: string, key: string) => `IF @n <> 1 BEGIN ROLLBACK TRAN; RAISERROR(N'${esc(`${what} (${key}) afectó`)} %d filas en vez de 1: se revirtió todo.', 16, 1, @n); RETURN; END`
  for (const k of ops.deletes) {
    out.push(`DELETE FROM ${table} WHERE ${where(keys, k)}; SET @n = @@ROWCOUNT;`, check('El DELETE', keyText(keys, k)))
  }
  for (const u of ops.updates) {
    out.push(`UPDATE ${table} SET ${u.set.map(s => `${q(s.col.name)} = ${literal(s.value, s.col.type)}`).join(', ')} WHERE ${where(keys, u.key)}; SET @n = @@ROWCOUNT;`, check('El UPDATE', keyText(keys, u.key)))
  }
  if (ops.inserts.length) {
    const identity = cols.some(c => c.identity)
    if (identity) out.push(`SET IDENTITY_INSERT ${table} ON;`)
    const list = cols.map(c => q(c.name)).join(', ')
    const keyIdx = keys.map(k => cols.findIndex(c => c.name === k.name))
    for (const row of ops.inserts) {
      out.push(`INSERT INTO ${table} (${list}) VALUES (${row.map((v, i) => literal(v, cols[i].type)).join(', ')}); SET @n = @@ROWCOUNT;`, check('El INSERT', keyText(keys, keyIdx.map(i => (i >= 0 ? row[i] : null)))))
    }
    if (identity) out.push(`SET IDENTITY_INSERT ${table} OFF;`)
  }
  out.push('COMMIT TRAN;')
  return out.join('\n')
}

export const statementCount = (o: Ops) => o.deletes.length + o.updates.length + o.inserts.length
