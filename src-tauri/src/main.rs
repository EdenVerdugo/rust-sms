#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde::{Deserialize, Serialize};
use sms_core::{ConnConfig, Driver, Error, Event, Mssql, Outcome, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex as StdMutex,
    },
};
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, State};
use tokio::{sync::Mutex, task::AbortHandle};

mod assistant;

/// Una conexión por pestaña (conserva USE/transacciones). Cancelar = abortar la tarea y soltar la conexión.
#[derive(Default)]
struct App {
    cfg: Mutex<Option<ConnConfig>>,
    conns: Mutex<HashMap<String, Mssql>>,
    running: StdMutex<HashMap<String, AbortHandle>>,
    /// contraseñas de los perfiles ya usados en esta sesión (las que se escribieron y no están en el almacén del SO): para ejecutar en varios servidores
    pw: StdMutex<HashMap<String, String>>,
    /// pestaña → perfil en el que ejecuta (cuando no usa la conexión activa); lo fija `set_tab_profile`
    tab_profile: StdMutex<HashMap<String, String>>,
    /// pestaña → filas que la UI ya consumió de una lectura con freno (`max_unacked`); `cancel` lo pone al máximo para soltar la espera
    acked: StdMutex<HashMap<String, Arc<AtomicU64>>>,
}

fn s(e: impl ToString) -> String {
    e.to_string()
}

// ---------- perfiles de conexión ----------
// Los datos van en profiles.json (app data); la contraseña, solo en el almacén del SO si el perfil lo pide.

#[derive(Clone, Serialize, Deserialize)]
struct Profile {
    id: String,
    name: String,
    host: String,
    port: u16,
    user: String,
    database: Option<String>,
    trust_cert: bool,
    #[serde(default = "yes")]
    encrypt: bool,
    save_password: bool,
    /// color de la conexión (p. ej. rojo para producción); se ve en la barra superior y la de estado
    #[serde(default)]
    color: Option<String>,
    /// producción: las sentencias destructivas se confirman siempre, ignorando Opciones
    #[serde(default)]
    prod: bool,
    /// solo lectura: la interfaz rechaza las sentencias que escriben (el servidor no lo impone)
    #[serde(default)]
    read_only: bool,
    /// asistente (Claude): qué puede salir de esta conexión: "off" nada, "schema" solo estructura (por defecto), "data" estructura y filas de muestra
    #[serde(default = "assistant_schema")]
    assistant: String,
    /// grupo de servidores (texto libre) para ordenar la lista y elegir varios a la vez en multiservidor
    #[serde(default)]
    group: Option<String>,
}

fn assistant_schema() -> String {
    "schema".to_string()
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    last: Option<String>,
    profiles: Vec<Profile>,
    /// grupos creados (incluye vacíos); la UI los une con los que usan las conexiones
    #[serde(default)]
    groups: Vec<String>,
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(s)?;
    std::fs::create_dir_all(&dir).map_err(s)?;
    Ok(dir.join("profiles.json"))
}

fn load(app: &AppHandle) -> Result<Store, String> {
    match std::fs::read_to_string(store_path(app)?) {
        Ok(t) => serde_json::from_str(&t).map_err(s),
        Err(_) => Ok(Store::default()), // primera ejecución
    }
}

fn save(app: &AppHandle, st: &Store) -> Result<(), String> {
    std::fs::write(store_path(app)?, serde_json::to_string_pretty(st).map_err(s)?).map_err(s)
}

fn secret(id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("rust-sms", id).map_err(s)
}

#[tauri::command]
fn list_profiles(app: AppHandle) -> Result<Store, String> {
    load(&app)
}

/// Crea o actualiza (por id). Con `save_password` guarda la contraseña si llega una; sin él borra la guardada.
#[tauri::command]
fn save_profile(app: AppHandle, profile: Profile, password: Option<String>) -> Result<(), String> {
    let mut st = load(&app)?;
    if profile.save_password {
        if let Some(p) = password.filter(|p| !p.is_empty()) {
            secret(&profile.id)?.set_password(&p).map_err(s)?;
        }
    } else {
        let _ = secret(&profile.id)?.delete_credential();
    }
    match st.profiles.iter_mut().find(|p| p.id == profile.id) {
        Some(p) => *p = profile,
        None => st.profiles.push(profile),
    }
    save(&app, &st)
}

#[tauri::command]
fn add_group(app: AppHandle, name: String) -> Result<(), String> {
    let mut st = load(&app)?;
    if !name.trim().is_empty() && !st.groups.contains(&name) {
        st.groups.push(name);
    }
    save(&app, &st)
}

