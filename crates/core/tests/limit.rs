use sms_core::{ConnConfig, Driver, Event, Mssql, Outcome};

#[tokio::test]
async fn max_rows_trunca_y_avisa() {
    dotenvy::from_path("../../.env").ok();
    let Ok(host) = std::env::var("MSSQL_HOST") else { return };
    let e = |k| std::env::var(k).unwrap();
    let mut db = Mssql::connect(&ConnConfig {
        host,
        port: e("MSSQL_PORT").parse().unwrap(),
        user: e("MSSQL_USER"),
        password: e("MSSQL_PASSWORD"),
        database: None,
        trust_cert: true,
        encrypt: true,
    })
    .await
    .unwrap();
    let (mut rows, mut truncated) = (0, false);
    let out = db
        .query("SELECT TOP 5000 a.object_id FROM sys.all_objects a CROSS JOIN sys.all_columns", 1200, |ev| match ev {
            Event::Rows { rows: r, .. } => rows += r.len(),
            Event::Truncated { .. } => truncated = true,
            _ => {}
        })
        .await
        .unwrap();
    assert_eq!(out, Outcome::Truncated);
    assert!(truncated);
    assert_eq!(rows, 1200);
}
