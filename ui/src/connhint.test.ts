/// <reference types="node" />
// Pruebas de los mensajes de ayuda de conexión. Ejecutar: npm test
import assert from 'node:assert/strict'
import { connectionHint } from './connhint.ts'

const t = { host: '127.0.0.1', port: 1433, encrypt: true }
const has = (msg: string, tt = t) => connectionHint(msg, tt)

// rechazada (10061): explica TCP/IP y el puerto, y conserva el error original
const refused = 'No se puede establecer una conexión ya que el equipo de destino denegó expresamente dicha conexión. (os error 10061)'
assert.ok(has(refused).startsWith(refused))
assert.match(has(refused), /127\.0\.0\.1:1433/)
assert.match(has(refused), /xp_readerrorlog/)
assert.match(has('Connection refused (os error 10061)'), /TCP\/IP/)
// con instancia con nombre se muestra la instancia, no el puerto
assert.match(has(refused, { ...t, host: 'localhost' + String.fromCharCode(92) + 'SQLEXPRESS' }), /localhost.SQLEXPRESS/)

assert.match(has('tiempo de conexión agotado'), /firewall/)
assert.match(has('Se ha agotado el tiempo de espera (os error 10060)'), /firewall/)
assert.match(has('No such host is known. (os error 11001)'), /No se encontró el servidor/)
assert.match(has('Login failed for user sa. code: 18456'), /usuario o la contraseña/)
assert.match(has('Cannot open database "x" requested by the login. code: 4060'), /base de datos inicial/)
assert.match(has('Error forming TLS connection: (os error -2146893007)'), /desmarca/)
assert.match(has('Error forming TLS connection', { ...t, encrypt: false }), /exige cifrado/)

// el mensaje de SQL Browser ya se explica solo; un error desconocido queda tal cual
const browser = 'No se pudo resolver la instancia «X» en «h» con SQL Browser (UDP 1434): timeout'
assert.equal(has(browser), browser)
assert.equal(has('algo raro'), 'algo raro')

console.log('connhint: ok')