/// Renombra un grupo (y las conexiones que lo usan); con `to` vacío lo elimina y sus conexiones quedan sin grupo.
#[tauri::command]
fn rename_group(app: AppHandle, from: String, to: Option<String>) -> Result<(), String> {
    let mut st = load(&app)?;
    let to = to.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    st.groups.retain(|g| *g != from);
    if let Some(t) = &to {
        if !st.groups.contains(t) {
            st.groups.push(t.clone());
        }
    }
    for p in st.profiles.iter_mut().filter(|p| p.group.as_deref() == Some(&from)) {
        p.group = to.clone();
    }
    save(&app, &st)
}

#[tauri::command]
fn delete_profile(app: AppHandle, id: String) -> Result<(), String> {
    let mut st = load(&app)?;
    st.profiles.retain(|p| p.id != id);
    if st.last.as_deref() == Some(&id) {
        st.last = None;
    }
    let _ = secret(&id)?.delete_credential();
    save(&app, &st)
}

/// Conecta con un perfil. Sin contraseña guardada ni recibida responde "PASSWORD_REQUIRED" para que la UI la pida.
#[tauri::command]
async fn connect_profile(app: AppHandle, id: String, password: Option<String>, state: State<'_, App>) -> Result<(), String> {
    let mut st = load(&app)?;
    let p = st.profiles.iter().find(|p| p.id == id).cloned().ok_or("perfil no encontrado")?;
    let password = match password.filter(|p| !p.is_empty()) {
        Some(p) => p,
        None if p.save_password => secret(&id)?.get_password().map_err(|_| "PASSWORD_REQUIRED".to_string())?,
        // sin contraseña guardada: la que se escribió antes en esta sesión (p. ej. al elegir destinos de un grupo)
        None => state.pw.lock().unwrap().get(&id).cloned().ok_or("PASSWORD_REQUIRED")?,
    };
    let cfg = ConnConfig { host: p.host, port: p.port, user: p.user, password, database: p.database, trust_cert: p.trust_cert, encrypt: p.encrypt };
    Mssql::connect(&cfg).await.map_err(s)?; // prueba de conexión
    state.pw.lock().unwrap().insert(id.clone(), cfg.password.clone());
    *state.cfg.lock().await = Some(cfg);
    state.conns.lock().await.clear();
    st.last = Some(id);
    save(&app, &st)
}

/// Prueba los datos del formulario sin guardar nada ni cambiar la conexión actual; responde la versión del servidor y lo que tardó.
/// La contraseña es la escrita o, si no, la guardada del perfil (si ya existe).
#[tauri::command]
async fn test_connection(profile: Profile, password: Option<String>) -> Result<String, String> {
    let password = match password.filter(|p| !p.is_empty()) {
        Some(p) => p,
        None if profile.save_password => secret(&profile.id)?.get_password().map_err(|_| "PASSWORD_REQUIRED".to_string())?,
        None => return Err("PASSWORD_REQUIRED".into()),
    };
    let cfg = ConnConfig { host: profile.host, port: profile.port, user: profile.user, password, database: profile.database, trust_cert: profile.trust_cert, encrypt: profile.encrypt };
    let t0 = std::time::Instant::now();
    let mut db = Mssql::connect(&cfg).await.map_err(s)?;
    let rs = db.query_all("SELECT @@VERSION").await.map_err(s)?;
    let version = match rs.first().and_then(|r| r.rows.first()).and_then(|r| r.first()) {
        Some(Value::Text(t)) => t.lines().next().unwrap_or("").trim().to_string(),
        _ => String::new(),
    };
    Ok(format!("{version} · {} ms", t0.elapsed().as_millis()))
}

/// Datos de conexión de un perfil guardado para ejecutar en él sin cambiar la conexión activa. Sin contraseña conocida responde "PASSWORD_REQUIRED".
fn profile_cfg(app: &AppHandle, state: &App, id: &str) -> Result<ConnConfig, String> {
    let st = load(app)?;
    let p = st.profiles.into_iter().find(|p| p.id == id).ok_or("perfil no encontrado")?;
    let known = state.pw.lock().unwrap().get(id).cloned();
    let password = match known {
        Some(p) => p,
        None if p.save_password => secret(id)?.get_password().map_err(|_| "PASSWORD_REQUIRED".to_string())?,
        None => return Err("PASSWORD_REQUIRED".into()),
    };
    Ok(ConnConfig { host: p.host, port: p.port, user: p.user, password, database: p.database, trust_cert: p.trust_cert, encrypt: p.encrypt })
}

/// Recuerda en memoria (solo esta sesión) la contraseña de un perfil, tras comprobar que conecta.
#[tauri::command]
async fn unlock_profile(app: AppHandle, id: String, password: String, state: State<'_, App>) -> Result<(), String> {
    state.pw.lock().unwrap().insert(id.clone(), password);
    let cfg = match profile_cfg(&app, state.inner(), &id) {
        Ok(c) => c,
        Err(e) => { state.pw.lock().unwrap().remove(&id); return Err(e); }
    };
    if let Err(e) = Mssql::connect(&cfg).await {
        state.pw.lock().unwrap().remove(&id);
        return Err(s(e));
    }
    Ok(())
}

