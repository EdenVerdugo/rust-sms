# rust-sms

Cliente de escritorio ligero para administrar y consultar **SQL Server**, hecho con Rust (Tauri 2), Vue 3 y Monaco. Una alternativa pequeña a SSMS: un solo ejecutable de ~10 MB, sin runtime externo.

> Estado: la fase 1 (núcleo) y la fase 2 (MVP) están completas y la fase 3 avanza. Solo se ha probado en Windows.

## Qué puede hacer

### Conexión

- **Perfiles guardados:** el último usado queda preseleccionado y la contraseña es opcional y se guarda en el almacén seguro del sistema (Credential Manager en Windows), nunca en un archivo.
- **Probar la conexión y errores guiados:** el botón **Probar** de una conexión comprueba servidor, puerto y credenciales sin guardar ni conectar, y muestra la versión del servidor y el tiempo. Si falla, además del error explica qué revisar (puerto rechazado y TCP/IP, firewall o timeout, servidor no encontrado, usuario o contraseña, base inicial, TLS).
- **Instancias con nombre:** en **Servidor** se puede escribir `servidor\instancia` (por ejemplo `localhost\SQLEXPRESS` o `.\SQL2022`); el puerto lo resuelve el servicio SQL Server Browser (UDP 1434), como hace SSMS, y el campo Puerto se ignora. Si la instancia no usa el puerto 1433 y no hay Browser, escribe el puerto real (se ve en el ERRORLOG: `xp_readerrorlog 0, 1, N'listening on'`).
- **TLS y servidores antiguos:** autenticación SQL con TLS. SQL Server 2008 y anteriores solo hablan TLS 1.0, que Windows moderno rechaza; para ellos, el perfil tiene la casilla **Cifrar la conexión (TLS)**, que al desmarcarla conecta sin cifrado (la contraseña viaja casi sin protección: solo en redes de confianza).
- **Resiliencia:** keepalive, tiempo de espera al conectar y un reintento automático, en la misma base, si una conexión inactiva fue cortada por la red.

### Explorador y editor

- **Explorador de objetos:** bases, tablas, vistas, procedimientos y funciones con sus columnas, y bajo cada tabla o vista sus **índices** (con PK, único y columnas), **restricciones** (FK y CHECK) y **triggers** (doble clic abre el código del trigger). Con clic derecho en una tabla: **Exportar a archivo…** (CSV o JSON, en streaming); en una base o una columna de tabla: **Renombrar…**. Con clic derecho en una tabla, vista, procedimiento o función: **Renombrar…** (usa `sp_rename` y avisa que la definición no se actualiza sola). Cada carpeta muestra su conteo y se puede **filtrar por nombre** con clic derecho → Filtrar… (`6 / 144`); los filtros y lo que tienes abierto se recuerdan por conexión. El botón ⌕ (Ctrl+Shift+F, o clic derecho en una base → Buscar en objetos…) **busca por nombre, por columna o dentro del código** de vistas, procedimientos y funciones, con filtro por tipo y vista previa de la definición con las coincidencias resaltadas. Lista virtualizada (aguanta miles de objetos), filtro, arrastrar nombres al editor y abrir el código de una rutina. Ancho ajustable y panel colapsable.
- **Bases de sistema agrupadas:** `master`, `model`, `msdb` y `tempdb` van en un nodo plegable «Bases de sistema» al final del explorador (cerrado por defecto) y en un grupo «Sistema» del selector de base, para que no se mezclen con las tuyas.
- **Script como… (clic derecho en un objeto):** en una pestaña nueva de esa base.
  - **Tablas:** `SELECT`, `INSERT`, `UPDATE` y `DELETE` con marcadores `<columna, tipo,>` como los de SSMS, y un `CREATE TABLE` completo con `IDENTITY`, valores por defecto, columnas calculadas, llave primaria, restricciones únicas, índices (con `INCLUDE` y filtro), claves foráneas y `CHECK`.
  - **Vistas, procedimientos y funciones:** `CREATE` (su definición), `ALTER`, `EXEC` o la llamada, y `DROP`. El `DROP` usa `IF OBJECT_ID(…)`, que funciona también en SQL Server 2008.
  - **Bases:** "Nueva consulta" en esa base.
