/// <reference types="node" />
// Pruebas del analizador de SET STATISTICS IO / TIME. Ejecutar: npm test
import assert from 'node:assert/strict'
import { snapshot, StatsAcc } from './stats.ts'

const a = new StatsAcc()

// inglés
assert.ok(a.add("Table 'Orders'. Scan count 1, logical reads 120, physical reads 2, page server reads 0, read-ahead reads 5, page server read-ahead reads 0, lob logical reads 7, lob physical reads 1, lob page server reads 0, lob read-ahead reads 0, lob page server read-ahead reads 0."))
assert.ok(a.add("Table 'Customers'. Scan count 0, logical reads 3000, physical reads 0, read-ahead reads 0, lob logical reads 0, lob physical reads 0, lob read-ahead reads 0."))
assert.ok(a.add('SQL Server parse and compile time: \n   CPU time = 15 ms, elapsed time = 40 ms.'))
assert.ok(a.add('\nSQL Server Execution Times:\n   CPU time = 100 ms,  elapsed time = 250 ms.'))
// español
assert.ok(a.add("Tabla 'Orders'. Recuento de exámenes 2, lecturas lógicas 30, lecturas físicas 1, lecturas anticipadas 0, lecturas lógicas de LOB 0, lecturas físicas de LOB 0, lecturas anticipadas de LOB 0."))
assert.ok(a.add('Tiempo de análisis y compilación de SQL Server: \n  Tiempo de CPU = 5 ms, tiempo transcurrido = 10 ms.'))
assert.ok(a.add('Tiempos de ejecución de SQL Server:\n  Tiempo de CPU = 20 ms, tiempo transcurrido = 50 ms.'))

// lo que no es de estadísticas no se consume
assert.ok(!a.add('(5 filas afectadas)'))
assert.ok(!a.add('Hola mundo'))
assert.ok(!a.add("Table 'x'. nada que ver"))

const s = snapshot(a)
// la misma tabla en dos idiomas se suma; orden por lecturas lógicas
assert.deepEqual(s.io.map(r => r.table), ['Customers', 'Orders'])
const orders = s.io.find(r => r.table === 'Orders')!
assert.deepEqual([orders.scans, orders.logical, orders.physical, orders.readAhead, orders.lobLogical, orders.lobPhysical], [3, 150, 3, 5, 7, 1])
assert.equal(s.total.logical, 3150)
assert.deepEqual(s.compile, { cpu: 20, elapsed: 50, count: 2 })
assert.deepEqual(s.exec, { cpu: 120, elapsed: 300, count: 2 })
assert.equal(a.empty, false)
assert.equal(new StatsAcc().empty, true)

// nombres con comillas
const b = new StatsAcc()
assert.ok(b.add("Table 'it''s'. Scan count 1, logical reads 1, physical reads 0."))
assert.equal(b.rows()[0].table, "it's")

console.log('stats: ok')
