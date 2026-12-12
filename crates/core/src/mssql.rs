use crate::{ConnConfig, Driver, Error, Event, Outcome, Result, Value};
use futures_util::TryStreamExt;
use std::time::{Duration, Instant};
use tiberius::{AuthMethod, Client, ColumnData, Config, QueryItem, SqlBrowser, TokenRow};
use tokio::net::TcpStream;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

pub struct Mssql(Client<Compat<TcpStream>>);

impl Mssql {
    /// Inserta `rows` (un valor JSON por columna de `columns`) en `table` con la carga masiva de TDS, en UNA transacción: entran todas o ninguna. Conserva los
    /// valores IDENTITY. `Error::BulkUnsupported` (antes de enviar nada) si algún tipo o valor no se sabe convertir: quien llama usa el INSERT de siempre.
    pub async fn bulk_write(&mut self, table: &str, columns: &[String], rows: &[Vec<serde_json::Value>]) -> Result<u64> {
        let meta = self.0.bulk_columns(table, true).await.map_err(conv)?;
        let names: Vec<String> = meta.iter().map(|c| c.col_name.to_string()).collect();
        let pos = crate::bulk::map_columns(&names, columns)?;
        let mut out: Vec<TokenRow<'static>> = Vec::with_capacity(rows.len());
        for r in rows {
            let mut tr = TokenRow::with_capacity(meta.len());
            for (c, &j) in meta.iter().zip(&pos) {
                tr.push(crate::bulk::to_column(&c.base.ty, r.get(j))?);
            }
            out.push(tr);
        }
        self.0.simple_query("BEGIN TRAN").await.map_err(conv)?.into_results().await.map_err(conv)?;
        let sent = async {
            let mut req = self.0.bulk_start(table, meta).await?;
            for row in out {
                req.send(row).await?;
            }
            req.finalize().await
        }
        .await;
        match sent {
            Ok(done) => {
                self.0.simple_query("COMMIT TRAN").await.map_err(conv)?.into_results().await.map_err(conv)?;
                Ok(done.total())
            }
            // un valor que no cabe o no se puede codificar es de datos, no de red; la conexión no sirve tras cortar el flujo a medias (se descarta y el servidor revierte)
            Err(tiberius::error::Error::BulkInput(msg)) => Err(Error::BulkAborted(msg.to_string())),
            Err(tiberius::error::Error::Encoding(msg)) => Err(Error::BulkAborted(msg.to_string())),
            Err(e) => {
                // si la conexión sigue viva, deshace lo enviado (si no, el servidor lo revierte al cerrarse)
                if let Ok(s) = self.0.simple_query("IF @@TRANCOUNT > 0 ROLLBACK TRAN").await {
                    let _ = s.into_results().await;
                }
                Err(conv(e))
            }
        }
    }
}