- **Editor T-SQL:** pestañas, selector de base por pestaña, ejecutar la selección o todo (F5 o Ctrl+Enter) y cancelar. Solo Tab acepta sugerencias; Enter salta de línea.
- **Menús:** una barra general con **Archivo** (nueva, abrir, recientes, guardar, guardar como, cerrar, exportar consulta, cambiar conexión), **Consulta** (ejecutar, cancelar, formatear, ir a la definición, planes, historial) y **Ver** (mostrar u ocultar el explorador y los resultados, opciones). La barra de cada pestaña solo tiene lo que se hace con su consulta: ejecutar, base de datos, exportar y planes.
- **Archivos .sql:** abrir varios a la vez (Ctrl+O), guardar (Ctrl+S) y guardar como (Ctrl+Shift+S). Respeta la codificación del archivo (UTF-8 con o sin BOM, UTF-16 como lo guarda SSMS, o ANSI Windows-1252) y los saltos de línea. Las pestañas con cambios sin guardar muestran un punto y preguntan antes de cerrarse; Ctrl+N abre una pestaña nueva y Ctrl+W cierra la actual.
- **Más formas de abrir archivos:** **Archivo → Recientes** (los últimos 12), arrastrar `.sql` desde el Explorador de Windows a la ventana y abrirlos desde el sistema: con un doble clic o «Abrir con» el archivo entra en la ventana que ya está abierta, sin lanzar otra instancia. Un archivo que ya no se puede abrir sale de la lista.
- **Cambios hechos fuera de la app:** al volver a la ventana se revisa si algún archivo abierto cambió en disco. Si no tienes cambios locales se recarga solo; si los tienes, pregunta qué versión conservar. Antes de guardar, avisa si el archivo cambió y se perderían esos cambios. Si el archivo desaparece, la pestaña conserva el texto.
- **Sesión restaurada:** al volver a abrir la app regresan las pestañas, con el cursor y el scroll donde estaban y la base de cada una (con el mismo servidor). Lo que no guardaste en un archivo también vuelve, y se guarda solo poco después de cada cambio, así que un cierre inesperado no pierde lo escrito. Las pestañas de archivos sin cambios se releen del disco por si cambiaron fuera de la app.
- **Autocompletado:** columnas por alias, tablas con alias corto (`CatClientes` → `cc`), keywords según la cláusula, referencias a otras bases (`Base..tabla`) y variables o tablas declaradas en el script.
- **Tooltips:** al pasar el mouse sobre tablas, vistas, columnas, procedimientos y funciones. Si una tabla de `FROM`/`JOIN`/`UPDATE`/`INSERT INTO` no existe en la base de la pestaña, el tooltip lo dice («No existe»). Los sinónimos se tratan como tablas, con las columnas del objeto al que apuntan.
- **Ir a la definición:** sobre el nombre de una tabla, vista, procedimiento o función (resuelve alias, sinónimos y nombres de otra base, `Base.esquema.objeto`): **F2** o **Ctrl+clic** abre su `CREATE` en una pestaña nueva; **Alt+F12** lo muestra en una ventana de solo lectura, sin abrir pestaña (con Copiar y «Abrir en pestaña»); **Shift+F12** abre «Dónde se usa»: los objetos que lo usan (dependencias de SQL Server y, aparte, los que mencionan el nombre en su texto, como el SQL dinámico) y los que él usa; un clic abre la definición del elegido. También están en el clic derecho y en el menú Consulta.
- **Formatear SQL (Shift+Alt+F):** palabras clave y tipos en mayúsculas, una cláusula por línea y sangría de 4 espacios; con texto seleccionado formatea solo la selección. Conserva los comentarios y, si el texto no se puede interpretar, avisa en la barra de estado.
- **Revisión de código (linter):** subraya mientras escribes el código dudoso y el tooltip explica el motivo y cómo corregirlo. Hay 22 reglas en tres niveles: **error** (`UPDATE`/`DELETE` sin `WHERE`, `= NULL`, `BEGIN TRAN` sin `COMMIT`/`ROLLBACK`, y con el catálogo de la base: tabla inexistente, columna inexistente en `alias.columna` o en un `INSERT` —con «¿quisiste decir…?»—, `INSERT` con distinto número de columnas y valores, y `EXEC` con un parámetro que el procedimiento no tiene o con demasiados argumentos), **aviso** (`SELECT *`, `NOLOCK`, `INSERT` sin columnas, falta `SET NOCOUNT ON`, función sobre una columna en `WHERE`/`JOIN`, conversión implícita de una columna `VARCHAR` comparada con un número o con `N'…'`, `@@IDENTITY`, `EXEC (cadena)`, `VARCHAR` sin longitud, `LIKE '%…'`) y **sugerencia** (cursores, `ORDER BY 1`, `UNION` sin `ALL`, nombres `sp_`).
  - **Correcciones automáticas (Ctrl+. sobre el subrayado):** `= NULL` → `IS NULL`, `UNION` → `UNION ALL`, quitar `NOLOCK`, agregar `SET NOCOUNT ON`, poner longitud a `VARCHAR`, `@@IDENTITY` → `SCOPE_IDENTITY()`, `ISNULL(col, 0) = 0` → `(col = 0 OR col IS NULL)`. Todas tienen además «Silenciar la regla en esta línea».
  - **Desactivar:** `-- nolint` (o `-- nolint: regla1, regla2`) al final de la línea o en la anterior, o **Opciones → Revisión de código → Configurar reglas…** (interruptor general y una casilla por regla, con su explicación).
  - **Nivel por regla y configuración compartida:** en ese mismo diálogo cada regla tiene un selector de **nivel** (Error, Aviso o Sugerencia; el cambio se marca): por ejemplo, el equipo puede subir `SELECT *` a error, y en conexiones de producción los errores piden confirmar. **Exportar…** guarda las reglas activas y los niveles en un `reglas-linter.json` (solo lo que difiere de fábrica) que se puede repartir al equipo, p. ej. en el repositorio; **Importar…** lo carga y **reemplaza** la configuración propia (ignora, y cuenta, las reglas que esa versión no conoce); **Restablecer** vuelve a todo activo y con el nivel de fábrica.
