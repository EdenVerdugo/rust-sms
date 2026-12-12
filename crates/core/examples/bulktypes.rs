//! Comprueba la carga masiva contra un SQL Server real: crea una base temporal con una tabla de todos los tipos que soporta `bulk_write`, lee sus filas como las
//! lee la app (valores JSON) y las escribe a una copia con `bulk_write`; luego compara las dos tablas en el servidor (EXCEPT en ambos sentidos).
//! Uso: cargo run --release -p sms-core --example bulktypes   (variables MSSQL_* del .env; crea y borra la base zz_bulktypes)
use sms_core::{ConnConfig, Driver, Event, Mssql};

const COLS: &str = "Id int IDENTITY(10,5) NOT NULL PRIMARY KEY, b bit NULL, ti tinyint NULL, si smallint NULL, i int NULL, bi bigint NULL, r real NULL, f float NULL, \
    d decimal(12,3) NULL, d0 decimal(9,0) NULL, dn numeric(5,2) NOT NULL, c char(5) NULL, vc varchar(50) NULL, nc nchar(4) NULL, nv nvarchar(100) NULL, \
    nvm nvarchar(max) NULL, vcm varchar(max) NULL, bn binary(4) NULL, vb varbinary(20) NULL, vbm varbinary(max) NULL, g uniqueidentifier NULL, dt date NULL, \
    tm time(4) NULL, tm0 time(0) NULL, dtm datetime NULL, d2 datetime2(5) NULL, d27 datetime2(7) NULL, sd smalldatetime NULL, dto datetimeoffset(3) NULL";
// la lista de columnas para comparar (xml no se carga en masa: esas tablas usan INSERT)
const CMP: &str = "Id, b, ti, si, i, bi, r, f, d, d0, dn, c, vc, nc, nv, nvm, vcm, bn, vb, vbm, g, dt, tm, tm0, dtm, d2, d27, sd, dto";

