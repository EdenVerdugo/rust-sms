use sms_core::{ConnConfig, Driver, Mssql, Value};

#[tokio::test]
async fn query_roundtrip() {
    dotenvy::from_path("../../.env").ok();
    let Ok(host) = std::env::var("MSSQL_HOST") else { return }; // sin instancia: se omite
    let e = |k| std::env::var(k).unwrap();
    let mut db = Mssql::connect(&ConnConfig {
        host,
        port: e("MSSQL_PORT").parse().unwrap(),
        user: e("MSSQL_USER"),
        password: e("MSSQL_PASSWORD"),
        database: None,
        trust_cert: true,
    })
    .await
    .unwrap();
    let r = db.query_all("SELECT 1 AS n, N'hola' AS t, NULL AS z; SELECT 2 AS m").await.unwrap();
    assert_eq!(r.len(), 2);
    assert_eq!(r[0].columns, ["n", "t", "z"]);
    assert_eq!(r[0].rows[0], [Value::Int(1), Value::Text("hola".into()), Value::Null]);
    assert_eq!(r[1].rows[0], [Value::Int(2)]);
}
