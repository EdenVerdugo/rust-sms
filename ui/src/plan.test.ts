/// <reference types="node" />
// Pruebas del lector de planes de ejecución. Ejecutar: npm test
import assert from 'node:assert/strict'
import { flatten, isPlanXml, layout, lineWidth, parsePlans, parseXml } from './plan.ts'

// lector de XML: atributos, entidades, autocierre, comentarios y declaración
const x = parseXml(`<?xml version="1.0"?><!-- c --><a k="1 &lt; 2" q='&quot;x&quot;'><b/><c>t&amp;u<d z="&#65;&#x42;"/></c></a>`)
assert.equal(x.name, 'a'); assert.equal(x.attrs.k, '1 < 2'); assert.equal(x.attrs.q, '"x"')
assert.deepEqual(x.kids.map(k => k.name), ['b', 'c'])
assert.equal(x.kids[1].text, 't&u'); assert.equal(x.kids[1].kids[0].attrs.z, 'AB')

const PLAN = `<?xml version="1.0" encoding="utf-16"?>
<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.5">
 <BatchSequence><Batch><Statements>
  <StmtSimple StatementText="SELECT * FROM A JOIN B ON A.id = B.id WHERE A.x &gt; 5" StatementType="SELECT" StatementSubTreeCost="0.5" StatementEstRows="10">
   <QueryPlan DegreeOfParallelism="1">
    <Warnings><PlanAffectingConvert ConvertIssue="Seek Plan" Expression="CONVERT_IMPLICIT(int,[A].[x],0)"/></Warnings>
    <MissingIndexes><MissingIndexGroup Impact="87.5"><MissingIndex Database="[db]" Schema="[dbo]" Table="[A]">
      <ColumnGroup Usage="EQUALITY"><Column Name="[x]" ColumnId="2"/></ColumnGroup>
      <ColumnGroup Usage="INCLUDE"><Column Name="[y]" ColumnId="3"/></ColumnGroup>
    </MissingIndex></MissingIndexGroup></MissingIndexes>
    <RelOp NodeId="0" PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="10" EstimateIO="0" EstimateCPU="0.1" AvgRowSize="20" EstimatedTotalSubtreeCost="0.5" Parallel="0">
     <RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="12" ActualExecutions="1" ActualElapsedms="5" ActualCPUms="4"/></RunTimeInformation>
     <NestedLoops>
      <RelOp NodeId="1" PhysicalOp="Index Scan" LogicalOp="Index Scan" EstimateRows="100" EstimateIO="0.2" EstimateCPU="0.1" AvgRowSize="9" EstimatedTotalSubtreeCost="0.3">
       <IndexScan><Object Database="[db]" Schema="[dbo]" Table="[A]" Index="[IX_A]"/>
        <Predicate><ScalarOperator ScalarString="[db].[dbo].[A].[x]&gt;(5)"/></Predicate></IndexScan>
       <RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="12" ActualExecutions="1" ActualElapsedms="3" ActualCPUms="2"/></RunTimeInformation>
      </RelOp>
      <RelOp NodeId="2" PhysicalOp="Clustered Index Seek" LogicalOp="Clustered Index Seek" EstimateRows="1" EstimatedTotalSubtreeCost="0.05">
       <IndexScan><Object Database="[db]" Schema="[dbo]" Table="[B]" Index="[PK_B]"/></IndexScan>
       <RunTimeInformation>
        <RunTimeCountersPerThread Thread="0" ActualRows="0" ActualExecutions="0"/>
        <RunTimeCountersPerThread Thread="1" ActualRows="7" ActualExecutions="2"/>
        <RunTimeCountersPerThread Thread="2" ActualRows="5" ActualExecutions="3"/>
       </RunTimeInformation>
      </RelOp>
     </NestedLoops>
    </RelOp>
   </QueryPlan>
  </StmtSimple>
 </Statements></Batch></BatchSequence>
</ShowPlanXML>`

assert.ok(isPlanXml(PLAN)); assert.ok(!isPlanXml('<a/>')); assert.ok(!isPlanXml(5))

const plan = parsePlans([PLAN])
assert.equal(plan.actual, true)
assert.equal(plan.statements.length, 1)
const st = plan.statements[0]
assert.equal(st.text, 'SELECT * FROM A JOIN B ON A.id = B.id WHERE A.x > 5')
assert.equal(st.cost, 0.5); assert.equal(st.dop, 1); assert.equal(st.type, 'SELECT')
const ops = [...flatten(st.root!)]
assert.deepEqual(ops.map(o => o.physical), ['Nested Loops', 'Index Scan', 'Clustered Index Seek'])
const [nl, scan, seek] = ops
assert.equal(nl.children.length, 2)
assert.equal(scan.object, 'db.dbo.A.IX_A')
assert.ok(scan.details.some(([k, v]) => k === 'Predicado' && v === '[db].[dbo].[A].[x]>(5)'))
// costo propio = subárbol − hijos: 0.5 − 0.3 − 0.05
assert.ok(Math.abs(nl.own - 0.15) < 1e-9); assert.ok(Math.abs(nl.pct - 30) < 1e-6); assert.ok(Math.abs(scan.pct - 60) < 1e-6)
// filas reales: un hilo; en paralelo se ignora el hilo 0 (coordinador) y se suman los demás
assert.equal(scan.actRows, 12); assert.equal(nl.elapsedMs, 5)
assert.equal(seek.actRows, 12); assert.equal(seek.actExec, 5)
// avisos e índices faltantes
assert.deepEqual(st.warnings, ['PlanAffectingConvert (Seek Plan)'])
assert.equal(st.missing.length, 1); assert.equal(st.missing[0].impact, 87.5)
assert.equal(st.missing[0].sql, 'CREATE NONCLUSTERED INDEX [IX_A_x]\nON [db].[dbo].[A] ([x])\nINCLUDE ([y]);')

// plan estimado: sin RunTimeInformation
const est = parsePlans([PLAN.replace(/<RunTimeInformation>[\s\S]*?<\/RunTimeInformation>/g, '')])
assert.equal(est.actual, false); assert.equal([...flatten(est.statements[0].root!)][1].actRows, null)

// varios planes (una instrucción por XML) se juntan
assert.equal(parsePlans([PLAN, PLAN]).statements.length, 2)
assert.deepEqual(parsePlans([]).statements, [])

// disposición: hijos a la derecha, el padre centrado frente a ellos
const L = layout(st.root!)
assert.equal(L.nodes.length, 3)
const [pn, pa, pb] = L.nodes
assert.ok(pa.x > pn.x && pb.x === pa.x && pb.y > pa.y)
assert.equal(pn.y, (pa.y + pb.y) / 2)
assert.ok(lineWidth(1000000) > lineWidth(10) && lineWidth(null) > 0 && lineWidth(1e12) <= 9)

console.log('plan: ok')