- **Asistente (Claude)** (botón **✦ Asistente** o **Ctrl+Shift+A**): un chat dentro de la app que carga Claude Code (tu instalación local y tu sesión; sin API key) para preguntar por tu base y tus consultas: explicar una consulta, encontrar por qué es lenta, escribir SQL, entender un error, ver dónde se usa un objeto. Es «tipo MCP»: la app levanta un servidor MCP local (127.0.0.1, con token) y Claude llama a sus herramientas, que la app resuelve con su catálogo, su linter y sus guardas: `contexto` (tu consulta, selección y último error), `ver_resultados` (el panel de resultados: la última consulta, las columnas y el número de filas de cada result set y los mensajes y errores del servidor; las filas solo si la política de la conexión permite datos, paginadas de 50 en 50), `listar_bases`, `listar_objetos`, `describir_objeto` (columnas y, en una tabla, sus **índices** con llaves, columnas incluidas, filtro y uso desde el último reinicio, sus **claves foráneas** en los dos sentidos, restricciones CHECK y DEFAULT, triggers y filas estimadas), `ver_definicion`, `buscar_en_definicion`, `consultar` (solo SELECT, 50 filas), `revisar_sql` (el linter), `plan_estimado`, `plan_real` (**ejecuta** un SELECT, descarta sus filas y trae el plan con las filas reales de cada operador y dónde la estimación se desvió mucho; máximo 60 s, y en producción pide tu permiso cada vez) y `donde_se_usa`. Entienden objetos de **otras bases** (`Base.esquema.objeto` y `Base..objeto`, como `Sid..CatClientes`), y las definiciones largas se leen **por trozos** de líneas (`desde_linea`) o buscando un texto dentro, sin cargar el procedimiento entero. En el chat, cada herramienta aparece como una línea con ✓, ⚠ (algo que la política de la conexión no permite o un objeto que no existe: no es un fallo) o ✗ (un error de verdad); al pulsarla se ve su resultado, y el encabezado muestra el costo aproximado de la conversación. **Nunca modifica nada**: no tiene herramientas de escritura, `consultar` rechaza cualquier sentencia que escriba, y lo que cambie datos lo propone en un bloque de SQL con **Copiar**, **Insertar en el editor** (en el cursor, sin ejecutar) y **Abrir en pestaña**. Los mensajes y errores del servidor que lee `ver_resultados` se envían con cualquier política (algunos errores incluyen un valor, como «clave duplicada (123)»); las filas de datos, solo con «Estructura y filas». Cada conexión decide qué puede salir hacia Claude (campo **Asistente (Claude)** de la conexión): **Sin acceso**, **Solo estructura** (por defecto: nombres, columnas, definiciones, planes y tu SQL, nunca filas) o **Estructura y filas de muestra** (en producción, cada consulta con filas pide tu permiso). La primera vez se muestra un aviso de qué se envía; cada respuesta indica su tiempo y costo aproximado. **Historial de conversaciones:** el asistente conserva el contexto dentro de una conversación y cada una se guarda sola (texto, conexión, base y la sesión de Claude Code) en `assistant_history.json` de la carpeta de datos. El botón **☰** del panel abre la lista (con búsqueda en títulos y textos, borrar una conversación y «Borrar todo el historial»), **＋** empieza una nueva con su propio contexto, y al reabrir una y preguntar el asistente sigue donde se quedó, también tras cerrar la app (el estado vacío ofrece «Continuar una conversación»). Si Claude Code ya no conserva esa sesión, se avisa y se sigue con el texto guardado como contexto. Cerrar el panel (o colapsarlo a una franja) no pierde la conversación. Las conversaciones quedan en texto plano en tu equipo. Requiere Claude Code instalado y con sesión; en **Opciones → Asistente** se puede indicar la ruta de `claude.exe` y el modelo, y comprobar que responde.
- **Temas de color** (**Opciones → Apariencia**, agrupados en Oscuros y Claros): Oscuro, Medianoche, Grafito, Bosque, Violeta, Nord, Solarized oscuro y **Descanso**; Claro, Solarized claro y **Papel**; cambian la interfaz y el editor (sintaxis, cursor y selección). **Descanso** (oscuro) y **Papel** (sepia claro) son para la **vista cansada**: tonos cálidos con poca luz azul, sin blanco ni negro puros y con un contraste cómodo (texto en torno a 8–10:1 en lugar de 15–20:1).
- **Expansión con Tab:** `SELECT *` y `alias.*` se expanden a las columnas; `INSERT INTO t`, `UPDATE t SET`, `EXEC proc` y `Función(` generan sus columnas o parámetros, con los valores seleccionados para editarlos.

