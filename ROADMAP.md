# rust-sms — estado y pendientes

Documento para retomar el trabajo en otra sesión. Última versión publicada al escribirlo: **2026.1203.1**.

## Qué es

Cliente de escritorio ligero para SQL Server (alternativa a SSMS): Rust (Tauri 2) + Vue 3 + Monaco. El README describe todo lo que hace; el documento técnico completo está en Claude Docs (proyecto «rust-sms»).

- `crates/core` (`sms-core`): trait `Driver`, conexión con tiberius (parche en `vendor/tiberius`, ver `PATCH.md`), exportación en streaming, instancias con nombre (SQL Browser).
- `src-tauri` (`sms-app`): comandos Tauri (`execute` en streaming por `Channel`, perfiles, sesión, historial, actualizador, `unlock_profile`, `test_connection`…).
- `ui`: Vue 3 + Vite + TS. Lógica pura en módulos sin DOM con su `*.test.ts` (se ejecutan con `npm test` en `ui/`).

## Cómo trabajar

- **Pruebas:** `cd ui && npm test` (19 suites) y `npx vue-tsc -b` (typecheck). `cargo test -p sms-core` necesita un SQL Server real: datos en `.env` (no se versiona).
- **Compilar para probar:** cerrar `sms-app.exe` primero (`taskkill //F //IM sms-app.exe`) y `./ui/node_modules/.bin/tauri build --no-bundle`. El ejecutable queda en `target/release/sms-app.exe`.
- **Probar en la app real:** se automatiza con WebView2 por CDP (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`, `Runtime.evaluate`, `Input.insertText` para el editor Monaco, que usa EditContext). Los scripts que usé estaban en la carpeta temporal de la sesión y no se versionaron; si se necesitan otra vez hay que reescribirlos. Hacer copia de `profiles.json` y `session.json` de `%APPDATA%\dev.rustsms.app` antes y restaurarlos después.
- **Publicar una versión:** subir `version` en `src-tauri/tauri.conf.json` y `src-tauri/Cargo.toml` (esquema **AAAA.MMDD.N**, sin cero inicial en el mes, p. ej. `2026.1202.16`), commit, `git tag v<versión>` y `git push origin main v<versión>`. `.github/workflows/release.yml` compila el NSIS firmado y publica el Release con `latest.json`. La app consulta ese archivo (al abrir, cada 3 h y al volver a la ventana).
- **Preferencias del usuario:** respuestas en español y muy concisas. Preguntar «¿Hago el commit y el push?» antes de commitear; el usuario responde «commit y push» (y a veces «y publica»).

## Trampas conocidas

- Un heredoc de shell con barras invertidas (`\`) las pierde o las duplica: para escribir código con regex o rutas usar las herramientas Write/Edit, no `python - <<EOF` ni `sed`.
- El objeto `Update` de `@tauri-apps/plugin-updater` no puede ir en un `ref` de Vue (el Proxy rompe sus campos privados): usar `shallowRef` (`updates.ts`).
- `SET SHOWPLAN_XML` no se puede reintentar con una conexión nueva (ejecutaría la consulta de verdad): `noRetry` en `execute`.
- Con «Plan real», un procedimiento con ciclos devuelve un plan por cada ejecución: tope de 150 planes / 20 MB.
- El WebView2 se queda con memoria si el JS acumula resultados: los resultados van en almacén columnar (`rowstore.ts`).

## Pendiente inmediato

- Confirmar el flujo del actualizador en una instalación real: descarga, progreso, instalación y que la app se reabra sola (no se pudo probar de punta a punta).
- Probar `servidor\instancia` contra una instancia con nombre real (solo se probó el camino de error).

## Ideas por orden de interés

1. **Comparar esquemas:** faltan sinónimos, tipos definidos por el usuario, secuencias, permisos y diferencias de colación entre bases.
2. **Comparar datos:** hoy tope de 200.000 filas por lado; para tablas grandes comparar por bloques de llave.
3. **Diseñador de tablas** y transferencias entre conexiones (grandes).
4. **Otros motores** (PostgreSQL, SQLite): el trait `Driver` ya está pensado para eso; la UI asume T-SQL en varias partes (catálogo, scripts, intellisense).
5. **Firma de código de Windows** para quitar el aviso de SmartScreen (requiere certificado de pago).
6. Memoria en reposo (~280 MB, casi todo WebView2): poco margen.

- **Sin probar en la app real a fondo:** varios servidores, monitor, guardas con SQL dinámico y conteo, filtro/orden de la grilla, llave elegida al editar. Falta avisar al cerrar la ventana o cambiar de conexión con transacciones abiertas, y la confirmación de producción en multi-servidor. «Cambiar conexión» reinicia los servidores agregados.
- **Propuestas aún sin hacer:** **snippets, segunda tanda** (atajo de teclado que inserta y ejecuta; variables personales `${USUARIO:…}`; referencia: `E:\git\OrbitariumSQL`, `Workspace.tsx` y `SnippetFormDialog.tsx`), modo solo lectura por perfil, dependencias de un objeto, formateador SQL, buscar/reemplazar entre pestañas, jobs de SQL Agent y respaldo/restauración, pruebas E2E con CDP.

## Hecho (resumen)

Editor con intellisense propio, pestañas, archivos `.sql` (abrir, guardar, recientes, asociación, restaurar sesión), perfiles con contraseña en el almacén del SO, explorador con filtros por carpeta y búsqueda en objetos, «Script como», grilla con selección, copia, formatos y visores (binarios, imágenes, JSON, XML, TIFF), exportación en streaming, plan de ejecución estimado y real (gráfico), estadísticas IO/TIME, historial, varios servidores, guardas destructivas (con SQL dinámico y conteo de filas), varios servidores (por pestaña y en el explorador), monitor de actividad, snippets propios, orden y filtro de la grilla, edición sin PK (IDENTITY o llave elegida), color y modo producción por conexión, aviso de transacción abierta, exportar tabla/result set, renombrar bases y columnas, edición de datos (celdas, eliminar y agregar filas, también con IDENTITY) en transacción, comparar esquemas / resultados / datos, actualizador por GitHub Releases, instalador NSIS.
