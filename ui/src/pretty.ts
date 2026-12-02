// Detección y formateo de celdas JSON, XML y enlaces (usa APIs del navegador, por eso no va con las pruebas de Node).
export type CellKind = 'json' | 'xml' | 'url' | null

/** Heurística como SSMS: si "parece" JSON/XML/enlace y además es válido, se ofrece abrirlo. */
export function detectKind(value: unknown): CellKind {
  if (typeof value !== 'string') return null
  const t = value.trim()
  if (t.length < 2) return null
  if (t[0] === '{' || t[0] === '[') {
    try { JSON.parse(t); return 'json' } catch { return null }
  }
  if (t[0] === '<') return new DOMParser().parseFromString(t, 'application/xml').querySelector('parsererror') ? null : 'xml'
  if (/^https?:\/\//i.test(t)) {
    try { new URL(t); return 'url' } catch { return null }
  }
  return null
}

export const prettyJson = (value: string) => JSON.stringify(JSON.parse(value), null, 2)

// no hay pretty-printer nativo para XML: una transformación XSLT de identidad con indent="yes" lo hace
export function prettyXml(value: string): string {
  const parser = new DOMParser()
  const xslt = parser.parseFromString(
    `<xsl:stylesheet xmlns:xsl="http://www.w3.org/1999/XSL/Transform" version="1.0">
      <xsl:output method="xml" indent="yes"/><xsl:strip-space elements="*"/>
      <xsl:template match="@*|node()"><xsl:copy><xsl:apply-templates select="@*|node()"/></xsl:copy></xsl:template>
    </xsl:stylesheet>`,
    'application/xml',
  )
  const proc = new XSLTProcessor()
  proc.importStylesheet(xslt)
  return new XMLSerializer().serializeToString(proc.transformToDocument(parser.parseFromString(value, 'application/xml')))
}

/** URL http(s) cuyo camino termina en una extensión de imagen que el WebView puede mostrar. */
export function isImageUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false
  try { return /\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(new URL(value).pathname) } catch { return false }
}