/// Cambia el servidor de una pestaña: sus consultas siguientes van al perfil dado (None = la conexión activa) y su conexión actual se suelta.
#[tauri::command]
async fn set_tab_profile(tab: String, profile: Option<String>, app: State<'_, App>) -> Result<(), String> {
    {
        let mut m = app.tab_profile.lock().unwrap();
        match profile {
            Some(p) => m.insert(tab.clone(), p),
            None => m.remove(&tab),
        };
    }
    app.conns.lock().await.remove(&tab);
    Ok(())
}

#[tauri::command]
async fn disconnect(state: State<'_, App>) -> Result<(), String> {
    for h in state.running.lock().unwrap().values() {
        h.abort();
    }
    *state.cfg.lock().await = None;
    state.conns.lock().await.clear();
    state.tab_profile.lock().unwrap().clear();
    Ok(())
}

// ---------- consultas ----------

/// Ejecuta en streaming; siempre cierra con `Event::End` (después de todos los eventos) para que la UI sepa que ya no llega nada.
#[tauri::command]
async fn execute(
    tab: String,
    sql: String,
    max_rows: usize,
    init_db: Option<String>,
    no_retry: Option<bool>,
    profile: Option<String>, // perfil guardado en el que ejecutar (varios servidores); sin él, la conexión activa
    max_unacked: Option<u64>, // lectura con freno: no envía más filas mientras haya tantas sin confirmar con `ack_rows`
    on_event: Channel<Event>,
    handle: AppHandle,
    app: State<'_, App>,
) -> Result<(), String> {
    let profile = profile.or_else(|| app.tab_profile.lock().unwrap().get(&tab).cloned());
    let r = match profile.as_deref().map(|id| profile_cfg(&handle, app.inner(), id)).transpose() {
        Ok(cfg) => exec(tab.clone(), sql, max_rows, init_db, no_retry.unwrap_or(false), max_unacked, cfg, on_event.clone(), app.inner()).await,
        Err(e) => Err(e),
    };
    app.acked.lock().unwrap().remove(&tab);
    let _ = on_event.send(Event::End);
    r
}

/// La UI consumió `n` filas de una lectura con freno (`max_unacked`): la lectura puede seguir.
#[tauri::command]
fn ack_rows(tab: String, n: u64, app: State<'_, App>) {
    if let Some(a) = app.acked.lock().unwrap().get(&tab) {
        a.fetch_add(n, Ordering::Relaxed);
    }
}

/// Conexión nueva ya posicionada en la base que la pestaña tenía (`init_db`).
async fn fresh(cfg: &ConnConfig, init_db: &Option<String>) -> Result<Mssql, String> {
    let mut db = Mssql::connect(cfg).await.map_err(s)?;
    if let Some(d) = init_db.as_deref().filter(|d| !d.is_empty()) {
        db.query_all(&format!("USE [{}]", d.replace(']', "]]"))).await.map_err(s)?;
    }
    Ok(db)
}

/// `no_retry`: no reintentar con una conexión nueva (el plan estimado depende de un SET de la sesión que una conexión nueva no tiene).
async fn exec(tab: String, sql: String, max_rows: usize, init_db: Option<String>, no_retry: bool, max_unacked: Option<u64>, cfg: Option<ConnConfig>, on_event: Channel<Event>, app: &App) -> Result<(), String> {
    let cfg = match cfg {
        Some(c) => c,
        None => app.cfg.lock().await.clone().ok_or("sin conexión")?,
    };
    let existing = app.conns.lock().await.remove(&tab);
    let mut reused = existing.is_some();
    let mut db = match existing {
        Some(d) => d,
        None => fresh(&cfg, &init_db).await?,
    };
    // lectura con freno: el hilo de lectura espera (hasta 30 s por lote, para no colgarse si la UI dejó de confirmar) cuando hay demasiadas filas sin confirmar
    let throttle = max_unacked.map(|lim| {
        let acked = Arc::new(AtomicU64::new(0));
        app.acked.lock().unwrap().insert(tab.clone(), acked.clone());
        (Arc::new(AtomicU64::new(0)), acked, lim)
    });
    for attempt in 0..2 {
        let emitted = Arc::new(AtomicBool::new(false));
        let (ev, em, q, th) = (on_event.clone(), emitted.clone(), sql.clone(), throttle.clone());
        let task = tokio::spawn(async move {
            let r = db
                .query(&q, max_rows, |e| {
                    em.store(true, Ordering::Relaxed);
                    let n = if let Event::Rows { rows, .. } = &e { rows.len() as u64 } else { 0 };
                    let alive = ev.send(e).is_ok();
                    if let (Some((sent, acked, lim)), true) = (&th, n > 0) {
                        let total = sent.fetch_add(n, Ordering::Relaxed) + n;
                        let mut waited = 0;
                        while alive && total.saturating_sub(acked.load(Ordering::Relaxed)) > *lim && waited < 600 {
                            std::thread::sleep(std::time::Duration::from_millis(50));
                            waited += 1;
                        }
                    }
                })
                .await;
            (db, r)
        });
        app.running.lock().unwrap().insert(tab.clone(), task.abort_handle());
        let out = task.await;
        app.running.lock().unwrap().remove(&tab);
        match out {
            Err(_) => return Err("cancelado".into()), // tarea abortada: la conexión se descarta
            Ok((d, Ok(Outcome::Complete))) => {
                app.conns.lock().await.insert(tab, d);
                return Ok(());
            }
            // tope de filas: la conexión quedó con datos sin leer, se descarta (la próxima consulta abre otra)
            Ok((_, Ok(Outcome::Truncated))) => return Ok(()),
            Ok((d, Err(e))) => {
                if matches!(e, Error::Server { .. }) {
                    app.conns.lock().await.insert(tab, d); // error de SQL: la conexión sigue sana
                } else if reused && !no_retry && attempt == 0 && !emitted.load(Ordering::Relaxed) {
                    // conexión inactiva cortada por la red: se reintenta una vez con una nueva, sin que el usuario lo note
                    db = fresh(&cfg, &init_db).await?;
                    reused = false;
                    continue;
                }
                return Err(s(e));
            }
        }
    }
    unreachable!("el segundo intento siempre retorna")
}

