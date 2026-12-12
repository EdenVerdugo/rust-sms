//! Núcleo sin UI: trait `Driver` por motor + tipos comunes.
mod bulk;
mod export;
mod mssql;
pub use export::{export_query, Format};
pub use mssql::Mssql;
use std::future::Future;

#[derive(Debug, Clone, serde::Deserialize)]
pub struct ConnConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: Option<String>,
    pub trust_cert: bool,
    /// false = sin TLS (servidores antiguos como SQL Server 2008, que solo hablan TLS 1.0). La contraseña viaja apenas ofuscada.
    #[serde(default = "yes")]
    pub encrypt: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(untagged)]
pub enum Value {
    Null,
    Bool(bool),
    Int(#[serde(serialize_with = "int_json")] i64),
    Float(f64),
    Text(String),
    Bytes(#[serde(serialize_with = "hex_json")] Vec<u8>),
}

/// Binarios como "0x…" (un arreglo JSON de números pesa ~4 veces más).
fn hex_json<S: serde::Serializer>(b: &[u8], s: S) -> std::result::Result<S::Ok, S::Error> {
    use std::fmt::Write;
    let mut out = String::with_capacity(2 + b.len() * 2);
    out.push_str("0x");
    for x in b {
        let _ = write!(out, "{x:02x}");
    }
    s.serialize_str(&out)
}

/// JS solo representa enteros exactos hasta 2^53: los mayores viajan como texto para no perder dígitos.
fn int_json<S: serde::Serializer>(v: &i64, s: S) -> std::result::Result<S::Ok, S::Error> {
    if v.unsigned_abs() <= (1 << 53) {
        s.serialize_i64(*v)
    } else {
        s.serialize_str(&v.to_string())
    }
}

#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct ResultSet {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

/// Lo que emite una consulta mientras corre (se serializa tal cual hacia la UI).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    /// Empieza un result set; llega aunque no tenga filas.
    /// `types`: categoría de cada columna (bool, int, intn, bigint, float, money, decimal, datetime, date, time, datetimeoffset, guid, binary, xml, string).
    Columns { set: usize, columns: Vec<String>, types: Vec<&'static str> },
    /// Lote de filas del result set `set`.
    Rows { set: usize, rows: Vec<Vec<Value>> },
    /// PRINT o mensaje informativo del servidor.
    Message { text: String, number: u32, class: u8, line: u32 },
    /// Filas afectadas por una sentencia.
    Affected { count: u64 },
    /// Se alcanzó el tope de filas y se dejó de leer.
    Truncated { max: usize },
    /// Fin del flujo; lo emite la capa de comandos, no el driver.
    End,
}

/// Cómo terminó una consulta sin error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Complete,
    /// Se cortó por el tope de filas: la conexión quedó con datos sin leer y debe descartarse.
    Truncated,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Msg {number}, nivel {class}, línea {line}: {message}")]
    Server { number: u32, class: u8, line: u32, message: String },
    #[error(transparent)]
    Tds(tiberius::error::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    /// La carga masiva no sabe escribir esto (tipo o valor): se detecta antes de enviar nada, quien llama usa INSERT. La UI busca este prefijo.
    #[error("BULK_UNSUPPORTED: {0}")]
    BulkUnsupported(String),
    /// Como `BulkUnsupported`, pero el error llegó con la carga masiva ya empezada (p. ej. un valor que no cabe en la columna): la conexión queda inservible y se descarta,
    /// el servidor revierte la transacción abierta. Es un error de datos, no de red: no debe reintentarse.
    #[error("BULK_UNSUPPORTED: {0}")]
    BulkAborted(String),
}
pub type Result<T> = std::result::Result<T, Error>;

/// Un motor = una implementación. Multi-motor: añadir Postgres/MySQL aquí sin tocar la UI.
pub trait Driver: Sized + Send {
    fn connect(cfg: &ConnConfig) -> impl Future<Output = Result<Self>> + Send;

    /// Ejecuta y emite eventos conforme llegan (filas en lotes). Un error del servidor llega al final, tras los eventos previos.
    /// `max_rows` limita las filas leídas en total (0 = sin límite).
    fn query<F: FnMut(Event) + Send>(&mut self, sql: &str, max_rows: usize, on: F) -> impl Future<Output = Result<Outcome>> + Send;

    /// Variante que junta todo en memoria (pruebas, CLI y consultas internas pequeñas).
    fn query_all(&mut self, sql: &str) -> impl Future<Output = Result<Vec<ResultSet>>> + Send {
        async move {
            let mut out: Vec<ResultSet> = vec![];
            self.query(sql, 0, |e| match e {
                Event::Columns { columns, .. } => out.push(ResultSet { columns, rows: vec![] }),
                Event::Rows { set, rows } => out[set].rows.extend(rows),
                _ => {}
            })
            .await?;
            Ok(out)
        }
    }
}

fn yes() -> bool {
    true
}