impl Driver for Mssql {
    async fn connect(cfg: &ConnConfig) -> Result<Self> {
        let mut c = Config::new();
        // "servidor\instancia": instancia con nombre; el puerto lo da el servicio SQL Browser (UDP 1434) y el configurado se ignora
        let (host, instance) = split_instance(&cfg.host);
        c.host(host);
        match instance {
            Some(i) => c.instance_name(i),
            None => c.port(cfg.port),
        }
        c.authentication(AuthMethod::sql_server(&cfg.user, &cfg.password));
        if let Some(db) = &cfg.database {
            c.database(db);
        }
        if cfg.trust_cert {
            c.trust_cert();
        }
        if !cfg.encrypt {
            // NotSupported: ni siquiera el login va por TLS; el servidor lo acepta si no tiene "Force Encryption"
            c.encryption(tiberius::EncryptionLevel::NotSupported);
        }
        // sin timeout, un host inalcanzable bloquea ~20 s en Windows
        let connect = async {
            match instance {
                Some(i) => TcpStream::connect_named(&c).await.map_err(|e| {
                    let why = match e {
                        tiberius::error::Error::Io { message, .. } => message,
                        other => other.to_string(),
                    };
                    std::io::Error::other(format!("No se pudo resolver la instancia «{i}» en «{host}» con SQL Browser (UDP 1434): {why}. Revisa que el servicio SQL Server Browser esté en ejecución y que el nombre de la instancia sea correcto; si no, usa servidor y puerto."))
                }),
                None => TcpStream::connect(c.get_addr()).await,
            }
        };
        let tcp = tokio::time::timeout(CONNECT_TIMEOUT, connect)
            .await
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "tiempo de conexión agotado"))??;
        tcp.set_nodelay(true)?;
        // keepalive: evita que firewalls/NAT corten conexiones de pestañas inactivas
        let ka = socket2::TcpKeepalive::new().with_time(Duration::from_secs(60)).with_interval(Duration::from_secs(20));
        socket2::SockRef::from(&tcp).set_tcp_keepalive(&ka)?;
        let login = Client::connect(c, tcp.compat_write());
        let client = tokio::time::timeout(CONNECT_TIMEOUT, login)
            .await
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "tiempo de autenticación agotado"))?
            .map_err(conv)?;
        Ok(Self(client))
    }

    async fn query<F: FnMut(Event) + Send>(&mut self, sql: &str, max_rows: usize, mut on: F) -> Result<Outcome> {
        // GO no es T-SQL sino separador de lotes de las herramientas cliente: el servidor da el error 102
        let batches = split_go(sql);
        if batches.len() <= 1 {
            return self.query_batch(sql, 0, max_rows, &mut on).await;
        }
        for (b, off) in &batches {
            if self.query_batch(b, *off, max_rows, &mut on).await? == Outcome::Truncated {
                return Ok(Outcome::Truncated);
            }
        }
        Ok(Outcome::Complete)
    }
}

/// Parte el script en lotes en cada línea que sea solo `GO [n]` (fuera de cadenas, comentarios de bloque e identificadores). `GO n` repite n veces.
/// Cada lote lleva cuántas líneas hay antes de él: el servidor numera las líneas desde 1 dentro del lote.
fn split_go(sql: &str) -> Vec<(String, u32)> {
    let (mut out, mut cur, mut seen, mut start) = (Vec::new(), String::new(), 0u32, 0u32);
    let (mut block, mut quote, mut bracket) = (0usize, false, false);
    for line in sql.split_inclusive('\n') {
        seen += 1;
        if block == 0 && !quote && !bracket {
            let mut w = line.trim().split_whitespace();
            if w.next().is_some_and(|g| g.eq_ignore_ascii_case("go")) {
                let rest: Vec<&str> = w.collect();
                let n = match rest.as_slice() {
                    [] => Some(1),
                    [n] if n.chars().all(|c| c.is_ascii_digit()) => n.parse::<usize>().ok(),
                    [c, ..] if c.starts_with("--") => Some(1),
                    _ => None,
                };
                if let Some(n) = n {
                    if !cur.trim().is_empty() {
                        for _ in 0..n.max(1) {
                            out.push((cur.clone(), start));
                        }
                    }
                    cur.clear();
                    start = seen;
                    continue;
                }
            }
        }
        let c: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < c.len() {
            let (x, y) = (c[i], c.get(i + 1).copied());
            if block > 0 {
                if x == '*' && y == Some('/') { block -= 1; i += 1 } else if x == '/' && y == Some('*') { block += 1; i += 1 }
            } else if quote {
                if x == '\'' { quote = false } // '' se cierra y reabre
            } else if bracket {
                if x == ']' { bracket = false } // ]] igual
            } else if x == '-' && y == Some('-') {
                break
            } else if x == '/' && y == Some('*') {
                block = 1; i += 1
            } else if x == '\'' {
                quote = true
            } else if x == '[' {
                bracket = true
            }
            i += 1;
        }
        cur.push_str(line);
    }
    if !cur.trim().is_empty() {
        out.push((cur, start));
    }
    out
}

