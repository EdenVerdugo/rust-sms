# rust-sms

Cliente de escritorio ligero para administrar y consultar **SQL Server**, hecho con Rust (Tauri 2), Vue 3 y Monaco. Una alternativa pequeña a SSMS: un solo ejecutable de ~10 MB, sin runtime externo.

> Estado: la fase 1 (núcleo) y la fase 2 (MVP) están completas y la fase 3 avanza. Solo se ha probado en Windows.

## Qué puede hacer

- **Conexiones:** perfiles guardados, el último usado preseleccionado y contraseña opcional en el almacén seguro del sistema (Credential Manager en Windows). Autenticación SQL con TLS.
- **Explorador de objetos:** bases, tablas, vistas, procedimientos y funciones con sus columnas; filtro, arrastrar nombres al editor y abrir el código de una rutina. Ancho ajustable y colapsable.
- **Editor T-SQL:** pestañas, selector de base por pestaña, ejecutar la selección o todo (F5 / Ctrl+Enter) y cancelar.
- **Autocompletado y tooltips:** columnas por alias, tablas con alias corto, keywords por cláusula, referencias a otras bases y variables locales. Tooltips sobre tablas, columnas, procedimientos y funciones. Tab expande `SELECT *`, `INSERT INTO t`, `UPDATE t SET` y `EXEC proc`.
- **Resultados en streaming:** lotes de filas mientras corre la consulta, varios result sets, mensajes del servidor (`PRINT`, errores con línea, filas afectadas) y tope de filas configurable.
- **Grilla virtualizada:** selección de celdas, filas y columnas con Ctrl y Shift, copiar con o sin encabezados, columnas redimensionables y formato por columna.
- **Menú contextual de resultados:** copiar como TypeScript, C# o Zod; convertir a `INSERT`, `UPDATE` y `DELETE`; endpoint .NET; descargar a CSV y JSON; abrir JSON y XML formateados.
- **Exportar** el resultado a CSV y JSON.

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

La primera compilación de Rust tarda varios minutos. Sin `--no-bundle` también se generan los instaladores.

## Pruebas

```
cd ui && npm test        # autocompletado, hover y generadores de código/SQL (Node, sin frameworks)
cargo test               # driver y tope de filas; necesitan un SQL Server real
```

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
