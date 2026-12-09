//! Asistente: lanza Claude Code (el CLI `claude`) como subproceso y le sirve herramientas por MCP (HTTP en 127.0.0.1 con token).
//! Las herramientas no se resuelven aquí: se reenvían a la interfaz (evento `assistant-tool`) y ella contesta con `assistant_tool_result`,
//! porque ahí viven el catálogo, la política de datos de cada conexión y las guardas de solo lectura.
use serde_json::{json, Value};
use std::{
    collections::{hash_map::RandomState, HashMap},
    hash::{BuildHasher, Hasher},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    process::Command,
    sync::{oneshot, Mutex},
};

/// Tiempo máximo que se espera a que la interfaz resuelva una herramienta (una consulta lenta, una confirmación del usuario…).
const TOOL_TIMEOUT: Duration = Duration::from_secs(120);

struct ToolReply {
    text: String,
    is_error: bool,
}

/// Estado compartido entre el servidor MCP y los comandos.
#[derive(Default)]
struct Shared {
    pending: Mutex<HashMap<String, oneshot::Sender<ToolReply>>>,
    seq: AtomicU64,
}

#[derive(Default)]
pub struct Assistant {
    shared: Arc<Shared>,
    /// (puerto, token) del servidor MCP, una vez arrancado
    server: Mutex<Option<(u16, String)>>,
    /// para cancelar la ejecución en curso
    cancel: Mutex<Option<oneshot::Sender<()>>>,
}

fn random_token() -> String {
    // RandomState se siembra con aleatoriedad del sistema: suficiente para un token local de un solo uso por sesión
    (0..4).map(|_| format!("{:016x}", RandomState::new().build_hasher().finish())).collect()
}

