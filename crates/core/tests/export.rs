use sms_core::{export_query, ConnConfig, Driver, Format, Mssql};

async fn conectar() -> Option<Mssql> {
    dotenvy::from_path("../../.env").ok();
    let host = std::env::var("MSSQL_HOST").ok()?;
    let e = |k| std::env::var(k).unwrap();
    Some(
        Mssql::connect(&ConnConfig {
            host,
            port: e("MSSQL_PORT").parse().unwrap(),
            user: e("MSSQL_USER"),
            password: e("MSSQL_PASSWORD"),
            database: None,
            trust_cert: true,
            encrypt: true,
        })
        .await
        .unwrap(),
    )
}

/// Más filas que el tope de la UI y que un lote (1000): todas llegan al archivo, con el formato correcto.
#[tokio::test]
async fn exporta_sin_tope_a_csv_y_json() {
    let Some(mut db) = conectar().await else { return };
    let dir = std::env::temp_dir().join("sms-test-export");
    std::fs::create_dir_all(&dir).unwrap();
    let sql = "SELECT TOP 4321 a.object_id AS id, N'Ñandú, \"x\"' AS texto, CAST(NULL AS int) AS nada, CAST(1 AS bit) AS si, a.object_id AS id FROM sys.all_objects a CROSS JOIN sys.all_columns";

    let csv = dir.join("r.csv");
    let (mut avance, mut total) = (0, 0);
    let n = export_query(&mut db, sql, &csv, Format::Csv, |r| { avance += 1; total = r }).await.unwrap();
    assert_eq!(n, 4321);
    assert_eq!(total, 4321, "el último avance informa el total");
    let bytes = std::fs::read(&csv).unwrap();
    assert_eq!(&bytes[..3], [0xEF, 0xBB, 0xBF], "BOM de UTF-8");
    let text = String::from_utf8(bytes[3..].to_vec()).unwrap();
    let lines: Vec<&str> = text.split("\r\n").collect();
    assert_eq!(lines[0], "id,texto,nada,si,id"); // el CSV conserva los nombres tal cual
    assert!(lines[1].ends_with(",\"Ñandú, \"\"x\"\"\",,1,") || lines[1].contains("\"Ñandú, \"\"x\"\"\",,1,"), "{}", lines[1]);
    assert_eq!(lines.len(), 4321 + 2, "encabezado + filas + línea final vacía");

    let json = dir.join("r.json");
    assert_eq!(export_query(&mut db, sql, &json, Format::Json, |_| {}).await.unwrap(), 4321);
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&json).unwrap()).unwrap();
    let arr = v.as_array().unwrap();
    assert_eq!(arr.len(), 4321);
    assert_eq!(arr[0]["texto"], "Ñandú, \"x\"");
    assert!(arr[0]["nada"].is_null());
    assert_eq!(arr[0]["si"], true);
    assert!(arr[0].get("id_1").is_some(), "la columna repetida se renombra");

    // sin result sets (un UPDATE): el JSON es un arreglo vacío válido
    let vacio = dir.join("v.json");
    export_query(&mut db, "DECLARE @x int = 1", &vacio, Format::Json, |_| {}).await.unwrap();
    assert_eq!(std::fs::read_to_string(&vacio).unwrap().trim(), "[]");

    // un error del servidor se propaga
    assert!(export_query(&mut db, "SELECT 1/0", &dir.join("e.csv"), Format::Csv, |_| {}).await.is_err());
    std::fs::remove_dir_all(dir).ok();
}
