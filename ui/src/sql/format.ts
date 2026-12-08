// Formateador de T-SQL (sql-formatter): palabras clave en mayúsculas, una cláusula por línea, sangría de 4 espacios.
// Conserva los comentarios; si el texto no se puede interpretar lanza un error con el motivo.
import { format } from 'sql-formatter'

export const formatSql = (sql: string, tabWidth = 4) =>
  format(sql, { language: 'transactsql', keywordCase: 'upper', dataTypeCase: 'upper', tabWidth, useTabs: false, linesBetweenQueries: 1 })