/// Carga masiva en UNA transacción (ver `Mssql::bulk_write`). Sin reintento silencioso con otra conexión: una escritura repetida podría duplicar filas; el reintento lo decide
/// quien llama leyendo el estado real del destino. `BULK_UNSUPPORTED` (antes de enviar nada) deja la conexión sana: quien llama usa INSERT.
#[tauri::command]
async fn bulk_write(
    tab: String,
    table: String,
    columns: Vec<String>,
    rows: Vec<Vec<serde_json::Value>>,
    init_db: Option<String>,
    profile: Option<String>,
    handle: AppHandle,
    app: State<'_, App>,
) -> Result<u64, String> {
    let profile = profile.or_else(|| app.tab_profile.lock().unwrap().get(&tab).cloned());
    let cfg = match profile.as_deref() {
        Some(id) => profile_cfg(&handle, app.inner(), id)?,
        None => app.cfg.lock().await.clone().ok_or("sin conexión")?,
    };
    let existing = app.conns.lock().await.remove(&tab);
    let mut db = match existing {
        Some(d) => d,
        None => fresh(&cfg, &init_db).await?,
    };
    let task = tokio::spawn(async move {
        let r = db.bulk_write(&table, &columns, &rows).await;
        (db, r)
    });
    app.running.lock().unwrap().insert(tab.clone(), task.abort_handle());
    let out = task.await;
    app.running.lock().unwrap().remove(&tab);
    match out {
        Err(_) => Err("cancelado".into()), // tarea abortada: la conexión se descarta
        Ok((d, r)) => {
            if matches!(r, Ok(_) | Err(Error::Server { .. }) | Err(Error::BulkUnsupported(_))) {
                app.conns.lock().await.insert(tab, d); // la conexión sigue sana
            }
            r.map_err(s)
        }
    }
}

#[tauri::command]
fn cancel(tab: String, app: State<'_, App>) {
    if let Some(a) = app.acked.lock().unwrap().get(&tab) {
        a.store(u64::MAX, Ordering::Relaxed); // suelta la espera de una lectura con freno (un hilo bloqueado no atiende el abort)
    }
    if let Some(h) = app.running.lock().unwrap().get(&tab) {
        h.abort();
    }
}

#[tauri::command]
async fn close_tab(tab: String, app: State<'_, App>) -> Result<(), String> {
    // también las conexiones de sus destinos en modo varios servidores ("pestaña::perfil::base")
    let sub = format!("{tab}::");
    app.tab_profile.lock().unwrap().remove(&tab);
    app.conns.lock().await.retain(|k, _| *k != tab && !k.starts_with(&sub));
    for (k, h) in app.running.lock().unwrap().iter() {
        if k.starts_with(&sub) {
            h.abort();
        }
    }
    Ok(())
}

/// Escribe un trozo de texto en un archivo elegido por el usuario (exportación por partes: la UI no arma un solo texto gigante).
/// `append = false` crea o trunca el archivo.
#[tauri::command]
async fn write_file(path: String, text: String, append: bool) -> Result<(), String> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(!append)
        .append(append)
        .truncate(!append)
        .open(&path)
        .map_err(s)?;
    f.write_all(text.as_bytes()).map_err(s)
}

