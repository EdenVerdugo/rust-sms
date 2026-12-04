/// <reference types="node" />
import assert from 'node:assert/strict'
import { findInsertColumnHighlight } from './insertHighlight.ts'

const sql = "INSERT INTO t (Nombre, Edad, Mail)\nVALUES ('Doe, John', 30, 'a@b.c')"
const at = (_: string, i: number) => { const r = findInsertColumnHighlight(sql, i); return r && sql.slice(r.start, r.end) }
// cursor en la columna → su valor (la coma dentro del string no parte el valor)
assert.equal(at(sql, sql.indexOf('Nombre') + 2), "'Doe, John'")
assert.equal(at(sql, sql.indexOf('Mail')), "'a@b.c'")
// cursor en el valor → su columna
assert.equal(at(sql, sql.indexOf('30')), 'Edad')
// fuera de las listas: nada
assert.equal(at(sql, 3), null)
// INSERT … SELECT
const s2 = 'INSERT INTO t (a, b) SELECT x, y FROM u'
const r2 = findInsertColumnHighlight(s2, s2.indexOf('b')); assert.equal(s2.slice(r2!.start, r2!.end), 'y')
console.log('insertHighlight: ok')