### Resultados

- **En streaming:** las filas llegan por lotes mientras corre la consulta, con varios result sets, mensajes del servidor (`PRINT`, errores con número y línea, filas afectadas) y un tope de filas configurable en Opciones.
- **Grilla virtualizada:** selección de celdas, filas y columnas con Ctrl, Shift y arrastre; copiar con o sin encabezados; columnas redimensionables; formato por columna (miles, decimales, patrón de fecha). La barra inferior muestra el conteo, la suma y el promedio de la selección.
- **Panel redimensionable y colapsable**, con la altura y el estado recordados.
- **Exportar** el resultado en pantalla a CSV (UTF-8 con BOM) y JSON, por partes para no cargar todo en memoria.
- **Exportar la consulta a archivo:** el botón **Exportar consulta…** ejecuta de nuevo la consulta (la selección o todo el editor) en una conexión aparte y la escribe directo a CSV o JSON, en streaming y **sin el tope de filas**: millones de filas sin llenar la memoria. Muestra las filas y el tiempo y se puede cancelar (el archivo a medias se borra). Exporta el primer result set.
- **Plan de ejecución:** **Plan estimado** (Ctrl+L) muestra el plan sin ejecutar la consulta; **Plan real** (Ctrl+M) lo incluye al ejecutar, con las filas, ejecuciones y tiempos reales. Se dibuja como un árbol de operadores (raíz a la izquierda) con el costo de cada uno en %, las líneas más gruesas donde pasan más filas, avisos del plan y un panel con las propiedades del operador seleccionado (objeto, predicados, costos, filas estimadas y reales). Si el servidor sugiere un índice faltante, **Abrir CREATE INDEX** lo abre en una pestaña. El plan estimado nunca ejecuta la consulta: si la conexión se pierde a medias, falla en vez de reintentar.
- **Editar datos en la grilla:** si el resultado sale de **una sola tabla** y trae su **llave primaria**, el pie de la grilla muestra **✎ Editar datos** (si no, «🔒 Solo lectura» con el motivo al pasar el mouse: vistas, `JOIN`, `GROUP BY`, sin llave, etc.). Con la edición activa, doble clic o F2 (o escribir directamente) edita la celda, Enter baja, Tab avanza y Esc cancela; **Ctrl+0** o clic derecho → *Poner NULL*; seleccionar filas y **Supr** (o clic derecho → *Eliminar fila*) las marca para borrar. El texto se valida según el tipo (entero, decimal, bit, fecha, GUID…) y las celdas cambiadas quedan **marcadas sin tocar el servidor**. **Revisar y aplicar…** muestra el script y lo ejecuta en **una sola transacción**: cada `UPDATE`/`DELETE` usa la llave en el `WHERE` y debe afectar exactamente una fila; si no, `ROLLBACK` y error, sin dejar nada a medias. **＋ Nueva fila** agrega una fila al final: se llena haciendo clic en cada celda (Tab pasa a la siguiente), y lo que dejes sin tocar usa el valor por defecto o `IDENTITY` del servidor; las filas nuevas se aplican junto con los demás cambios. En tablas **sin llave primaria** se usa la columna IDENTITY o las columnas que elijas con **🔑 Elegir llave…** (se recuerdan por tabla); una columna IDENTITY de una fila nueva puede llevar valor (con `IDENTITY_INSERT`). Las llaves de filas existentes, columnas calculadas, `timestamp`, binarios y XML no se editan. Los cambios pendientes se conservan al cambiar de pestaña.
- **Guardas contra sentencias destructivas:** antes de ejecutar (F5, Exportar consulta… y varios servidores) se buscan `DELETE`, `UPDATE`, `DROP`, `TRUNCATE` y `MERGE` y se pide confirmación mostrando qué sentencia es, sobre qué objeto y en qué conexión y base se ejecutará. Un `DELETE` o `UPDATE` **sin WHERE**, `TRUNCATE` y `DROP` salen en rojo («afecta TODAS las filas»); el botón con el foco es **Cancelar**, así Enter no ejecuta por accidente. No avisa de tablas temporales (`#t`, `@t`), de lo que va dentro de un `CREATE PROCEDURE/TRIGGER/FUNCTION/VIEW`, ni de `ON DELETE CASCADE`, comentarios o cadenas. En **Opciones → Seguridad** hay dos casillas: confirmar las sentencias que modifican (activada por defecto) y, dentro de ella, «solo las sin WHERE (más `TRUNCATE` y `DROP`)», para no preguntar por los `DELETE`/`UPDATE` con filtro. Una consulta sin filas ni mensajes (`ALTER PROCEDURE`, `CREATE`, `SET`) muestra «Comandos completados correctamente». No es un parser completo de T-SQL: ante SQL dinámico (`EXEC('...')`) no ve lo que hay dentro de la cadena.
- **Comparar esquemas** (**Herramientas → Comparar esquemas…** o clic derecho en una base → *Comparar esquema con…*): eliges origen y destino (cualquier conexión guardada y su base; si falta la contraseña la pide) y lee en pocas consultas tablas, columnas, índices, llaves primarias, claves foráneas, `CHECK`, valores por defecto, vistas, procedimientos, funciones y triggers. Lista lo que hay que **crear, modificar o eliminar** en el destino para que quede igual que el origen, con una vista lado a lado (editor de diferencias) y el script de cada cambio. Las restricciones con nombre autogenerado (`PK__t__3213E83F…`) se emparejan por su definición, no por el nombre. Lo que elimina no viene marcado de entrada. Puedes **abrir el script en una pestaña** o **aplicarlo en el destino** (cada cambio por separado, en orden, deteniéndose en el primer error).
- **Comparar resultados entre destinos:** tras ejecutar una consulta en varios servidores, **⇄ Comparar resultados** (o Consulta → Comparar resultados entre destinos…) enfrenta el resultado de dos destinos. Con columnas llave señala las filas **distintas** (celda a celda, `antes → después`), las que **solo están en A** y las que **solo están en B**; sin llave compara filas completas. Con más de dos destinos, **Comparar A con todos** resume de un vistazo cuáles difieren.
- **Comparar datos de tablas** (**Herramientas → Comparar datos de tablas…** o clic derecho en una tabla → *Comparar datos con…*): enfrenta una tabla de un servidor con la de otro por su llave primaria (o la que elijas), con filtro `WHERE` opcional. Muestra qué hay que **insertar, actualizar y eliminar** en el destino; eliges cuáles y los aplicas en **una sola transacción** (cada sentencia debe afectar exactamente una fila, si no se revierte todo) o abres el script en una pestaña. Maneja columnas `IDENTITY`, ignora las calculadas y `timestamp`, y se limita a 200.000 filas por lado.
- **Comparar texto** (**Herramientas → Comparar texto de pestañas o selección…**, o clic derecho en una pestaña → *Comparar con la pestaña activa…*): muestra las diferencias entre dos pestañas abiertas, o entre el texto seleccionado y una pestaña, con el diff de Monaco (lado a lado o en línea, saltar entre diferencias, ignorar espacios al final).
- **Ejecutar en varios servidores:** **Consulta → Ejecutar en varios servidores…** abre un diálogo con tus conexiones guardadas y sus bases (se leen al abrir cada una; si una conexión no tiene la contraseña guardada, la pide y la recuerda solo en esa sesión). La pestaña queda en modo múltiple: **▶ Ejecutar en N** corre la misma consulta en cada destino, **en paralelo y por conexiones separadas**, y cada uno tiene su resultado, mensajes, plan y estadísticas, con un chip por destino que muestra si va corriendo, terminó o falló. Antes de ejecutar pide confirmación con la lista de destinos y avisa en rojo si la consulta parece modificar datos o estructura. Un error en un destino no detiene a los demás; Cancelar corta los que siguen corriendo. Los destinos se recuerdan con la pestaña.
- **Varios servidores:** cada pestaña ejecuta en el servidor que elijas en su barra (el selector antes de la base); **＋ Agregar servidor** suma otro de tus conexiones guardadas al explorador, que muestra uno apilado por servidor. Se recuerdan en la sesión.
- **Conexiones con color y modo producción:** color por conexión (barra superior y de estado) y casilla **Producción**, que confirma siempre las sentencias destructivas y, además, pide confirmar cuando el linter encuentra **errores** en lo que vas a ejecutar (tablas o columnas inexistentes, `= NULL`, `INSERT` desparejado…; el `UPDATE`/`DELETE` sin `WHERE` ya lo cubre la confirmación de siempre). La casilla **Solo lectura** rechaza antes de enviarla cualquier sentencia que escriba: `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `TRUNCATE`, `SELECT … INTO` una tabla real, DDL (`CREATE`/`ALTER`/`DROP`), permisos y los `EXEC` de procedimientos que no sean de consulta de sistema (`sp_help`, `sp_who2`…), incluido el SQL dinámico. Se permiten las `#temporales` y las variables tabla. Vale para todo lo que sale de la app (editor, edición de la grilla, exportar, comparadores, varios servidores) y se ve con la insignia **SOLO LECTURA**. Es una protección de la aplicación, no del servidor: para un blindaje real usa un usuario con solo `db_datareader`. Avisa cuando una pestaña deja una **transacción abierta** (barra de estado y al cerrarla).
- **Monitor de actividad** (**Herramientas**): pestañas **Sesiones**, **Bloqueos** y **Top consultas** (las 50 más pesadas de la caché de planes por CPU, lecturas, duración o ejecuciones) y **Rendimiento** (CPU, memoria, esperas e I/O por archivo) y **Deadlocks** (últimos reportes de `system_health`, con víctima, consultas y recursos). Las tablas se ordenan con clic en el encabezado, los nombres de espera y columnas tienen tooltip explicativo (clic en una espera abre su documentación) y Rendimiento incluye un **Diagnóstico** con recomendaciones orientativas, con transacciones abiertas; en Bloqueos se ve el árbol bloqueador → bloqueados (naranja = bloqueada, rojo = bloquea), con refresco cada 5 s y **Terminar sesión** (`KILL`). Compatible con SQL Server 2008.
- **Orden y filtro de la grilla sin reejecutar:** ⇅ en el encabezado ordena; la caja del pie filtra por texto en todas las columnas o con `columna:texto`. Con la vista activa no se edita.
- **Snippets propios** (**Herramientas → Snippets…**): fragmentos de SQL con nombre y **prefijo**; escribe el prefijo en el editor y pulsa Tab (o Enter en la sugerencia) para expandirlo, con marcadores `$1`, `${1:valor}` que saltan con Tab `$DATE` (fecha de hoy), `$TIME` (hora `hh:mm`) y **variables propias** (botón **Variables** del diálogo, una por línea `NOMBRE = valor`; se usan como `$NOMBRE`, p. ej. `--#$1 $DATE $USUARIO: $2`). Insertar en el cursor (con texto seleccionado, llena `$1`) o abrir en pestaña nueva. Abrir el diálogo con texto seleccionado crea un snippet con él. Tab expande el prefijo aunque el widget de sugerencias no esté abierto. El SQL se edita en un editor con resaltado y el diálogo se puede maximizar. Cada snippet puede tener un **atajo de teclado** propio (`Alt+tecla` o `Ctrl+Shift+tecla`; letra, dígito o F1–F12; se captura pulsando la combinación en el campo «Atajo») que lo inserta con el cursor en el editor; con la casilla **«insertar, seleccionar lo insertado y ejecutarlo»** el atajo además lo ejecuta (con texto seleccionado, ese texto llena el primer `$1`). `Ctrl+Alt` no se admite (en teclados con AltGr, como el español, equivale a AltGr) y se rechazan los atajos que ya usa la aplicación o que ya tiene otro snippet. **Importar** y **Exportar** pasan los snippets y las variables a un archivo `.json` (al importar se omiten los repetidos y, si el prefijo ya lo usa otro, entra sin prefijo).
- **Variables binarias** (**Herramientas → Variables binarias…**): adjunta un archivo (imagen, PDF…) con un nombre y úsalo como `@Nombre` en un `INSERT`/`UPDATE` de una columna `varbinary`/`image`, sin pegar el literal `0x…` a mano. Al ejecutar se antepone `DECLARE @Nombre varbinary(max)=0x…;` a cada lote que la usa (con `GO`, cada lote declara la suya). Se guarda la ruta del archivo en `binvars.json`, no una copia: se lee del disco al ejecutar (el diálogo avisa si ya no existe o pesa más de 5 MB, porque viaja como texto hexadecimal). El editor sugiere `@Nombre` al escribir `@`; el historial conserva el SQL con `@Nombre`.
- **Estadísticas de E/S y tiempo:** el botón **Estadísticas** (o Consulta → Incluir estadísticas) activa `SET STATISTICS IO, TIME` al ejecutar y muestra la pestaña **Estadísticas**: lecturas lógicas, físicas y anticipadas por tabla (ordenadas por las que más pesan, con barra), exámenes, y los tiempos de compilación y ejecución. Se acumulan al vuelo, así un procedimiento con ciclos no llena la memoria. Entiende los mensajes del servidor en inglés y en español.
- **Historial de consultas:** **Consulta → Historial de consultas…** (Ctrl+Shift+H) con las últimas 500 consultas ejecutadas (fecha, servidor, base, filas y tiempo), búsqueda, y abrir en pestaña nueva o insertar en el editor.

