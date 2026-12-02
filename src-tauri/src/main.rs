#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde::{Deserialize, Serialize};
use sms_core::{ConnConfig, Driver, Error, Event, Mssql, Outcome};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex as StdMutex,
    },
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tokio::{sync::Mutex, task::AbortHandle};

/// Una conexión por pestaña (conserva USE/transacciones). Cancelar = abortar la tarea y soltar la conexión.
#[derive(Default)]
struct App {
    cfg: Mutex<Option<ConnConfig>>,
    conns: Mutex<HashMap<String, Mssql>>,
    running: StdMutex<HashMap<String, AbortHandle>>,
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
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    last: Option<String>,
    profiles: Vec<Profile>,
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
        None => return Err("PASSWORD_REQUIRED".into()),
    };
    let cfg = ConnConfig { host: p.host, port: p.port, user: p.user, password, database: p.database, trust_cert: p.trust_cert, encrypt: p.encrypt };
    Mssql::connect(&cfg).await.map_err(s)?; // prueba de conexión
    *state.cfg.lock().await = Some(cfg);
    state.conns.lock().await.clear();
    st.last = Some(id);
    save(&app, &st)
}

#[tauri::command]
async fn disconnect(state: State<'_, App>) -> Result<(), String> {
    for h in state.running.lock().unwrap().values() {
        h.abort();
    }
    *state.cfg.lock().await = None;
    state.conns.lock().await.clear();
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
    on_event: Channel<Event>,
    app: State<'_, App>,
) -> Result<(), String> {
    let r = exec(tab, sql, max_rows, init_db, on_event.clone(), app.inner()).await;
    let _ = on_event.send(Event::End);
    r
}

/// Conexión nueva ya posicionada en la base que la pestaña tenía (`init_db`).
async fn fresh(cfg: &ConnConfig, init_db: &Option<String>) -> Result<Mssql, String> {
    let mut db = Mssql::connect(cfg).await.map_err(s)?;
    if let Some(d) = init_db.as_deref().filter(|d| !d.is_empty()) {
        db.query_all(&format!("USE [{}]", d.replace(']', "]]"))).await.map_err(s)?;
    }
    Ok(db)
}

async fn exec(tab: String, sql: String, max_rows: usize, init_db: Option<String>, on_event: Channel<Event>, app: &App) -> Result<(), String> {
    let cfg = app.cfg.lock().await.clone().ok_or("sin conexión")?;
    let existing = app.conns.lock().await.remove(&tab);
    let mut reused = existing.is_some();
    let mut db = match existing {
        Some(d) => d,
        None => fresh(&cfg, &init_db).await?,
    };
    for attempt in 0..2 {
        let emitted = Arc::new(AtomicBool::new(false));
        let (ev, em, q) = (on_event.clone(), emitted.clone(), sql.clone());
        let task = tokio::spawn(async move {
            let r = db
                .query(&q, max_rows, |e| {
                    em.store(true, Ordering::Relaxed);
                    let _ = ev.send(e);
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
                } else if reused && attempt == 0 && !emitted.load(Ordering::Relaxed) {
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

#[tauri::command]
fn cancel(tab: String, app: State<'_, App>) {
    if let Some(h) = app.running.lock().unwrap().get(&tab) {
        h.abort();
    }
}

#[tauri::command]
async fn close_tab(tab: String, app: State<'_, App>) -> Result<(), String> {
    app.conns.lock().await.remove(&tab);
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

// ---------- archivos .sql y sesión ----------

#[derive(Serialize)]
struct TextFile {
    text: String,
    encoding: String,
}

/// Lee un archivo de texto detectando su codificación: BOM de UTF-8 o UTF-16 (SSMS suele guardar así), UTF-8 sin BOM
/// y, si no es UTF-8 válido, Windows-1252 (ANSI). La codificación se devuelve para guardar luego igual.
#[tauri::command]
async fn read_text_file(path: String) -> Result<TextFile, String> {
    use encoding_rs::{Encoding, UTF_16LE, UTF_8, WINDOWS_1252};
    let bytes = std::fs::read(&path).map_err(s)?;
    if let Some((enc, n)) = Encoding::for_bom(&bytes) {
        let label = if enc == UTF_8 { "utf-8-bom" } else if enc == UTF_16LE { "utf-16le" } else { "utf-16be" };
        return Ok(TextFile { text: enc.decode_without_bom_handling(&bytes[n..]).0.into_owned(), encoding: label.into() });
    }
    Ok(match std::str::from_utf8(&bytes) {
        Ok(t) => TextFile { text: t.to_owned(), encoding: "utf-8".into() },
        Err(_) => TextFile { text: WINDOWS_1252.decode_without_bom_handling(&bytes).0.into_owned(), encoding: "windows-1252".into() },
    })
}

/// Guarda el texto con la codificación pedida y devuelve la que se usó: si Windows-1252 no puede representar algún
/// carácter, se pasa a UTF-8 con BOM en lugar de perder texto.
#[tauri::command]
async fn write_text_file(path: String, text: String, encoding: String) -> Result<String, String> {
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
    Ok(used.into())
}

fn session_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(s)?;
    std::fs::create_dir_all(&dir).map_err(s)?;
    Ok(dir.join("session.json"))
}

/// Pestañas de la sesión anterior (JSON que arma la UI); None si todavía no hay.
#[tauri::command]
async fn session_load(app: AppHandle) -> Result<Option<String>, String> {
    match std::fs::read_to_string(session_path(&app)?) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(s(e)),
    }
}

/// Escribe a un temporal y renombra: un corte a mitad de escritura no deja la sesión truncada.
#[tauri::command]
async fn session_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = session_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(s)?;
    std::fs::rename(&tmp, &path).map_err(s)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            list_profiles, save_profile, delete_profile, connect_profile, disconnect, execute, cancel, close_tab, write_file, save_hex,
            read_text_file, write_text_file, session_load, session_save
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
            assert_eq!(run(write_text_file(path.clone(), text.into(), enc.into())).unwrap(), enc);
            let r = run(read_text_file(path)).unwrap();
            assert_eq!((r.text.as_str(), r.encoding.as_str()), (text, enc), "{enc}");
        }

        // ANSI: un archivo de SSMS en Windows-1252 se lee bien y se guarda igual
        let ansi = p("ansi");
        std::fs::write(&ansi, [b'S', 0xE9, b'!']).unwrap(); // "Sé!"
        let r = run(read_text_file(ansi.clone())).unwrap();
        assert_eq!((r.text.as_str(), r.encoding.as_str()), ("Sé!", "windows-1252"));
        assert_eq!(run(write_text_file(ansi.clone(), "Sé!".into(), "windows-1252".into())).unwrap(), "windows-1252");
        assert_eq!(std::fs::read(&ansi).unwrap(), [b'S', 0xE9, b'!']);

        // un carácter que Windows-1252 no tiene: se pasa a UTF-8 con BOM en vez de perderlo
        assert_eq!(run(write_text_file(ansi.clone(), "Ñ → ✓".into(), "windows-1252".into())).unwrap(), "utf-8-bom");
        assert_eq!(run(read_text_file(ansi)).unwrap().text, "Ñ → ✓");
        std::fs::remove_dir_all(dir).ok();
    }
}