impl Mssql {
    async fn query_batch(&mut self, sql: &str, line_off: u32, max_rows: usize, mut on: &mut (impl FnMut(Event) + Send)) -> Result<Outcome> {
        let mut stream = self.0.simple_query(sql).await.map_err(conv)?;
        let (mut set, mut buf, mut last, mut total) = (0, Vec::new(), Instant::now(), 0usize);
        let result = loop {
            let item = match stream.try_next().await {
                Ok(Some(i)) => i,
                Ok(None) => break Ok(Outcome::Complete),
                Err(e) => break Err(match conv(e) { Error::Server { number, class, line, message } => Error::Server { number, class, line: line + line_off, message }, o => o }),
            };
            match item {
                QueryItem::Metadata(m) => {
                    flush(&mut on, set, &mut buf);
                    set = m.result_index();
                    on(Event::Columns { set, columns: m.columns().iter().map(|c| c.name().to_string()).collect(), types: m.columns().iter().map(|c| kind(c.column_type())).collect() });
                }
                QueryItem::Row(_) if max_rows > 0 && total >= max_rows => {
                    // tope alcanzado: se corta la lectura; la conexión queda con datos sin leer y el llamador debe descartarla
                    flush(&mut on, set, &mut buf);
                    on(Event::Truncated { max: max_rows });
                    break Ok(Outcome::Truncated);
                }
                QueryItem::Row(r) => {
                    total += 1;
                    buf.push(r.into_iter().map(value).collect());
                    // lotes por tamaño o por tiempo, para que consultas lentas también muestren avance
                    if buf.len() >= BATCH || last.elapsed() >= Duration::from_millis(100) {
                        flush(&mut on, set, &mut buf);
                        last = Instant::now();
                    }
                }
                QueryItem::Info { message: text, number, class, line, .. } => {
                    flush(&mut on, set, &mut buf);
                    on(Event::Message { text, number, class, line: line + line_off });
                }
                QueryItem::Done(count) => {
                    flush(&mut on, set, &mut buf);
                    on(Event::Affected { count });
                }
            }
        };
        flush(&mut on, set, &mut buf); // lo ya leído se entrega aunque luego venga un error
        result
    }
}

const BATCH: usize = 1000;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

fn flush(on: &mut impl FnMut(Event), set: usize, buf: &mut Vec<Vec<Value>>) {
    if !buf.is_empty() {
        on(Event::Rows { set, rows: std::mem::take(buf) });
    }
}

fn conv(e: tiberius::error::Error) -> Error {
    match e {
        tiberius::error::Error::Server(t) => Error::Server { number: t.code(), class: t.class(), line: t.line(), message: t.message().to_string() },
        e => Error::Tds(e),
    }
}

fn value(d: ColumnData<'static>) -> Value {
    use ColumnData::*;
    use tiberius::{time::chrono::{DateTime, FixedOffset, NaiveDate, NaiveDateTime, NaiveTime}, FromSql};
    let text = |s: Option<std::string::String>| s.map_or(Value::Null, Value::Text);
    match &d {
        DateTime(_) | SmallDateTime(_) => {
            return text(NaiveDateTime::from_sql(&d).ok().flatten().map(|x| x.format("%Y-%m-%d %H:%M:%S%.3f").to_string()))
        }
        DateTime2(_) => {
            return text(NaiveDateTime::from_sql(&d).ok().flatten().map(|x| x.format("%Y-%m-%d %H:%M:%S%.f").to_string()))
        }
        Date(_) => return text(NaiveDate::from_sql(&d).ok().flatten().map(|x| x.format("%Y-%m-%d").to_string())),
        Time(_) => return text(NaiveTime::from_sql(&d).ok().flatten().map(|x| x.format("%H:%M:%S%.f").to_string())),
        DateTimeOffset(_) => {
            return text(DateTime::<FixedOffset>::from_sql(&d).ok().flatten().map(|x| x.format("%Y-%m-%d %H:%M:%S%.f %:z").to_string()))
        }
        _ => {}
    }
    match d {
        // Numeric imprime "123.0" con escala 0; se muestra como entero
        Numeric(v) => text(v.map(|n| {
            let s = n.to_string();
            if n.scale() == 0 { s.trim_end_matches(".0").to_string() } else { s }
        })),
        Guid(v) => text(v.map(|x| x.to_string())),
        Xml(v) => text(v.map(|x| x.to_string())),
        U8(v) => v.map_or(Value::Null, |x| Value::Int(x.into())),
        I16(v) => v.map_or(Value::Null, |x| Value::Int(x.into())),
        I32(v) => v.map_or(Value::Null, |x| Value::Int(x.into())),
        I64(v) => v.map_or(Value::Null, Value::Int),
        F32(v) => v.map_or(Value::Null, |x| Value::Float(x.into())),
        F64(v) => v.map_or(Value::Null, Value::Float),
        Bit(v) => v.map_or(Value::Null, Value::Bool),
        String(v) => v.map_or(Value::Null, |x| Value::Text(x.into_owned())),
        Binary(v) => v.map_or(Value::Null, |x| Value::Bytes(x.into_owned())),
        // ponytail: decimal/fechas/guid/xml llegan como texto; tipar si la grilla debe ordenar numéricamente.
        #[allow(unreachable_patterns)]
        other => Value::Text(format!("{other:?}")),
    }
}

