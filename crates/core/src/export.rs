//! Exportar el resultado de una consulta directo a un archivo (CSV o JSON), leyendo en streaming y sin pasar por la UI:
//! no hay tope de filas ni se carga el resultado en memoria.
use crate::{Driver, Error, Event, Result, Value};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Csv,
    Json,
}

/// CSV: comillas solo cuando hace falta; NULL queda vacío y los bit como 1/0.
fn csv_cell(v: &Value) -> String {
    let s = match v {
        Value::Null => return String::new(),
        Value::Bool(b) => return (*b as u8).to_string(),
        Value::Int(n) => return n.to_string(),
        Value::Float(f) => return f.to_string(),
        Value::Text(t) => t.clone(),
        Value::Bytes(b) => return format!("0x{}", b.iter().map(|x| format!("{x:02x}")).collect::<String>()),
    };
    if s.contains([',', '"', '\r', '\n']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s }
}

fn csv_line<'a>(cells: impl Iterator<Item = &'a str>) -> String {
    let mut line = cells.map(|c| if c.contains([',', '"', '\r', '\n']) { format!("\"{}\"", c.replace('"', "\"\"")) } else { c.to_string() }).collect::<Vec<_>>().join(",");
    line.push_str("\r\n");
    line
}

/// Nombres de columna únicos y sin vacíos para las claves del JSON (`a`, `a_1`, `col2`).
fn json_keys(columns: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashMap::<String, usize>::new();
    columns
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let base = if c.is_empty() { format!("col{}", i + 1) } else { c.clone() };
            let n = seen.entry(base.clone()).or_insert(0);
            *n += 1;
            if *n > 1 { format!("{base}_{}", *n - 1) } else { base }
        })
        .collect()
}

/// Ejecuta `sql` y escribe en `path` el primer result set. `progress` recibe el total de filas escritas, como mucho unas 5 veces por segundo.
/// Devuelve las filas escritas. Si algo falla, el archivo queda incompleto: quien llama decide si lo borra.
pub async fn export_query<D: Driver>(db: &mut D, sql: &str, path: &Path, fmt: Format, mut progress: impl FnMut(u64) + Send) -> Result<u64> {
    let mut w = BufWriter::with_capacity(1 << 20, File::create(path)?);
    let (mut keys, mut rows, mut started) = (Vec::<String>::new(), 0u64, false);
    let mut io_err: Option<std::io::Error> = None;
    let mut last = Instant::now();

    let result = db
        .query(sql, 0, |e| {
            if io_err.is_some() {
                return; // el disco falló: se sigue leyendo hasta el final, pero ya no se escribe
            }
            let r = (|| -> std::io::Result<()> {
                match e {
                    Event::Columns { set: 0, columns, .. } => {
                        started = true;
                        match fmt {
                            Format::Csv => {
                                w.write_all(&[0xEF, 0xBB, 0xBF])?; // BOM: Excel abre el UTF-8 con acentos bien
                                w.write_all(csv_line(columns.iter().map(String::as_str)).as_bytes())?;
                            }
                            Format::Json => {
                                keys = json_keys(&columns);
                                w.write_all(b"[")?;
                            }
                        }
                    }
                    Event::Rows { set: 0, rows: batch } => {
                        for row in &batch {
                            match fmt {
                                Format::Csv => {
                                    let cells: Vec<String> = row.iter().map(csv_cell).collect();
                                    // csv_cell ya citó lo que hacía falta: se unen tal cual, sin volver a citar
                                    w.write_all(cells.join(",").as_bytes())?;
                                    w.write_all(b"\r\n")?;
                                }
                                Format::Json => {
                                    w.write_all(if rows == 0 { b"\n" } else { b",\n" })?;
                                    w.write_all(b"{")?;
                                    for (i, (k, v)) in keys.iter().zip(row).enumerate() {
                                        if i > 0 {
                                            w.write_all(b",")?;
                                        }
                                        // serde_json escapa el texto; Value ya serializa los enteros grandes como texto y los binarios en hexadecimal
                                        w.write_all(serde_json::to_string(k).unwrap().as_bytes())?;
                                        w.write_all(b":")?;
                                        w.write_all(serde_json::to_string(v).unwrap().as_bytes())?;
                                    }
                                    w.write_all(b"}")?;
                                }
                            }
                            rows += 1;
                        }
                        if last.elapsed() >= Duration::from_millis(200) {
                            progress(rows);
                            last = Instant::now();
                        }
                    }
                    _ => {}
                }
                Ok(())
            })();
            if let Err(e) = r {
                io_err = Some(e);
            }
        })
        .await;

    result?;
    if let Some(e) = io_err {
        return Err(Error::Io(e));
    }
    if fmt == Format::Json {
        w.write_all(if started { b"\n]\n" } else { b"[]\n" })?;
    }
    w.flush()?;
    progress(rows);
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn celdas_csv() {
        assert_eq!(csv_cell(&Value::Null), "");
        assert_eq!(csv_cell(&Value::Bool(true)), "1");
        assert_eq!(csv_cell(&Value::Int(-5)), "-5");
        assert_eq!(csv_cell(&Value::Text("a,b".into())), "\"a,b\"");
        assert_eq!(csv_cell(&Value::Text("di \"hola\"".into())), "\"di \"\"hola\"\"\"");
        assert_eq!(csv_cell(&Value::Text("l1\nl2".into())), "\"l1\nl2\"");
        assert_eq!(csv_cell(&Value::Bytes(vec![0xCA, 0xFE])), "0xcafe");
        assert_eq!(csv_line(["a", "b,c", ""].into_iter()), "a,\"b,c\",\r\n");
    }

    #[test]
    fn claves_json_unicas() {
        let c = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(json_keys(&c(&["a", "a", "", "a"])), c(&["a", "a_1", "col3", "a_2"]));
    }
}
