// Respaldo y restauración de bases: arma el T-SQL. Puro y sin DOM: se prueba con Node.
// Las rutas son del SERVIDOR (BACKUP/RESTORE escriben y leen en su disco, no en el de esta máquina).

const q = (n: string) => '[' + n.replace(/]/g, ']]') + ']'
const lit = (s: string) => s.replace(/'/g, "''")
const join = (dir: string, file: string) => (dir.endsWith('\\') || dir.endsWith('/') ? dir : dir + '\\') + file
const clean = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_')

export interface BackupOpts { copyOnly: boolean; compression: boolean }
/** Una fila de RESTORE FILELISTONLY: nombre lógico y tipo (D = datos, L = log, F = FILESTREAM…). */
export interface BakFile { logical: string; type: string }

export function backupSql(db: string, path: string, o: BackupOpts): string {
  const w = [o.copyOnly && 'COPY_ONLY', o.compression && 'COMPRESSION', 'CHECKSUM', 'INIT'].filter(Boolean)
  return `BACKUP DATABASE ${q(db)} TO DISK = N'${lit(path)}' WITH ${w.join(', ')}`
}

/** Ruta por defecto del .bak: carpeta de respaldos del servidor + base + fecha. */
export const defaultBackupPath = (dir: string, db: string, d = new Date()) =>
  join(dir, `${clean(db)}_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.bak`)

/** Restaura sobre `target` reubicando cada archivo lógico en las carpetas del servidor destino. Si la base ya existe, la deja en SINGLE_USER (cierra las conexiones) mientras se reemplaza. */
export function restoreSql(target: string, path: string, files: BakFile[], dataDir: string, logDir: string, exists: boolean): string {
  const moves = files.map((f, i) => {
    const ext = f.type === 'L' ? 'ldf' : i === 0 ? 'mdf' : 'ndf'
    return `MOVE N'${lit(f.logical)}' TO N'${lit(join(f.type === 'L' ? logDir : dataDir, `${clean(target)}_${clean(f.logical)}.${ext}`))}'`
  })
  const restore = `RESTORE DATABASE ${q(target)} FROM DISK = N'${lit(path)}' WITH ${[...moves, 'REPLACE', 'RECOVERY'].join(', ')}`
  return exists
    ? `ALTER DATABASE ${q(target)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;\nBEGIN TRY\n${restore};\nEND TRY\nBEGIN CATCH\nIF DB_ID(N'${lit(target)}') IS NOT NULL ALTER DATABASE ${q(target)} SET MULTI_USER;\nTHROW;\nEND CATCH;\nALTER DATABASE ${q(target)} SET MULTI_USER`
    : restore
}
