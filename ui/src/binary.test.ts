/// <reference types="node" />
// Pruebas de las utilidades de binarios. Ejecutar: npm test
import assert from 'node:assert/strict'
import { headBytes, hexDump, hexToBytes, humanSize, isHex, numericStats, sniff } from './binary.ts'

assert.ok(isHex('0xCAFE') && isHex('0x') && !isHex('0xCAF') && !isHex('hola') && !isHex('0xZZ') && !isHex(5))
assert.deepEqual([...hexToBytes('0x00ff10')], [0, 255, 16])
assert.deepEqual([...hexToBytes('0x')], [])
assert.deepEqual([...headBytes('0x' + 'ab'.repeat(100), 4)], [0xab, 0xab, 0xab, 0xab])

// firmas
assert.equal(sniff(hexToBytes('0xffd8ffe000104a46')).mime, 'image/jpeg')
assert.equal(sniff(hexToBytes('0x89504e470d0a1a0a0000')).ext, 'png')
assert.equal(sniff(hexToBytes('0x474946383961')).kind, 'image')
assert.equal(sniff(hexToBytes('0x52494646' + '24000000' + '57454250')).mime, 'image/webp') // RIFF....WEBP
assert.equal(sniff(hexToBytes('0x52494646' + '24000000' + '57415645')).kind, 'unknown') // RIFF...WAVE no es WEBP
assert.equal(sniff(hexToBytes('0x255044462d312e34')).kind, 'pdf')
assert.deepEqual([sniff(hexToBytes('0x504b0304')).kind, sniff(hexToBytes('0x49492a00')).kind, sniff(hexToBytes('0x4d4d002a')).kind], ['file', 'tiff', 'tiff']) // ZIP solo se guarda; TIFF se decodifica
assert.equal(sniff(hexToBytes('0x')).kind, 'unknown')
assert.equal(sniff(hexToBytes('0x01')).kind, 'unknown')

assert.equal(humanSize(900), '900 B')
assert.equal(humanSize(2048), '2.0 KB')
assert.equal(humanSize(5 * 1024 * 1024), '5.00 MB')

// volcado hexadecimal
const dump = hexDump(new Uint8Array([72, 111, 108, 97, 0, 255]))
assert.equal(dump, '00000000  48 6f 6c 61 00 ff                                Hola..')
assert.ok(hexDump(new Uint8Array(40), 16).endsWith('… 24 B más'))

// estadísticas: solo cuentan columnas numéricas; NULL y texto se ignoran
assert.deepEqual(numericStats([[1, 'int'], ['2.5', 'decimal'], [null, 'int'], ['x', 'string'], [10, 'string'], ['abc', 'decimal']]), { count: 2, sum: 3.5 })

console.log('binary: ok')