### Menú contextual de resultados

- **Copiar** con o sin encabezados, **copiar como** TypeScript, C# o Zod, y **convertir a** `INSERT`, `UPDATE` y `DELETE` (la llave sale del catálogo; el `DELETE` queda dentro de un `BEGIN TRAN` con el `COMMIT` comentado). También genera un **endpoint .NET** (modelo, acceso a datos y Minimal API), con los parámetros reales si la consulta es un `EXEC`.
- **Descargar** la selección o todo en CSV y JSON.  Clic derecho en la pestaña de un resultado → exportar ese result set.

### Valores de celda: vista previa y visor

Doble clic o clic derecho en una celda con algo que ver abre un visor. El tipo de un binario se detecta por sus primeros bytes, no por el nombre de la columna.

| Contenido | Qué se puede hacer |
| --- | --- |
| Imagen (JPEG, PNG, GIF, WEBP, BMP, icono) o URL de imagen | Vista previa con zoom (botones, o Ctrl + rueda), ajustar y 100 % |
| TIFF | Vista previa decodificada dentro de la app, con selector de página para los de varias páginas |
| PDF | Visor incrustado |
| Cualquier binario | Volcado hexadecimal, copiar el valor y **guardar como archivo** con la extensión detectada (`.jpg`, `.pdf`, `.zip`…) |
| JSON o XML | Visor con formato, o abrirlo formateado y resaltado en una pestaña nueva |
| Texto largo | Valor completo, con ajuste de líneas y copiar |
| Enlace | Abrirlo en el navegador del sistema |