fn tools_json() -> Value {
    let s = |desc: &str| json!({ "type": "string", "description": desc });
    json!([
        { "name": "contexto", "description": "Conexión y base activas, política de datos, la consulta y la selección de la pestaña actual del editor y su último error o mensaje. Úsala primero cuando la pregunta sea sobre «esta consulta» o «esta pestaña».",
          "inputSchema": { "type": "object", "properties": {} } },
        { "name": "listar_bases", "description": "Bases de datos del servidor de la pestaña actual, marcando la activa. Para nombrar objetos de otra base usa base.esquema.objeto.",
          "inputSchema": { "type": "object", "properties": {} } },
        { "name": "listar_objetos", "description": "Lista tablas, vistas, procedimientos y funciones de la base activa (o de otra con «base»; hasta 200), con un filtro opcional por parte del nombre.",
          "inputSchema": { "type": "object", "properties": { "filtro": s("parte del nombre (sin distinguir mayúsculas)"), "tipo": { "type": "string", "enum": ["tabla", "vista", "procedimiento", "funcion"], "description": "limita a un tipo" }, "base": s("otra base del servidor (ver listar_bases); vacío = la activa") } } },
        { "name": "describir_objeto", "description": "Una tabla o vista: columnas (tipo, nulabilidad, llave primaria, identity); y de una tabla además índices (llaves, incluidas, filtro y uso desde el último reinicio), claves foráneas que salen y que llegan, restricciones CHECK y DEFAULT, triggers y filas estimadas. De un procedimiento o función: sus parámetros. Acepta objetos de otras bases (base.esquema.objeto o base..objeto).",
          "inputSchema": { "type": "object", "properties": { "nombre": s("objeto, p. ej. dbo.Ventas, Ventas, Sid.dbo.CatClientes o Sid..CatClientes") }, "required": ["nombre"] } },
        { "name": "ver_definicion", "description": "Script CREATE de una tabla (reconstruido), vista, procedimiento, función o trigger, por trozos de líneas: indica el rango y cómo pedir lo que sigue con desde_linea. Acepta objetos de otras bases.",
          "inputSchema": { "type": "object", "properties": { "nombre": s("objeto, p. ej. dbo.sp_Algo o Sid..fnAlgo"), "desde_linea": { "type": "integer", "description": "primera línea a devolver (por defecto 1)" }, "lineas": { "type": "integer", "description": "cuántas líneas (por defecto 400, máximo 1500)" } }, "required": ["nombre"] } },
        { "name": "buscar_en_definicion", "description": "Líneas de la definición de un objeto que contienen un texto (con algo de contexto y su número de línea), para localizar algo en un procedimiento largo sin leerlo entero.",
          "inputSchema": { "type": "object", "properties": { "nombre": s("objeto, como en ver_definicion"), "texto": s("texto a buscar (sin distinguir mayúsculas)"), "contexto": { "type": "integer", "description": "líneas de contexto a cada lado (por defecto 2)" }, "max": { "type": "integer", "description": "máximo de coincidencias (por defecto 20)" } }, "required": ["nombre", "texto"] } },
        { "name": "consultar", "description": "Ejecuta un SELECT de solo lectura en la conexión activa y devuelve hasta 50 filas. Solo disponible si la política de la conexión permite filas; nunca escribe.",
          "inputSchema": { "type": "object", "properties": { "sql": s("una sentencia SELECT (o WITH … SELECT)") }, "required": ["sql"] } },
        { "name": "revisar_sql", "description": "Pasa el linter de la aplicación (22 reglas: UPDATE sin WHERE, tablas o columnas inexistentes, NOLOCK…) sobre un SQL, o sobre la consulta de la pestaña si no se da.",
          "inputSchema": { "type": "object", "properties": { "sql": s("SQL a revisar (opcional)") } } },
        { "name": "plan_estimado", "description": "Plan de ejecución estimado de una consulta (sin ejecutarla): costo, operadores más caros y avisos.",
          "inputSchema": { "type": "object", "properties": { "sql": s("consulta a analizar") }, "required": ["sql"] } },
        { "name": "plan_real", "description": "Plan de ejecución REAL de un SELECT: EJECUTA la consulta (descarta las filas, máximo 60 s) y devuelve el costo, los operadores más caros con sus filas reales y dónde la estimación se desvió mucho. En producción pide permiso al usuario. Para algo que escribe o un procedimiento usa plan_estimado.",
          "inputSchema": { "type": "object", "properties": { "sql": s("SELECT a medir") }, "required": ["sql"] } },
        { "name": "ver_resultados", "description": "Lo que se ve ahora en el panel de resultados de la pestaña actual: la última consulta ejecutada, sus result sets (columnas, tipos y número de filas; las filas solo si la política de la conexión permite datos) y los mensajes y errores del servidor. Úsala para «¿por qué falló?» o «¿qué devolvió?».",
          "inputSchema": { "type": "object", "properties": { "conjunto": { "type": "integer", "description": "número del result set (por defecto el que se ve)" }, "desde_fila": { "type": "integer", "description": "primera fila a devolver, solo con política de datos (por defecto 1)" }, "filas": { "type": "integer", "description": "cuántas filas, solo con política de datos (por defecto 20, máximo 50)" } } } },
        { "name": "donde_se_usa", "description": "Objetos de la base que usan a un objeto (dependencias del catálogo y menciones por texto) y objetos que él usa. Acepta objetos de otras bases.",
          "inputSchema": { "type": "object", "properties": { "nombre": s("objeto: esquema.nombre, base.esquema.objeto o solo el nombre") }, "required": ["nombre"] } }
    ])
}

// ---------- servidor MCP (JSON-RPC sobre HTTP) ----------

async fn ensure_server(app: &AppHandle, st: &Assistant) -> Result<(u16, String), String> {
    let mut g = st.server.lock().await;
    if let Some(s) = g.as_ref() {
        return Ok(s.clone());
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| format!("no se pudo abrir el servidor local del asistente: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = random_token();
    let (app2, shared, tok) = (app.clone(), st.shared.clone(), token.clone());
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((sock, _)) = listener.accept().await else { continue };
            let (app, shared, tok) = (app2.clone(), shared.clone(), tok.clone());
            tauri::async_runtime::spawn(async move {
                let _ = handle(sock, &tok, &app, &shared).await;
            });
        }
    });
    *g = Some((port, token.clone()));
    Ok((port, token))
}

async fn respond(sock: &mut TcpStream, status: &str, body: &str) -> std::io::Result<()> {
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
    sock.write_all(head.as_bytes()).await?;
    sock.write_all(body.as_bytes()).await?;
    sock.shutdown().await
}

