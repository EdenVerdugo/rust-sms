/// <reference types="node" />
// Pruebas de las variables binarias. Ejecutar: npm test
import assert from 'node:assert/strict'
import { nameFromFile, parseBinVars, serializeBinVars, usedVars, validate, withDeclares, type BinVar } from './binvars.ts'

const foto: BinVar = { name: 'FOTO', path: 'C:\\x\\foto.png' }
const pdf: BinVar = { name: 'PDF', path: 'C:\\x\\a.pdf' }
const hexOf = async (p: string) => (p.endsWith('png') ? '0x01' : '0x02')

assert.equal(nameFromFile('C:\\img\\foto de perfil.png'), 'FOTO_DE_PERFIL')
assert.equal(nameFromFile('/a/2024 logo.jpg'), '_2024_LOGO')

// qué variables se usan: @Nombre completo, sin distinguir mayúsculas, no @@ ni prefijos
assert.deepEqual(usedVars('UPDATE t SET img=@foto', [foto, pdf]).map(v => v.name), ['FOTO'])
assert.deepEqual(usedVars('SELECT @@FOTO, @FOTOS, a@FOTO', [foto]), [])

// DECLARE en la misma línea, solo de las usadas
assert.equal(await withDeclares('UPDATE t SET img=@FOTO', [foto, pdf], hexOf), 'DECLARE @FOTO varbinary(max)=0x01; UPDATE t SET img=@FOTO')
assert.equal(await withDeclares('SELECT 1', [foto], hexOf), 'SELECT 1')
// con GO, cada lote declara lo suyo (el alcance de un DECLARE es el lote)
assert.equal(
  await withDeclares('INSERT a(x) VALUES (@FOTO)\nGO\nSELECT 1\nGO\nINSERT b(x) VALUES (@PDF)', [foto, pdf], hexOf),
  'DECLARE @FOTO varbinary(max)=0x01; INSERT a(x) VALUES (@FOTO)\nGO\nSELECT 1\nGO\nDECLARE @PDF varbinary(max)=0x02; INSERT b(x) VALUES (@PDF)',
)
// el archivo se lee una sola vez aunque varios lotes lo usen
let reads = 0
await withDeclares('@FOTO\nGO\n@FOTO', [foto], async () => (++reads, '0x01'))
assert.equal(reads, 1)

// validate
assert.match(validate([], { name: '1x', path: 'p' }, true)!, /nombre/)
assert.match(validate([foto], { name: 'foto', path: 'p' }, true)!, /Ya existe/)
assert.equal(validate([foto], { name: 'FOTO', path: 'otro' }, false), null) // reemplazar archivo
assert.match(validate([], { name: 'A', path: '' }, true)!, /archivo/)

// guardado
assert.deepEqual(parseBinVars(serializeBinVars([foto])), [foto])
assert.deepEqual(parseBinVars('{no es json'), [])
assert.deepEqual(parseBinVars(null), [])

console.log('binvars: ok')