/// Guarda un valor binario "0x…" como archivo: el hexadecimal viaja tal cual y se decodifica acá.
#[tauri::command]
async fn save_hex(path: String, hex: String) -> Result<(), String> {
    let digits = hex.strip_prefix("0x").ok_or("no es un valor binario")?;
    if !digits.is_ascii() || digits.len() % 2 != 0 {
        return Err("hexadecimal inválido".into());
    }
    let bytes = (0..digits.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&digits[i..i + 2], 16).map_err(|_| "hexadecimal inválido".to_string()))
        .collect::<Result<Vec<u8>, _>>()?;
    std::fs::write(&path, bytes).map_err(s)
}

// ---------- exportar una consulta a un archivo ----------

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ExportEvent {
    Progress { rows: u64 },
    Done { rows: u64 },
    Error { message: String },
    Cancelled,
}

/// Clave con la que `cancel` aborta la exportación en curso (hay una a la vez).
const EXPORT_KEY: &str = "__export";

/// Ejecuta `sql` en una conexión propia y escribe el primer result set en `path`, en streaming y sin tope de filas.
/// Todo el resultado (avance, fin, error o cancelación) llega por el canal; si no termina bien, el archivo incompleto se borra.
#[tauri::command]
async fn export_to_file(
    sql: String,
    path: String,
    format: sms_core::Format,
    init_db: Option<String>,
    profile: Option<String>, // perfil en el que ejecutar; sin él, la conexión activa
    on_event: Channel<ExportEvent>,
    handle: AppHandle,
    app: State<'_, App>,
) -> Result<(), String> {
    if app.running.lock().unwrap().contains_key(EXPORT_KEY) {
        return Err("ya hay una exportación en curso".into());
    }
    let cfg = match profile {
        Some(id) => profile_cfg(&handle, app.inner(), &id)?,
        None => app.cfg.lock().await.clone().ok_or("sin conexión")?,
    };
    let mut db = match fresh(&cfg, &init_db).await {
        Ok(d) => d,
        Err(e) => {
            let _ = on_event.send(ExportEvent::Error { message: e.clone() });
            return Ok(());
        }
    };
    let (ev, p) = (on_event.clone(), path.clone());
    let task = tokio::spawn(async move {
        sms_core::export_query(&mut db, &sql, std::path::Path::new(&p), format, |rows| {
            let _ = ev.send(ExportEvent::Progress { rows });
        })
        .await
    });
    app.running.lock().unwrap().insert(EXPORT_KEY.into(), task.abort_handle());
    let out = task.await;
    app.running.lock().unwrap().remove(EXPORT_KEY);
    let _ = on_event.send(match out {
        Ok(Ok(rows)) => ExportEvent::Done { rows },
        Ok(Err(e)) => {
            let _ = std::fs::remove_file(&path);
            ExportEvent::Error { message: s(e) }
        }
        Err(_) => {
            let _ = std::fs::remove_file(&path); // cancelada: el archivo a medias no sirve
            ExportEvent::Cancelled
        }
    });
    Ok(())
}

// ---------- archivos .sql y sesión ----------

/// Marca de un archivo para detectar cambios hechos fuera de la app: fecha de modificación (ms desde 1970) y tamaño.
#[derive(Serialize, Clone, Copy)]
struct Stamp {
    mtime: u64,
    size: u64,
}

fn stamp(path: &str) -> Option<Stamp> {
    let m = std::fs::metadata(path).ok()?;
    let mtime = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(Stamp { mtime, size: m.len() })
}

#[derive(Serialize)]
struct TextFile {
    text: String,
    encoding: String,
    stamp: Stamp,
}

#[derive(Serialize)]
struct Written {
    encoding: String,
    stamp: Stamp,
}

/// Marcas actuales de varios archivos (None = ya no existe): la UI las compara con las que guardó al leerlos.
#[tauri::command]
async fn file_stamps(paths: Vec<String>) -> Vec<Option<Stamp>> {
    paths.iter().map(|p| stamp(p)).collect()
}

/// Lee un archivo de texto detectando su codificación: BOM de UTF-8 o UTF-16 (SSMS suele guardar así), UTF-8 sin BOM
/// y, si no es UTF-8 válido, Windows-1252 (ANSI). La codificación se devuelve para guardar luego igual.
#[tauri::command]
async fn read_text_file(path: String) -> Result<TextFile, String> {
    use encoding_rs::{Encoding, UTF_16LE, UTF_8, WINDOWS_1252};
    let bytes = std::fs::read(&path).map_err(s)?;
    let stamp = stamp(&path).ok_or("no se pudo leer la fecha del archivo")?;
    if let Some((enc, n)) = Encoding::for_bom(&bytes) {
        let label = if enc == UTF_8 { "utf-8-bom" } else if enc == UTF_16LE { "utf-16le" } else { "utf-16be" };
        return Ok(TextFile { text: enc.decode_without_bom_handling(&bytes[n..]).0.into_owned(), encoding: label.into(), stamp });
    }
    Ok(match std::str::from_utf8(&bytes) {
        Ok(t) => TextFile { text: t.to_owned(), encoding: "utf-8".into(), stamp },
        Err(_) => TextFile { text: WINDOWS_1252.decode_without_bom_handling(&bytes).0.into_owned(), encoding: "windows-1252".into(), stamp },
    })
}