async fn handle(mut sock: TcpStream, token: &str, app: &AppHandle, shared: &Shared) -> std::io::Result<()> {
    // cabecera: hasta la línea en blanco (con tope)
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if buf.len() > 64 * 1024 {
            return respond(&mut sock, "431 Request Header Fields Too Large", "{}").await;
        }
        let n = sock.read(&mut chunk).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split(' ');
    let (method, path) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let mut content_length = 0usize;
    let mut auth = String::new();
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            match k.trim().to_ascii_lowercase().as_str() {
                "content-length" => content_length = v.trim().parse().unwrap_or(0),
                "authorization" => auth = v.trim().to_string(),
                _ => {}
            }
        }
    }
    if auth != format!("Bearer {token}") {
        return respond(&mut sock, "401 Unauthorized", "{}").await;
    }
    if path != "/mcp" {
        return respond(&mut sock, "404 Not Found", "{}").await;
    }
    if method != "POST" {
        return respond(&mut sock, "405 Method Not Allowed", "{}").await; // sin flujo SSE: Claude Code lo tolera
    }
    if content_length > 1024 * 1024 {
        return respond(&mut sock, "413 Payload Too Large", "{}").await;
    }
    let mut body: Vec<u8> = buf[head_end + 4..].to_vec();
    while body.len() < content_length {
        let n = sock.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return respond(&mut sock, "400 Bad Request", "{}").await;
    };
    match dispatch(&msg, app, shared).await {
        Some(reply) => respond(&mut sock, "200 OK", &reply.to_string()).await,
        None => respond(&mut sock, "202 Accepted", "").await,
    }
}

async fn dispatch(msg: &Value, app: &AppHandle, shared: &Shared) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let id = msg.get("id").cloned()?; // sin id es una notificación: no se responde
    let ok = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    match method {
        "initialize" => {
            let version = msg.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or("2025-03-26");
            ok(json!({ "protocolVersion": version, "capabilities": { "tools": {} }, "serverInfo": { "name": "rust-sms", "version": env!("CARGO_PKG_VERSION") } }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({ "tools": tools_json() })),
        "tools/call" => {
            let name = msg.pointer("/params/name").and_then(Value::as_str).unwrap_or("").to_string();
            let args = msg.pointer("/params/arguments").cloned().unwrap_or_else(|| json!({}));
            let reply = bridge(app, shared, &name, args).await;
            ok(json!({ "content": [{ "type": "text", "text": reply.text }], "isError": reply.is_error }))
        }
        _ => Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("método no soportado: {method}") } })),
    }
}

/// Pasa la llamada a la interfaz y espera su respuesta.
async fn bridge(app: &AppHandle, shared: &Shared, name: &str, args: Value) -> ToolReply {
    let id = format!("t{}", shared.seq.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = oneshot::channel();
    shared.pending.lock().await.insert(id.clone(), tx);
    if app.emit("assistant-tool", json!({ "id": id, "name": name, "args": args })).is_err() {
        shared.pending.lock().await.remove(&id);
        return ToolReply { text: "la interfaz no está disponible".into(), is_error: true };
    }
    match tokio::time::timeout(TOOL_TIMEOUT, rx).await {
        Ok(Ok(r)) => r,
        _ => {
            shared.pending.lock().await.remove(&id);
            ToolReply { text: "la aplicación no respondió a tiempo a esta herramienta".into(), is_error: true }
        }
    }
}

// ---------- comandos ----------

#[tauri::command]
pub async fn assistant_tool_result(id: String, text: String, is_error: bool, st: State<'_, Assistant>) -> Result<(), String> {
    if let Some(tx) = st.shared.pending.lock().await.remove(&id) {
        let _ = tx.send(ToolReply { text, is_error });
    }
    Ok(())
}

#[tauri::command]
pub async fn assistant_cancel(st: State<'_, Assistant>) -> Result<(), String> {
    if let Some(tx) = st.cancel.lock().await.take() {
        let _ = tx.send(());
    }
    Ok(())
}

/// Dónde está el CLI: la ruta dada, `claude.exe` en el PATH o en ~/.local/bin (instalación nativa), o el nombre a secas.
fn resolve_claude(path: &Option<String>) -> String {
    if let Some(p) = path.as_ref().map(|p| p.trim()).filter(|p| !p.is_empty()) {
        return p.to_string();
    }
    let exe = if cfg!(windows) { "claude.exe" } else { "claude" };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let c = dir.join(exe);
            if c.is_file() {
                return c.to_string_lossy().to_string();
            }
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let c = PathBuf::from(home).join(".local").join("bin").join(exe);
        if c.is_file() {
            return c.to_string_lossy().to_string();
        }
    }
    exe.to_string()
}