Los textos generados desde la grilla (JSON, XML, C#, `INSERT`…) se abren en pestañas nuevas; solo las de SQL se ejecutan.

## Requisitos (Windows)

- [Rust](https://rustup.rs) estable.
- Visual Studio Build Tools con la carga de trabajo **Desarrollo para el escritorio con C++**.
- [Node.js](https://nodejs.org) 24 o superior.
- WebView2 (ya viene con Windows 11).
- Una instancia de SQL Server para probar. Por ejemplo, con Docker:

```
docker run -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=<contraseña> -p 1433:1433 -d mcr.microsoft.com/mssql/server:2022-latest
```

## Ejecutar y compilar

```
cd ui
npm install
cd ..
ui/node_modules/.bin/tauri dev                 # desarrollo, con recarga en caliente
ui/node_modules/.bin/tauri build --no-bundle   # genera target/release/sms-app.exe
```

La primera compilación de Rust tarda varios minutos. Sin `--no-bundle` también se generan los instaladores; para solo el instalador de Windows (NSIS) usa `tauri build --bundles nsis`, que queda en `target/release/bundle/nsis/`.

### Asociar los archivos `.sql`

- **Con el instalador:** registra rust-sms para los `.sql` y lo quita al desinstalar.
- **Con el ejecutable suelto:** en **⚙ Opciones → Archivos .sql** hay un botón para registrarlo (solo en tu usuario, sin permisos de administrador) y otro para quitarlo.

En ambos casos, Windows 10 y 11 no permiten que un programa se declare el predeterminado: una sola vez, clic derecho en un `.sql` → **Abrir con** → **Elegir otra aplicación** → rust-sms → **Siempre**.

## Rendimiento

Medido en Windows 11 con el ejecutable de release y SQL Server 2022 en Docker local (valores aproximados, varían con el equipo):

| Escenario | Resultado |
| --- | --- |
| Arranque hasta ventana usable (mediana de 5) | **870 ms** (810–1160) |
| Memoria en reposo | 448 MB de conjunto de trabajo y 278 MB de memoria privada, sumando WebView2 |
| Consulta de 200.000 filas (tope por defecto) | 1,3 s; +89 MB de memoria privada |
| Consulta de 1.000.000 filas (sin tope) | 5,7 s; +111 MB de memoria privada (antes +330 MB): las filas se guardan por columnas en arreglos tipados, no como objetos de JavaScript |
| Desplazarse por 1.000.000 de filas | 200 saltos de scroll en 2,7 s (unos 13 ms por cuadro) |

El proceso propio en Rust pesa unos 28 MB; el resto es WebView2, que es el costo de usar el motor web del sistema. Con resultados enormes, el tope de filas de Opciones es lo que protege la memoria; para volcar millones de filas sin cargarlas, usa **Exportar consulta…**.

Para medir el arranque y la memoria en reposo en tu equipo: `.\scripts\measure-startup.ps1 -Runs 5`. La app anota el momento en que está lista solo si existe la variable de entorno `SMS_PERF_LOG`.

## Pruebas

```
cd ui && npm test        # autocompletado, hover y generadores de código/SQL (Node, sin frameworks)
cargo test               # driver, tope de filas y exportación; necesitan un SQL Server real
```

**Prueba E2E de humo** (`scripts/e2e`): lanza la app con el puerto de depuración de WebView2 y la maneja por CDP: conecta al perfil «Local», ejecuta `SELECT 1` y comprueba el subrayado del linter y sus correcciones con Ctrl+., el formateador, F2, Alt+F12, Shift+F12 y el cambio de tema. Otros guiones del mismo directorio: `assistant.mjs`, `assistant-data.mjs`, `assistant-history.mjs` y `assistant-tools.mjs` (el asistente, con llamadas reales a Claude con tu sesión: unas pocas preguntas cortas), `lintconfig.mjs` (nivel por regla, reglas desactivadas y restablecer), `readonly.mjs` (modo solo lectura y confirmación del linter en producción, marcando el perfil local así mientras dura), `snippets.mjs` (atajos de snippets; siembra `snippets.json` y lo restaura), `themes.mjs` (capturas de las pantallas principales con un tema, para revisarlo a ojo) y `audit.ps1` (lista los subrayados del linter de unos `.sql` con el catálogo real de una conexión, en solo lectura y sin ejecutar nada; los perfiles de producción exigen `-AllowProd`). Se lanzan con `run.ps1 -Script <archivo>`. Nunca se conecta a un perfil de producción, salvo `audit.ps1 -AllowProd` a propósito.

```
ui\node_modules\.bin\tauri build --no-bundle      # compila target\release\sms-app.exe
powershell -File scripts\e2e\run.ps1               # con sms-app.exe cerrado
```

Respalda `profiles.json` y `session.json` antes y los restaura al terminar. Requiere un SQL Server local y el perfil «Local» con la contraseña guardada.

Las pruebas de Rust leen la conexión de un archivo `.env` en la raíz (ignorado por git) y se omiten si no existe:

```
MSSQL_HOST=localhost
MSSQL_PORT=1433
MSSQL_USER=sa
MSSQL_PASSWORD=<contraseña>
```

## Estructura

| Carpeta | Contenido |
| --- | --- |
| `crates/core` | Trait `Driver` por motor, driver de SQL Server, tipos y eventos. Sin UI. |
| `src-tauri` | Comandos de Tauri: consultas en streaming, perfiles, exportación. |
| `ui` | Interfaz Vue + Monaco; el motor de autocompletado está en `ui/src/sql`. |
| `vendor/tiberius` | Copia de [tiberius](https://github.com/prisma/tiberius) 0.12.3 con un parche que expone `PRINT` y las filas afectadas, que el crate original descarta. Ver `vendor/tiberius/PATCH.md`. |

La arquitectura está pensada para varios motores: añadir otro es implementar el trait `Driver`, sin tocar la interfaz. Por ahora solo existe SQL Server.

## Licencia

[MIT](LICENSE). `vendor/tiberius` conserva su propia licencia (MIT o Apache-2.0).

## Publicar una versión y actualizaciones

Un tag `v*` dispara `.github/workflows/release.yml`: compila el instalador NSIS, lo firma y publica el Release con `latest.json`. La app consulta ese archivo al arrancar y, si hay una versión mayor, muestra el botón **⬆ Actualizar a X** en la barra superior; al aceptar descarga, verifica la firma, instala y se reabre con las pestañas restauradas.

Una sola vez: `npx tauri signer generate -w ~/.tauri/rust-sms.key`, poner la clave pública en `plugins.updater.pubkey` de `src-tauri/tauri.conf.json` y la privada y su contraseña en los secrets del repo `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

Cada versión: subir `version` en `src-tauri/tauri.conf.json` y `src-tauri/Cargo.toml`, commit, `git tag v<versión>` y `git push --tags`. Las versiones siguen **AAAA.MMDD.N** (año, mes y día sin cero inicial, y N = publicación del día): `2026.1202.1` es la primera del 2 de diciembre de 2026 y `2026.105.2` la segunda del 5 de enero de 2027. Es semver válido (el actualizador lo exige) y ordena bien.

En **Opciones → Actualizaciones** hay un botón para buscar a mano; además se busca sola al abrir la app.