/// Guarda el texto con la codificación pedida y devuelve la que se usó: si Windows-1252 no puede representar algún
/// carácter, se pasa a UTF-8 con BOM en lugar de perder texto.
#[tauri::command]
async fn write_text_file(path: String, text: String, encoding: String) -> Result<Written, String> {
    fn utf8_bom(text: &str) -> Vec<u8> {
        let mut out = vec![0xEF, 0xBB, 0xBF];
        out.extend_from_slice(text.as_bytes());
        out
    }
    fn utf16(text: &str, le: bool) -> Vec<u8> {
        let mut out = if le { vec![0xFF, 0xFE] } else { vec![0xFE, 0xFF] };
        for u in text.encode_utf16() {
            out.extend(if le { u.to_le_bytes() } else { u.to_be_bytes() });
        }
        out
    }
    let (bytes, used) = match encoding.as_str() {
        "utf-8" => (text.clone().into_bytes(), "utf-8"),
        "utf-16le" => (utf16(&text, true), "utf-16le"),
        "utf-16be" => (utf16(&text, false), "utf-16be"),
        "windows-1252" => {
            let (b, _, had_errors) = encoding_rs::WINDOWS_1252.encode(&text);
            if had_errors { (utf8_bom(&text), "utf-8-bom") } else { (b.into_owned(), "windows-1252") }
        }
        _ => (utf8_bom(&text), "utf-8-bom"),
    };
    std::fs::write(&path, bytes).map_err(s)?;
    Ok(Written { encoding: used.into(), stamp: stamp(&path).ok_or("no se pudo leer la fecha del archivo")? })
}

fn data_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(s)?;
    std::fs::create_dir_all(&dir).map_err(s)?;
    Ok(dir.join(name))
}

/// Lee un JSON de la carpeta de datos de la app; None si todavía no existe.
fn load_json(app: &AppHandle, name: &str) -> Result<Option<String>, String> {
    match std::fs::read_to_string(data_path(app, name)?) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(s(e)),
    }
}

/// Escribe a un temporal y renombra: un corte a mitad de escritura no deja el archivo truncado.
fn save_json(app: &AppHandle, name: &str, json: String) -> Result<(), String> {
    let path = data_path(app, name)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(s)?;
    std::fs::rename(&tmp, &path).map_err(s)
}

/// Pestañas de la sesión anterior (JSON que arma la UI); None si todavía no hay.
#[tauri::command]
async fn session_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "session.json")
}

#[tauri::command]
async fn session_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "session.json", json)
}

/// Historial de consultas (JSON que arma la UI).
#[tauri::command]
async fn history_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "history.json")
}

#[tauri::command]
async fn history_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "history.json", json)
}

/// Historial de conversaciones del asistente (JSON que arma la UI).
#[tauri::command]
async fn assistant_history_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "assistant_history.json")
}

#[tauri::command]
async fn assistant_history_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "assistant_history.json", json)
}

/// Copia entre conexiones en curso o pendiente (JSON que arma la UI): permite retomarla tras un corte de red o al reabrir la app. Texto vacío = no hay.
#[tauri::command]
async fn copyjob_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "copyjob.json")
}

#[tauri::command]
async fn copyjob_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "copyjob.json", json)
}

/// Snippets propios (JSON que arma la UI).
#[tauri::command]
async fn snippets_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "snippets.json")
}

/// Variables binarias (nombre + ruta de un archivo; JSON que arma la UI).
#[tauri::command]
async fn binvars_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "binvars.json")
}

#[tauri::command]
async fn binvars_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "binvars.json", json)
}

/// Bloc de notas (JSON que arma la UI).
#[tauri::command]
async fn notes_load(app: AppHandle) -> Result<Option<String>, String> {
    load_json(&app, "notes.json")
}

#[tauri::command]
async fn notes_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "notes.json", json)
}

/// Contenido de un archivo como literal binario de T-SQL (`0x…`), para incrustarlo en un INSERT/UPDATE.
#[tauri::command]
async fn read_hex(path: String) -> Result<String, String> {
    use std::fmt::Write;
    let bytes = std::fs::read(&path).map_err(s)?;
    let mut out = String::with_capacity(2 + bytes.len() * 2);
    out.push_str("0x");
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    Ok(out)
}