fn command(program: &str) -> Command {
    let mut c = Command::new(program);
    c.kill_on_drop(true).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: sin ventana de consola
    c
}

/// Comprueba que Claude Code está instalado: devuelve su versión.
#[tauri::command]
pub async fn assistant_check(claude_path: Option<String>) -> Result<String, String> {
    let program = resolve_claude(&claude_path);
    let out = tokio::time::timeout(Duration::from_secs(15), command(&program).arg("--version").output())
        .await
        .map_err(|_| "Claude Code no respondió (15 s)".to_string())?
        .map_err(|e| format!("No se pudo ejecutar «{program}»: {e}. Instala Claude Code (https://claude.com/claude-code) o indica la ruta de claude.exe en Opciones."))?;
    if !out.status.success() {
        return Err(format!("«{program} --version» falló: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Una vuelta de conversación: lanza `claude -p` con las herramientas de la app y reenvía cada línea `stream-json` por `on_event`.
#[tauri::command]
pub async fn assistant_run(
    app: AppHandle,
    st: State<'_, Assistant>,
    prompt: String,
    session: Option<String>,
    system: String,
    model: Option<String>,
    claude_path: Option<String>,
    on_event: Channel<String>,
) -> Result<(), String> {
    let (port, token) = ensure_server(&app, &st).await?;
    // carpeta propia: el CLI no hereda el CLAUDE.md ni el contexto de ningún proyecto del usuario
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("assistant");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let cfg = dir.join("mcp.json");
    let mcp = json!({ "mcpServers": { "sms": { "type": "http", "url": format!("http://127.0.0.1:{port}/mcp"), "headers": { "Authorization": format!("Bearer {token}") } } } });
    std::fs::write(&cfg, mcp.to_string()).map_err(|e| e.to_string())?;

    let program = resolve_claude(&claude_path);
    let mut cmd = command(&program);
    cmd.current_dir(&dir)
        .args(["-p", "--output-format", "stream-json", "--verbose", "--tools", "", "--strict-mcp-config", "--mcp-config"])
        .arg(&cfg)
        .args(["--allowedTools", "mcp__sms", "--setting-sources", "", "--append-system-prompt"])
        .arg(&system);
    if let Some(s) = session.as_ref().filter(|s| !s.is_empty()) {
        cmd.args(["--resume", s]);
    }
    if let Some(m) = model.as_ref().map(|m| m.trim()).filter(|m| !m.is_empty()) {
        cmd.args(["--model", m]);
    }
    cmd.arg("--").arg(&prompt);

    // una sola ejecución a la vez
    let (ctx, mut crx) = oneshot::channel::<()>();
    if let Some(old) = st.cancel.lock().await.replace(ctx) {
        let _ = old.send(());
    }
    let mut child = cmd.spawn().map_err(|e| format!("No se pudo lanzar Claude Code («{program}»): {e}"))?;
    let stdout = child.stdout.take().ok_or("sin salida estándar")?;
    let stderr = child.stderr.take().ok_or("sin salida de error")?;
    let err_task = tauri::async_runtime::spawn(async move {
        let mut s = String::new();
        let _ = stderr.take(16 * 1024).read_to_string(&mut s).await;
        s
    });

    let mut lines = BufReader::new(stdout).lines();
    let mut cancelled = false;
    loop {
        tokio::select! {
            line = lines.next_line() => match line {
                Ok(Some(l)) => { if on_event.send(l).is_err() { cancelled = true; let _ = child.kill().await; break; } }
                _ => break,
            },
            _ = &mut crx => { cancelled = true; let _ = child.kill().await; break; }
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr_text = err_task.await.unwrap_or_default();
    if cancelled || status.success() {
        return Ok(());
    }
    Err(format!("Claude Code terminó con código {}: {}", status.code().unwrap_or(-1), stderr_text.trim()))
}
