use sms_core::{ConnConfig, Driver, Mssql};

/// Imprime los eventos tal como los recibiría la UI. Uso: cargo run --example query -- "SQL"
#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();
    let sql = std::env::args().nth(1).unwrap_or("SELECT @@VERSION AS version".into());
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("falta {k}"));
    let mut db = Mssql::connect(&ConnConfig {
        host: env("MSSQL_HOST"),
        port: env("MSSQL_PORT").parse().unwrap(),
        user: env("MSSQL_USER"),
        password: env("MSSQL_PASSWORD"),
        database: None,
        trust_cert: true,
        encrypt: true,
    })
    .await
    .unwrap();
    let json = std::env::var("SMS_JSON").is_ok(); // SMS_JSON=1: un evento por línea en JSON, para otros scripts
    match db.query(&sql, 0, |e| if json { println!("{}", serde_json::to_string(&e).unwrap()) } else { println!("{e:?}") }).await {
        Ok(o) => println!("{o:?}"),
        Err(e) => println!("ERROR: {e}"),
    }
}