#[tauri::command]
async fn snippets_save(app: AppHandle, json: String) -> Result<(), String> {
    save_json(&app, "snippets.json", json)
}

// ---------- abrir .sql desde el sistema ----------

/// Rutas de archivos entre los argumentos (doble clic en un .sql con la app asociada); ignora opciones y rutas que no existen.
fn files_in(args: impl Iterator<Item = String>) -> Vec<String> {
    args.filter(|a| !a.starts_with('-') && std::path::Path::new(a).is_file()).collect()
}

/// Archivos con los que se lanzó esta instancia.
#[tauri::command]
fn startup_files() -> Vec<String> {
    files_in(std::env::args().skip(1))
}

/// Registro de la app como opción para abrir archivos .sql, en HKCU (no pide administrador). Windows 10 y 11 no dejan que un
/// programa se ponga como predeterminado: queda en "Abrir con" y el usuario lo elige una vez con "Siempre".
#[cfg(windows)]
mod assoc {
    use std::{os::windows::process::CommandExt, process::Command};

    const PROG: &str = r"HKCU\Software\Classes\rust-sms.sql";
    const EXT: &str = r"HKCU\Software\Classes\.sql\OpenWithProgids";

    fn reg(args: &[&str]) -> Result<(), String> {
        let out = Command::new("reg").args(args).creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?; // sin ventana de consola
        if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
    }

    fn app_key() -> Result<String, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        Ok(format!(r"HKCU\Software\Classes\Applications\{}", exe.file_name().ok_or("sin nombre de ejecutable")?.to_string_lossy()))
    }

    pub fn registered() -> bool {
        reg(&["query", PROG]).is_ok()
    }

    pub fn register() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
        let open = format!("\"{exe}\" \"%1\"");
        let app = app_key()?;
        reg(&["add", PROG, "/ve", "/d", "Script SQL (rust-sms)", "/f"])?;
        reg(&["add", &format!(r"{PROG}\DefaultIcon"), "/ve", "/d", &format!("\"{exe}\",0"), "/f"])?;
        reg(&["add", &format!(r"{PROG}\shell\open\command"), "/ve", "/d", &open, "/f"])?;
        reg(&["add", EXT, "/v", "rust-sms.sql", "/t", "REG_NONE", "/f"])?;
        reg(&["add", &format!(r"{app}\shell\open\command"), "/ve", "/d", &open, "/f"])?;
        reg(&["add", &format!(r"{app}\SupportedTypes"), "/v", ".sql", "/t", "REG_SZ", "/d", "", "/f"])
    }

    pub fn remove() -> Result<(), String> {
        // cada clave por separado: si alguna no existe, las demás se borran igual
        let _ = reg(&["delete", EXT, "/v", "rust-sms.sql", "/f"]);
        let _ = reg(&["delete", &app_key()?, "/f"]);
        reg(&["delete", PROG, "/f"]).or_else(|e| if registered() { Err(e) } else { Ok(()) })
    }
}

/// "status", "register" o "remove"; devuelve si la app queda registrada para .sql.
#[tauri::command]
async fn file_association(action: String) -> Result<bool, String> {
    #[cfg(windows)]
    {
        match action.as_str() {
            "register" => assoc::register()?,
            "remove" => assoc::remove()?,
            _ => {}
        }
        Ok(assoc::registered())
    }
    #[cfg(not(windows))]
    {
        let _ = action;
        Err("solo disponible en Windows".into())
    }
}

// ---------- medición del arranque ----------

static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

/// La UI avisa cuando ya es usable. Con la variable SMS_PERF_LOG apuntando a un archivo, anota los ms desde que arrancó el proceso
/// (si no está definida no hace nada), para medir el arranque desde fuera.
#[tauri::command]
fn app_ready() {
    use std::io::Write;
    if let (Ok(p), Some(t)) = (std::env::var("SMS_PERF_LOG"), START.get()) {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
            let _ = writeln!(f, "ready_ms={}", t.elapsed().as_millis());
        }
    }
}