/// Categoría gruesa del tipo TDS: alcanza para generar código y literales SQL. `intn` = entero con NULL (el tamaño no viaja).
fn kind(t: tiberius::ColumnType) -> &'static str {
    use tiberius::ColumnType::*;
    match t {
        Bit | Bitn => "bool",
        Int1 | Int2 | Int4 => "int",
        Int8 => "bigint",
        Intn => "intn",
        Float4 | Float8 | Floatn => "float",
        Money | Money4 => "money",
        Decimaln | Numericn => "decimal",
        Datetime | Datetime4 | Datetimen | Datetime2 => "datetime",
        Daten => "date",
        Timen => "time",
        DatetimeOffsetn => "datetimeoffset",
        Guid => "guid",
        BigVarBin | BigBinary | Image | Udt => "binary",
        Xml => "xml",
        _ => "string",
    }
}

/// "localhost\SQLEXPRESS" → ("localhost", Some("SQLEXPRESS")); "." y "(local)" son el equipo local, como en SSMS.
pub fn split_instance(server: &str) -> (&str, Option<&str>) {
    let (host, inst) = match server.split_once('\\') {
        Some((h, i)) if !i.trim().is_empty() => (h.trim(), Some(i.trim())),
        _ => (server.trim(), None),
    };
    let host = if host == "." || host.eq_ignore_ascii_case("(local)") { "localhost" } else { host };
    (host, inst)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Los decimales negativos salían como «-123.-45» y «0.-50» (el signo se formateaba en la parte entera y en la decimal).
    #[test]
    fn decimales_negativos() {
        let n = |v: i128, s: u8| match value(ColumnData::Numeric(Some(tiberius::numeric::Numeric::new_with_scale(v, s)))) {
            Value::Text(t) => t,
            o => panic!("{o:?}"),
        };
        assert_eq!(n(12345, 2), "123.45");
        assert_eq!(n(-12345, 2), "-123.45");
        assert_eq!(n(-50, 2), "-0.50");
        assert_eq!(n(5, 3), "0.005");
        assert_eq!(n(-5, 0), "-5");
        assert_eq!(n(0, 2), "0.00");
        assert_eq!(n(-1, 4), "-0.0001");
    }

    #[test]
    fn go_separa_lotes_fuera_de_cadenas_y_comentarios() {
        let r = super::split_go("SELECT 1;
GO
SELECT '
GO
';
/*
GO
*/
go 2
SELECT 3");
        assert_eq!(r.len(), 4);
        assert!(r[1].0.contains("GO
'"));
        assert_eq!(r[1], r[2]);
        assert_eq!(r[3], ("SELECT 3".to_string(), 9)); // 9 líneas antes: el error "línea 1" de ese lote es la 10 del script
    }

    use super::split_instance;

    #[test]
    fn instancia_con_nombre() {
        assert_eq!(split_instance("localhost\\SQLEXPRESS"), ("localhost", Some("SQLEXPRESS")));
        assert_eq!(split_instance(".\\SQL2022"), ("localhost", Some("SQL2022")));
        assert_eq!(split_instance("(local)\\X"), ("localhost", Some("X")));
        assert_eq!(split_instance("10.0.0.5"), ("10.0.0.5", None));
        assert_eq!(split_instance("srv\\"), ("srv\\", None)); // sin nombre de instancia: se deja tal cual
    }
}
