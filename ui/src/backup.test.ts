/// <reference types="node" />
// Pruebas de backup.ts (T-SQL de respaldo y restauración). Ejecutar: npm test
import assert from 'node:assert/strict'
import { backupSql, defaultBackupPath, restoreSql } from './backup.ts'

assert.equal(
  backupSql('Mi]Base', "D:\\bk\\o'x.bak", { copyOnly: true, compression: true }),
  "BACKUP DATABASE [Mi]]Base] TO DISK = N'D:\\bk\\o''x.bak' WITH COPY_ONLY, COMPRESSION, CHECKSUM, INIT",
)
assert.ok(!backupSql('a', 'b', { copyOnly: false, compression: false }).includes('COPY_ONLY'))

assert.equal(defaultBackupPath('D:\\bk\\', 'A/B', new Date(2026, 0, 5)), 'D:\\bk\\A_B_20260105.bak')
assert.equal(defaultBackupPath('D:\\bk', 'A', new Date(2026, 11, 9)), 'D:\\bk\\A_20261209.bak')

const s = restoreSql('Dev', 'D:\\x.bak', [{ logical: 'Db', type: 'D' }, { logical: 'Db_log', type: 'L' }, { logical: 'Db2', type: 'D' }], 'E:\\data', 'F:\\log\\', false)
assert.ok(s.includes("MOVE N'Db' TO N'E:\\data\\Dev_Db.mdf'"))
assert.ok(s.includes("MOVE N'Db_log' TO N'F:\\log\\Dev_Db_log.ldf'"))
assert.ok(s.includes("MOVE N'Db2' TO N'E:\\data\\Dev_Db2.ndf'"))
assert.ok(s.endsWith('REPLACE, RECOVERY') && !s.includes('SINGLE_USER'))

const e = restoreSql('Dev', 'x', [{ logical: 'a', type: 'D' }], 'd', 'l', true)
assert.ok(e.startsWith('ALTER DATABASE [Dev] SET SINGLE_USER WITH ROLLBACK IMMEDIATE'))
assert.ok(e.includes('THROW') && e.endsWith('SET MULTI_USER'))

console.log('backup: ok')
