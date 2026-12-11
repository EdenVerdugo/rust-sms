/// <reference types="node" />
// Pruebas de copyjob.ts (estado persistente de la copia, clasificación de errores de red). Ejecutar: npm test
import assert from 'node:assert/strict'
import { NetTimeout, fmtDuration, isNetworkError, jobComplete, newJobId, newSeed, parseJob, tableComplete, type CopyJob, type JobTable } from './copyjob.ts'

// errores de red: texto del backend que no es de SQL, o de SQL pero de transporte / fatales; nunca errores de JS ni de datos
assert.ok(isNetworkError('Se ha forzado la interrupción de una conexión existente por el host remoto. (os error 10054)'))
assert.ok(isNetworkError('I/O error: timed out'))
assert.ok(isNetworkError(new NetTimeout()))
assert.ok(isNetworkError('Msg 10054, nivel 20, línea 0: transport-level error'))
assert.ok(isNetworkError('Msg 233, nivel 20, línea 0: x'))
assert.ok(isNetworkError('Msg 4060, nivel 21, línea 1: base inaccesible (fatal)'))
assert.ok(!isNetworkError('Msg 2627, nivel 14, línea 1: Violation of PRIMARY KEY constraint')) // error de datos: reintentar no sirve
assert.ok(!isNetworkError('Msg 207, nivel 16, línea 1: Invalid column name'))
assert.ok(!isNetworkError('Msg 50000, nivel 16, línea 9: Msg 2627: Violation of PRIMARY KEY')) // el que relanza la carga transaccional
assert.ok(!isNetworkError('PASSWORD_REQUIRED'))
assert.ok(!isNetworkError('cancelado'))
assert.ok(!isNetworkError('sin conexión'))
assert.ok(!isNetworkError(new Error('Filtro de dbo.X: columna inválida'))) // errores de JS: no se reintentan
assert.ok(!isNetworkError(undefined))

assert.deepEqual([fmtDuration(0), fmtDuration(45_000), fmtDuration(12 * 60_000), fmtDuration(65 * 60_000), fmtDuration(6 * 3600_000)], ['0 s', '45 s', '12 min', '1 h 05 min', '6 h 00 min'])

// completitud: omitida o con estructura, datos e índices
const T = (o: Partial<JobTable>): JobTable => ({ key: 'dbo.a', on: true, data: true, where: '', wcount: null, count: 0, mb: 0, st: 'pending', copied: 0, extras: false, ...o })
assert.ok(tableComplete(T({ st: 'done', extras: true })))
assert.ok(!tableComplete(T({ st: 'done', extras: false })))
assert.ok(!tableComplete(T({ st: 'copying', extras: true })))
assert.ok(tableComplete(T({ on: false })))
assert.ok(tableComplete(T({ st: 'skipped' })))
const job = (o: Partial<CopyJob> = {}): CopyJob => ({ v: 1, id: 'x', started: 1, updated: 2, source: { profileId: 'p1', db: 'a' }, dst: { profileId: 'p2', db: 'b' }, dstDb: 'b', newDb: '', replace: false, withModules: true, maskTerms: 'tel', maxRows: '', batch: '1000', maskSeed: 5, dbReady: true, modsDone: false, tables: [T({ st: 'done', extras: true })], log: [], ...o })
assert.ok(!jobComplete(job())) // faltan los módulos
assert.ok(jobComplete(job({ modsDone: true })))
assert.ok(jobComplete(job({ withModules: false })))
assert.ok(!jobComplete(job({ withModules: false, tables: [T({ st: 'failed' })] })))

// ida y vuelta por JSON; lo inválido se descarta
const j = job({ modsDone: true, log: [{ ok: true, text: 'hola' }] })
assert.deepEqual(parseJob(JSON.stringify(j)), j)
assert.equal(parseJob(''), null); assert.equal(parseJob(null), null); assert.equal(parseJob('   '), null); assert.equal(parseJob('{no es json'), null)
assert.equal(parseJob(JSON.stringify({ ...j, v: 2 })), null)
assert.equal(parseJob(JSON.stringify({ ...j, tables: 'x' })), null)
assert.equal(parseJob(JSON.stringify({ ...j, maskSeed: 'no' })), null)
assert.deepEqual(parseJob(JSON.stringify({ ...j, log: undefined }))?.log, []) // un log ausente no invalida el trabajo

assert.ok(Number.isInteger(newSeed()) && newSeed() >= 0)
assert.notEqual(newJobId(), newJobId())

console.log('copyjob: ok')