fn main() {
    let _ = START.set(std::time::Instant::now());
    tauri::Builder::default()
        // una sola instancia: abrir un .sql con la app ya abierta lo manda a la ventana existente
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let _ = app.emit("open-files", files_in(args.into_iter().skip(1)));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(App::default())
        .manage(assistant::Assistant::default())
        .invoke_handler(tauri::generate_handler![
            list_profiles, save_profile, add_group, rename_group, delete_profile, connect_profile, test_connection, unlock_profile, disconnect, set_tab_profile, execute, ack_rows, bulk_write, cancel, close_tab, write_file, save_hex,
            read_text_file, write_text_file, file_stamps, session_load, session_save, history_load, history_save, snippets_load, snippets_save, binvars_load, binvars_save, notes_load, notes_save, read_hex, startup_files, file_association, export_to_file, app_ready,
            assistant::assistant_run, assistant::assistant_cancel, assistant::assistant_tool_result, assistant::assistant_check,
            assistant_history_load, assistant_history_save, copyjob_load, copyjob_save
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar la app");
}

fn yes() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(f)
    }

    /// Escribe y vuelve a leer con cada codificación: el texto y la codificación detectada deben coincidir.
    #[test]
    fn codificaciones_de_archivos_sql() {
        let dir = std::env::temp_dir().join("sms-test-encodings");
        std::fs::create_dir_all(&dir).unwrap();
        let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
        let text = "SELECT 'Ñandú – café'\r\nGO\r\n";

        for enc in ["utf-8-bom", "utf-8", "utf-16le", "utf-16be"] {
            let path = p(enc);
            assert_eq!(run(write_text_file(path.clone(), text.into(), enc.into())).unwrap().encoding, enc);
            let r = run(read_text_file(path)).unwrap();
            assert_eq!((r.text.as_str(), r.encoding.as_str()), (text, enc), "{enc}");
        }

        // ANSI: un archivo de SSMS en Windows-1252 se lee bien y se guarda igual
        let ansi = p("ansi");
        std::fs::write(&ansi, [b'S', 0xE9, b'!']).unwrap(); // "Sé!"
        let r = run(read_text_file(ansi.clone())).unwrap();
        assert_eq!((r.text.as_str(), r.encoding.as_str()), ("Sé!", "windows-1252"));
        assert_eq!(run(write_text_file(ansi.clone(), "Sé!".into(), "windows-1252".into())).unwrap().encoding, "windows-1252");
        assert_eq!(std::fs::read(&ansi).unwrap(), [b'S', 0xE9, b'!']);

        // un carácter que Windows-1252 no tiene: se pasa a UTF-8 con BOM en vez de perderlo
        assert_eq!(run(write_text_file(ansi.clone(), "Ñ → ✓".into(), "windows-1252".into())).unwrap().encoding, "utf-8-bom");
        assert_eq!(run(read_text_file(ansi)).unwrap().text, "Ñ → ✓");
        std::fs::remove_dir_all(dir).ok();
    }
}

#[cfg(test)]
mod tests_archivos {
    use super::*;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(f)
    }

    /// La marca de un archivo coincide con la que devolvió al leerlo o guardarlo y cambia cuando alguien más lo modifica.
    #[test]
    fn marcas_detectan_cambios_externos() {
        let dir = std::env::temp_dir().join("sms-test-stamps");
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("a.sql").to_string_lossy().into_owned();
        let gone = dir.join("no-existe.sql").to_string_lossy().into_owned();

        let w = run(write_text_file(p.clone(), "SELECT 1".into(), "utf-8".into())).unwrap();
        let r = run(read_text_file(p.clone())).unwrap();
        let now = run(file_stamps(vec![p.clone(), gone])).into_iter().collect::<Vec<_>>();
        assert_eq!((w.stamp.mtime, w.stamp.size), (r.stamp.mtime, r.stamp.size));
        assert_eq!(now[0].map(|s| (s.mtime, s.size)), Some((r.stamp.mtime, r.stamp.size)));
        assert!(now[1].is_none(), "un archivo que no existe no tiene marca");

        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&p, "SELECT 1; SELECT 2").unwrap(); // otro programa lo edita
        let after = run(file_stamps(vec![p])).remove(0).unwrap();
        assert_ne!((after.mtime, after.size), (r.stamp.mtime, r.stamp.size));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rutas_de_la_linea_de_comandos() {
        let dir = std::env::temp_dir().join("sms-test-args");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("x.sql");
        std::fs::write(&f, "").unwrap();
        let args = ["--flag".to_string(), f.to_string_lossy().into_owned(), "no-existe.sql".to_string()];
        assert_eq!(files_in(args.into_iter()), vec![f.to_string_lossy().into_owned()]);
        std::fs::remove_dir_all(dir).ok();
    }

    /// Toca el registro de Windows (HKCU): se ejecuta a mano con `cargo test -- --ignored` y no deja nada registrado.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn asociacion_de_archivos_sql() {
        let antes = assoc::registered();
        assoc::register().unwrap();
        assert!(assoc::registered());
        // el comando de apertura debe quedar como: "ruta\app.exe" "%1"
        let q = std::process::Command::new("reg").args(["query", r"HKCU\Software\Classes\rust-sms.sql\shell\open\command"]).output().unwrap();
        let out = String::from_utf8_lossy(&q.stdout).into_owned();
        assert!(out.contains(r#"" "%1""#), "{out}");
        assoc::remove().unwrap();
        assert!(!assoc::registered());
        if antes {
            assoc::register().unwrap(); // lo dejó como estaba
        }
    }
}
