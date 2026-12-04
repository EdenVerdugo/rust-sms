// Glosario del Monitor: explicación de los tipos de espera (wait types) y de los encabezados de cada tabla.
// Los textos salen como tooltip nativo (title); las esperas además abren su página en la biblioteca de SQLskills.
import { openUrl } from '@tauri-apps/plugin-opener'

const WAITS: Record<string, string> = {
  CXPACKET: 'Paralelismo: los hilos de una consulta paralela esperan a los demás. Algo es normal; mucho suele indicar estadísticas desactualizadas, falta de índices o MAXDOP / umbral de costo mal configurados.',
  CXCONSUMER: 'Paralelismo: el hilo consumidor espera filas del productor. Casi siempre inofensivo.',
  EXECSYNC: 'Sincronización entre hilos de una operación paralela (por ejemplo spools o bitmaps).',
  SOS_SCHEDULER_YIELD: 'Una tarea cedió el CPU y espera su turno. Mucho = presión de CPU.',
  WRITELOG: 'Espera a que el log de transacciones se escriba en disco al confirmar. Disco del log lento o demasiadas transacciones pequeñas.',
  LOGBUFFER: 'Espera espacio en el buffer del log de transacciones. Suele indicar disco del log lento.',
  ASYNC_NETWORK_IO: 'SQL Server espera que el cliente consuma los resultados. Cliente o red lentos, o la aplicación trae demasiadas filas / las procesa una por una.',
  THREADPOOL: 'No hay hilos de trabajo libres: las solicitudes hacen cola. Grave; suele venir de bloqueos masivos o exceso de conexiones.',
  RESOURCE_SEMAPHORE: 'La consulta espera una concesión de memoria (memory grant) para ejecutarse. Presión de memoria o consultas con ordenamientos / hash enormes.',
  IO_COMPLETION: 'Espera una operación de I/O que no es lectura de páginas de datos (por ejemplo derrames a tempdb u ordenamientos).',
  ASYNC_IO_COMPLETION: 'Espera I/O asíncrono, típico de backups, restauraciones y DBCC.',
  BACKUPIO: 'Un backup espera escribir o leer en su destino. Depende de la velocidad del disco o la red del backup.',
  BACKUPBUFFER: 'Un backup espera buffers de datos. Depende de la velocidad del destino.',
  BACKUPTHREAD: 'Espera a que termine una tarea de backup o restauración.',
  MSQL_XP: 'Espera a que termine un procedimiento almacenado extendido (xp_cmdshell, xp_… ). Mientras corre código externo la sesión queda esperando: revisa qué xp se invoca y cuánto tarda.',
  OLEDB: 'Llamadas OLE DB, típicamente servidores vinculados (linked servers) lentos o consultas a ellos.',
  DTC: 'Transacciones distribuidas (MSDTC).',
  TRACEWRITE: 'Escribiendo una traza (Profiler / SQL Trace).',
  CMEMTHREAD: 'Contención al asignar memoria compartida entre hilos. En equipos con muchos núcleos y muchas compilaciones puede ser relevante.',
  WAITFOR: 'La sesión ejecuta un WAITFOR (espera programada). No es un problema.',
  CHKPT: 'El hilo de checkpoint espera al arrancar el servicio. Normalmente inofensivo.',
  STARTUP_DEPENDENCY_MANAGER: 'Espera del arranque del servicio. Inofensiva.',
  MEMORY_ALLOCATION_EXT: 'Asignación de memoria. Normalmente inofensiva.',
  LATCH_EX: 'Latch (cerrojo interno ligero, no de página) en modo exclusivo: contención sobre una estructura en memoria. Para ver qué clase de latch es: sys.dm_os_latch_stats.',
  LATCH_SH: 'Latch (cerrojo interno ligero, no de página) en modo compartido: contención sobre una estructura en memoria. Ver sys.dm_os_latch_stats.',
  LATCH_UP: 'Latch (cerrojo interno ligero, no de página) en modo actualización. Ver sys.dm_os_latch_stats.',
}

const PREFIX: [string, string][] = [
  ['LCK_M_', 'Espera un bloqueo (lock) que tiene otra sesión: ve la pestaña Bloqueos. Sufijo = modo pedido: S compartido, U actualización, X exclusivo, I* intención (IS, IU, IX), SCH_S / SCH_M esquema, RS* / RI* / RX* rango.'],
  ['PAGEIOLATCH_', 'Espera leer una página del disco al caché. Disco lento, poca memoria (los datos no caben en caché) o consultas que leen demasiado: revisa I/O por archivo e índices.'],
  ['PAGELATCH_', 'Contención sobre una página que ya está en memoria (no es disco). Típico en tempdb (PFS / GAM / SGAM) o inserciones concurrentes en la última página de un índice.'],
  ['LATCH_', 'Latch (cerrojo interno ligero, no de página): contención sobre una estructura en memoria. Ver sys.dm_os_latch_stats.'],
  ['PREEMPTIVE_', 'SQL Server llamó a código externo (API de Windows, OLE DB, CLR…) y espera. El resto del nombre indica a qué, por ejemplo OS_FILEOPS = operaciones de archivos.'],
  ['PWAIT_', 'Espera de una tarea interna de fondo. Normalmente inofensiva.'],
  ['HADR_', 'Always On (grupos de disponibilidad): sincronización entre réplicas.'],
  ['BROKER_', 'Service Broker. Casi siempre inofensivo (tareas en espera de mensajes).'],
  ['SLEEP_', 'Tarea interna dormida o en arranque. Normalmente inofensiva.'],
]

