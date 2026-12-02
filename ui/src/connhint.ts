// Mensajes de ayuda para los errores de conexión más comunes. Puro (se prueba con Node).
export interface Target { host: string; port: number; encrypt: boolean }

/** El error tal cual, más una explicación de qué revisar cuando se reconoce la causa. */
export function connectionHint(msg: string, t: Target): string {
  const m = msg.toLowerCase()
  const named = t.host.includes(String.fromCharCode(92))
  const where = named ? t.host : `${t.host}:${t.port}`
  let help = ''

  if (/10061|denegó expresamente|actively refused|connection refused/.test(m)) {
    help = `Nada escucha en ${where} por TCP. Revisa:
• que el servicio de SQL Server esté iniciado;
• que TCP/IP esté habilitado (SQL Server Configuration Manager → Protocolos);
• el puerto real: SSMS conecta por memoria compartida y no lo necesita. En SSMS ejecuta EXEC xp_readerrorlog 0, 1, N'listening on' y usa ese puerto (o escribe servidor\\instancia). Puede no ser el 1433.`
  } else if (/10060|tiempo de conexión agotado|timed out|timeout/.test(m) && !/browser/.test(m)) {
    help = `${where} no respondió a tiempo. Revisa que el nombre o la IP sean correctos, que el equipo esté encendido y en la red (VPN incluida) y que un firewall no bloquee el puerto ${t.port}.`
  } else if (/11001|no such host|host desconocido|no se conoce ese host|nombre de host|could not resolve/.test(m)) {
    help = `No se encontró el servidor «${t.host}». Revisa cómo está escrito, o usa su dirección IP.`
  } else if (/sql browser/.test(m)) {
    help = '' // ese mensaje ya trae su propia explicación
  } else if (/18456|login failed|error al iniciar sesi/.test(m)) {
    help = 'El servidor rechazó el usuario o la contraseña. Revisa ambos y que el servidor permita autenticación de SQL Server (modo mixto) y que el login esté habilitado.'
  } else if (/4060|cannot open database|no se puede abrir la base/.test(m)) {
    help = 'La base de datos inicial no existe o ese usuario no tiene acceso. Déjala vacía para conectar a la predeterminada.'
  } else if (/tls|-2146893007|-2146893018|ssl|certificate|certificado/.test(m)) {
    help = t.encrypt
      ? 'Falló la negociación de cifrado. Si el servidor es antiguo (SQL Server 2008 o anterior) desmarca «Cifrar la conexión (TLS)». Si el certificado no es de confianza, marca «Confiar en el certificado del servidor».'
      : 'El servidor exige cifrado: marca «Cifrar la conexión (TLS)».'
  }
  return help ? `${msg}\n\n${help}` : msg
}