const ROWS: &str = "
INSERT dbo.T (b, ti, si, i, bi, r, f, d, d0, dn, c, vc, nc, nv, nvm, vcm, bn, vb, vbm, g, dt, tm, tm0, dtm, d2, d27, sd, dto) VALUES
 (1, 255, -32768, 2147483647, -9223372036854775808, 3.4E38, -1.7976931348623157E308, 123456789.125, 999999999, -123.45, 'abc', 'varchar ñ', N'日本', N'ñandú ✓ ''comillas'' 日本語',
  REPLICATE(N'ñ', 9000), REPLICATE('x', 20000), 0x00FF10EE, 0x, 0x00, '6F9619FF-8B86-D011-B42D-00C04FC964FF', '0001-01-01', '23:59:59.9999', '12:00:00', '1753-01-01 00:00:00.000',
  '0001-01-01 00:00:00.00001', '9999-12-31 23:59:59.9999999', '2079-06-06 23:59:00', '2026-01-05 23:30:00.123 -06:00'),
 (0, 0, 0, 0, 0, 0, 0, 0, 0, 0.00, '', '', N'', N'', N'', '', 0x00000000, 0x, 0x, '00000000-0000-0000-0000-000000000000', '9999-12-31', '00:00:00', '00:00:00', '9999-12-31 23:59:59.997',
  '2026-12-11 10:20:30.12345', '2026-12-11 10:20:30.1234567', '1900-01-01 00:00:00', '2026-06-30 00:15:00.007 +05:30'),
 (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 99.99, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
 (1, 1, 1, 1, 1, 1.5, 2.25, -0.001, -1, -0.01, 'z', 'z', N'z', N'z', REPLICATE(CAST(N'日' AS nvarchar(max)), 100000), REPLICATE(CAST('y' AS varchar(max)), 200000), 0x01020304, 0x0102, CAST(REPLICATE('A', 400000) AS varbinary(max)), NEWID(), '2000-02-29', '00:00:01.0001', '00:00:01', '2000-02-29 12:34:56.003',
  '2000-02-29 12:34:56.00003', '2000-02-29 12:34:56.0000003', '2000-02-29 12:34:00', '2000-02-29 00:00:00.000 -12:00');";

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("falta {k}"));
    let cfg = |db: Option<&str>| ConnConfig {
        host: env("MSSQL_HOST"),
        port: env("MSSQL_PORT").parse().unwrap(),
        user: env("MSSQL_USER"),
        password: env("MSSQL_PASSWORD"),
        database: db.map(String::from),
        trust_cert: true,
        encrypt: true,
    };
    let mut m = Mssql::connect(&cfg(None)).await.unwrap();
    m.query_all("IF DB_ID('zz_bulktypes') IS NOT NULL BEGIN ALTER DATABASE zz_bulktypes SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE zz_bulktypes END; CREATE DATABASE zz_bulktypes").await.unwrap();
    let mut db = Mssql::connect(&cfg(Some("zz_bulktypes"))).await.unwrap();
    db.query_all(&format!("CREATE TABLE dbo.T ({COLS}); CREATE TABLE dbo.T2 ({COLS});")).await.unwrap();
    db.query_all(ROWS).await.unwrap();

    // lee como la app: valores y nombres de columna
    let mut columns: Vec<String> = vec![];
    let mut rows: Vec<Vec<serde_json::Value>> = vec![];
    db.query("SELECT * FROM dbo.T ORDER BY Id", 0, |e| match e {
        Event::Columns { columns: c, .. } => columns = c,
        Event::Rows { rows: r, .. } => rows.extend(r.into_iter().map(|row| row.into_iter().map(|v| serde_json::to_value(v).unwrap()).collect())),
        _ => {}
    })
    .await
    .unwrap();
    println!("leídas {} filas, {} columnas", rows.len(), columns.len());

    let n = db.bulk_write("[dbo].[T2]", &columns, &rows).await.unwrap();
    println!("bulk_write: {n} filas");

    let count = |sql: String| async move {
        let mut d = Mssql::connect(&cfg(Some("zz_bulktypes"))).await.unwrap();
        let r = d.query_all(&sql).await.unwrap();
        r[0].rows[0][0].clone()
    };
    let (a, b) = (
        count(format!("SELECT COUNT(*) FROM (SELECT {CMP} FROM dbo.T EXCEPT SELECT {CMP} FROM dbo.T2) q")).await,
        count(format!("SELECT COUNT(*) FROM (SELECT {CMP} FROM dbo.T2 EXCEPT SELECT {CMP} FROM dbo.T) q")).await,
    );
    let total = count("SELECT COUNT(*) FROM dbo.T2".into()).await;
    println!("filas en T2: {total:?} · T menos T2: {a:?} · T2 menos T: {b:?}");
    let ok = format!("{a:?}") == "Int(0)" && format!("{b:?}") == "Int(0)" && format!("{total:?}") == format!("Int({})", rows.len());

    // un valor que no se sabe convertir debe fallar ANTES de tocar el destino y dejar la conexión usable
    let mut bad = rows.clone();
    bad[0][columns.iter().position(|c| c == "d0").unwrap()] = serde_json::json!("1.5"); // decimal(9,0) con decimales
    let e = db.bulk_write("[dbo].[T2]", &columns, &bad).await.unwrap_err().to_string();
    println!("valor no convertible: {e}");
    let still = count("SELECT COUNT(*) FROM dbo.T2".into()).await;
    let ok2 = e.starts_with("BULK_UNSUPPORTED") && format!("{still:?}") == format!("Int({})", rows.len());
    println!("{}", if ok && ok2 { "PASS bulktypes" } else { "FAIL bulktypes" });

    m.query_all("ALTER DATABASE zz_bulktypes SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE zz_bulktypes").await.unwrap();
    std::process::exit(if ok && ok2 { 0 } else { 1 });
}