// Qué hacer, por espera (exacta o por prefijo). Solo para las que tienen una acción concreta.
const ADVICE: Record<string, string> = {
  SOS_SCHEDULER_YIELD: 'No implica CPU al 100% todo el tiempo: confírmalo con SQL % sostenido y revisa Top consultas por CPU. Optimiza las más caras (índices faltantes, scans, conversiones implícitas, parameter sniffing, estadísticas). Revisa el plan de energía de Windows (Alto rendimiento) y, en VM, la sobreasignación de CPU. Más núcleos solo después de optimizar.',
  CXPACKET: 'Ajusta MAXDOP y Cost Threshold for Parallelism (el 5 por defecto es bajo; 25-50 es común), actualiza estadísticas y revisa consultas con planes paralelos innecesarios.',
  CXCONSUMER: 'Normalmente inofensivo; si domina, ajusta MAXDOP y Cost Threshold for Parallelism.',
  WRITELOG: 'Revisa la latencia de escritura del log (ideal menos de 5 ms): disco rápido y dedicado para el log; agrupa transacciones pequeñas en lotes.',
  ASYNC_NETWORK_IO: 'El cliente tarda en leer: revisa la aplicación (procesa fila por fila, trae demasiadas filas o columnas) y la red.',
  RESOURCE_SEMAPHORE: 'Presión de memoria por grants: busca en Top consultas ordenamientos / hash grandes, actualiza estadísticas y revisa max server memory.',
  THREADPOOL: 'Urgente: busca bloqueos masivos (pestaña Bloqueos) y exceso de conexiones. Subir max worker threads solo como último recurso.',
  MSQL_XP: 'Revisa qué procedimiento extendido se ejecuta (xp_cmdshell…) y cuánto tarda el programa externo.',
  OLEDB: 'Revisa servidores vinculados y consultas remotas; trae menos datos del servidor remoto.',
  LATCH_EX: 'Consulta sys.dm_os_latch_stats para ver la clase de latch dominante.',
  LCK_M_: 'Hay bloqueos: abre la pestaña Bloqueos. Acorta transacciones, evita transacciones abiertas sin actividad, indexa los UPDATE / DELETE y considera RCSI (READ_COMMITTED_SNAPSHOT).',
  PAGEIOLATCH_: 'Mira la latencia de I/O por archivo, busca índices faltantes (scans grandes) y revisa si falta memoria (PLE bajo).',
  PAGELATCH_: 'Si es tempdb: varios archivos de datos del mismo tamaño. Si es una tabla con inserciones concurrentes: revisa la clave del índice (todas caen en la última página).',
}
export const waitAdvice = (type: string) => ADVICE[type] ?? Object.entries(ADVICE).find(([p]) => p.endsWith('_') && type.startsWith(p))?.[1] ?? ''

export const waitHelp = (type: string) => WAITS[type] ?? PREFIX.find(([p]) => type.startsWith(p))?.[1] ?? 'Sin descripción local: abre la página para ver qué significa.'
export const waitTip = (type: string) => `${type}\n${waitHelp(type)}${waitAdvice(type) ? '\n\nQué hacer: ' + waitAdvice(type) : ''}\n\nClic: abrir la documentación (SQLskills).`
/** Abre la página de la espera en la biblioteca de SQLskills; el tipo viene del servidor, por eso se codifica. */
export const openWait = (type: string) => openUrl(`https://www.sqlskills.com/help/waits/${encodeURIComponent(type)}/`).catch(() => {})
export const openDoc = (url: string) => openUrl(url).catch(() => {})

const D = 'https://learn.microsoft.com/sql/relational-databases/system-dynamic-management-views/'
export const DOCS = {
  cpu: D + 'sys-dm-os-ring-buffers-transact-sql',
  mem: 'https://learn.microsoft.com/sql/relational-databases/performance-monitor/sql-server-buffer-manager-object',
  wait: D + 'sys-dm-os-wait-stats-transact-sql',
  io: D + 'sys-dm-io-virtual-file-stats-transact-sql',
}

// Encabezados por tabla: ses (Sesiones y Bloqueos), top, cpu, mem, wait, io, dl.
const HEADERS: Record<string, Record<string, string>> = {
  ses: {
    'Ses.': 'ID de sesión (SPID).',
    'Estado': 'running = ejecutando algo; sleeping = conectada sin consulta en curso.',
    'Login': 'Usuario con el que se conectó.',
    'Equipo': 'Equipo desde el que se conectó.',
    'Programa': 'Aplicación que abrió la conexión (Application Name de la cadena de conexión).',
    'Base': 'Base de datos actual de la sesión.',
    'Comando': 'Tipo de comando que ejecuta ahora (SELECT, UPDATE…). Vacío = sin consulta activa.',
    'Espera': 'Qué espera ahora la consulta (wait type) y desde hace cuánto. Clic en el nombre: qué significa.',
    'Bloq. por': 'Sesión que bloquea a esta. Vacío = nadie.',
    'Tran.': 'Transacciones abiertas. Amarillo = abierta sin ejecutar nada: puede estar reteniendo bloqueos.',
    'CPU ms': 'Tiempo de CPU acumulado por la sesión.',
    'Lecturas': 'Lecturas lógicas acumuladas por la sesión (páginas de 8 KB leídas del caché).',
    'Tiempo': 'Tiempo transcurrido de la consulta actual.',
  },
  top: {
    'Base': 'Base de datos del objeto o lote. Vacío = consulta ad hoc.',
    'Ejec.': 'Veces que se ejecutó desde que su plan entró a caché.',
    'CPU total ms': 'CPU total consumida por todas sus ejecuciones.',
    'CPU prom. ms': 'CPU promedio por ejecución.',
    'Dur. prom. ms': 'Duración promedio por ejecución (incluye esperas, no solo CPU).',
    'Lecturas': 'Lecturas lógicas totales (páginas de 8 KB leídas del caché). Muchas = consulta que recorre demasiados datos.',
    'Lect. prom.': 'Lecturas lógicas promedio por ejecución.',
    'Última': 'Última vez que se ejecutó.',
    'Consulta': 'Sentencia exacta. Clic en la fila para ver el texto completo.',
  },
  cpu: {
    'Hora': 'Hora de la muestra (una por minuto).',
    'SQL %': 'CPU usada por el proceso de SQL Server. Más de 80% sostenido es preocupante.',
    'Otros %': 'CPU usada por otros procesos de la máquina. Si es alta, algo más compite con SQL Server.',
    'Libre %': 'CPU sin usar.',
  },
  mem: {
    'PLE s': 'Page Life Expectancy: segundos que una página permanece en el caché. Un valor bajo y en caída indica presión de memoria o lecturas masivas; compara con lo normal de tu servidor (300 s es el umbral clásico).',
    'Grants pend.': 'Consultas esperando una concesión de memoria para ejecutarse. Debe ser 0.',
    'SQL usa MB': 'Memoria que SQL Server tiene asignada ahora (Total Server Memory).',
    'SQL objetivo MB': 'Memoria que SQL Server quiere usar (Target Server Memory, limitada por max server memory). Si usa menos que el objetivo, aún está llenando el caché.',
    'SO total MB': 'Memoria física total de la máquina.',
    'SO libre MB': 'Memoria física disponible en la máquina. Muy baja = el sistema operativo puede forzar a SQL Server a devolver memoria.',
  },
  wait: {
    'Espera': 'Tipo de espera (wait type): en qué se pasó el tiempo esperando. Clic: qué significa.',
    'Tareas': 'Veces que alguna tarea tuvo que esperar esto.',
    'Espera ms': 'Tiempo total esperado desde el último reinicio.',
    'Señal ms': 'Parte de la espera pasada en cola para el CPU después de liberarse el recurso. Proporción alta = presión de CPU.',
    '% del total': 'Parte de las esperas mostradas (sin las benignas).',
  },
  io: {
    'Base': 'Base de datos dueña del archivo.',
    'Archivo': 'Nombre lógico del archivo.',
    'Tipo': 'ROWS = datos, LOG = log de transacciones.',
    'Lecturas': 'Lecturas físicas desde el último reinicio.',
    'Lat. lect. ms': 'Latencia promedio de lectura. Más de 20 ms es lento.',
    'Escrituras': 'Escrituras físicas desde el último reinicio.',
    'Lat. escr. ms': 'Latencia promedio de escritura. Más de 20 ms es lento; en el log conviene menos de 5 ms.',
  },
  dl: {
    'Hora': 'Cuándo ocurrió el deadlock (hora local).',
    'Base': 'Base de datos en la que ocurrió.',
    'Procesos': 'Sesiones que quedaron en el ciclo.',
    'Víctima': 'Sesión que SQL Server canceló para romper el ciclo (la de menor costo de revertir).',
  },
}
export const hint = (table: string, col: string) => HEADERS[table]?.[col] ?? ''
