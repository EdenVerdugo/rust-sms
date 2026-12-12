//! Escritura masiva (`INSERT BULK` de TDS): convierte los valores que viajan como JSON (los mismos que lee la UI: texto, números, "0x…" para binarios, fechas
//! como texto) a los tipos TDS que pide cada columna del destino. Es varias veces más rápida que armar `INSERT … VALUES` y pesa mucho menos en el cable.
//!
//! Lo que no se sabe convertir (money, text/image, tipos de usuario, un valor fuera de rango…) devuelve `Error::BulkUnsupported` ANTES de enviar nada, para
//! que quien llama use el `INSERT` de siempre con esa tabla.
use crate::{Error, Result};
use serde_json::Value as J;
use std::borrow::Cow;
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Timelike};
use tiberius::{
    numeric::Numeric,
    time::{Date, DateTime, DateTime2, DateTimeOffset, SmallDateTime, Time},
    ColumnData, FixedLenType, TypeInfo, Uuid, VarLenType,
};

fn bad(what: impl Into<String>) -> Error {
    Error::BulkUnsupported(what.into())
}

fn text(v: &J) -> Result<Cow<'_, str>> {
    match v {
        J::String(s) => Ok(Cow::Borrowed(s)),
        J::Number(n) => Ok(Cow::Owned(n.to_string())),
        other => Err(bad(format!("se esperaba texto y llegó {other}"))),
    }
}

fn int(v: &J) -> Result<i64> {
    match v {
        J::Number(n) => n.as_i64().ok_or_else(|| bad(format!("entero fuera de rango: {n}"))),
        J::String(s) => s.trim().parse().map_err(|_| bad(format!("no es un entero: {s}"))),
        J::Bool(b) => Ok(*b as i64),
        other => Err(bad(format!("se esperaba un entero y llegó {other}"))),
    }
}

fn float(v: &J) -> Result<f64> {
    match v {
        J::Number(n) => n.as_f64().ok_or_else(|| bad(format!("número no representable: {n}"))),
        J::String(s) => s.trim().parse().map_err(|_| bad(format!("no es un número: {s}"))),
        other => Err(bad(format!("se esperaba un número y llegó {other}"))),
    }
}

fn boolean(v: &J) -> Result<bool> {
    match v {
        J::Bool(b) => Ok(*b),
        _ => Ok(int(v)? != 0),
    }
}

fn fit<T: TryFrom<i64>>(v: &J, what: &str) -> Result<T> {
    T::try_from(int(v)?).map_err(|_| bad(format!("valor fuera del rango de {what}")))
}

/// "0x1f2e…" → bytes.
fn hex(v: &J) -> Result<Vec<u8>> {
    let s = text(v)?;
    let h = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).ok_or_else(|| bad("un binario debe venir como «0x…»"))?;
    if h.len() % 2 != 0 || !h.is_ascii() {
        return Err(bad("binario con un número impar de dígitos hexadecimales"));
    }
    (0..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).map_err(|_| bad("dígito hexadecimal no válido"))).collect()
}

/// "123.45" → mantisa con exactamente `scale` decimales (una cifra de más solo se acepta si es cero: nunca se redondea).
fn numeric(v: &J, scale: u8) -> Result<Numeric> {
    let s = text(v)?;
    let s = s.trim();
    let (neg, s) = match s.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let (ip, fp) = s.split_once('.').unwrap_or((s, ""));
    if ip.is_empty() && fp.is_empty() || !ip.bytes().chain(fp.bytes()).all(|b| b.is_ascii_digit()) {
        return Err(bad(format!("no es un decimal: {s}")));
    }
    let fp = fp.trim_end_matches('0');
    if fp.len() > scale as usize {
        return Err(bad(format!("{s} tiene más decimales que la columna ({scale})")));
    }
    let digits = format!("{ip}{fp}{}", "0".repeat(scale as usize - fp.len()));
    let m: i128 = digits.parse().map_err(|_| bad(format!("decimal demasiado grande: {s}")))?;
    Ok(Numeric::new_with_scale(if neg { -m } else { m }, scale))
}

fn date_of(s: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").map_err(|_| bad(format!("fecha no válida: {s}")))
}

/// Días desde 0001-01-01 (lo que guarda `date` y `datetime2`).
fn date_days(d: NaiveDate) -> Date {
    Date::new((d.num_days_from_ce() - 1) as u32)
}

/// "HH:MM:SS[.fffffff]" → (segundos del día, decimales como entero de `scale` dígitos). Más decimales que `scale` solo se aceptan si son ceros.
fn time_of(s: &str, scale: u8) -> Result<(u32, u64)> {
    let bad_t = || bad(format!("hora no válida: {s}"));
    let (hms, frac) = s.trim().split_once('.').unwrap_or((s.trim(), ""));
    let mut it = hms.split(':');
    let mut part = || it.next().and_then(|p| p.parse::<u32>().ok()).ok_or_else(bad_t);
    let (h, m, sec) = (part()?, part()?, part()?);
    if h > 23 || m > 59 || sec > 59 || it.next().is_some() || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad_t());
    }
    let keep = frac.len().min(scale as usize);
    if frac[keep..].bytes().any(|b| b != b'0') {
        return Err(bad(format!("{s} tiene más decimales que la columna ({scale})")));
    }
    let f = format!("{}{}", &frac[..keep], "0".repeat(scale as usize - keep));
    Ok((h * 3600 + m * 60 + sec, if f.is_empty() { 0 } else { f.parse().map_err(|_| bad_t())? }))
}

fn pow10(scale: u8) -> u64 {
    10u64.pow(scale as u32)
}

fn time_value(s: &str, scale: u8) -> Result<Time> {
    let (secs, frac) = time_of(s, scale)?;
    Ok(Time::new(secs as u64 * pow10(scale) + frac, scale))
}

/// "YYYY-MM-DD HH:MM:SS[.f]" → (fecha, hora).
fn split_dt(s: &str) -> Result<(&str, &str)> {
    s.trim().split_once(' ').ok_or_else(|| bad(format!("fecha y hora no válidas: {s}")))
}

fn datetime2(s: &str, scale: u8) -> Result<DateTime2> {
    let (d, t) = split_dt(s)?;
    Ok(DateTime2::new(date_days(date_of(d)?), time_value(t, scale)?))
}

/// "YYYY-MM-DD HH:MM:SS.f +HH:MM": la hora viene en la zona local y TDS guarda UTC más el desplazamiento.
fn datetimeoffset(s: &str, scale: u8) -> Result<DateTimeOffset> {
    let bad_o = || bad(format!("fecha con zona no válida: {s}"));
    let mut p = s.split_whitespace();
    let (d, t, o) = (p.next().ok_or_else(bad_o)?, p.next().ok_or_else(bad_o)?, p.next().ok_or_else(bad_o)?);
    let (sign, rest) = match o.as_bytes().first() {
        Some(b'+') => (1i64, &o[1..]),
        Some(b'-') => (-1, &o[1..]),
        _ => return Err(bad_o()),
    };
    let (oh, om) = rest.split_once(':').ok_or_else(bad_o)?;
    let off = sign * (oh.parse::<i64>().map_err(|_| bad_o())? * 60 + om.parse::<i64>().map_err(|_| bad_o())?);
    let (secs, frac) = time_of(t, scale)?;
    let local = date_of(d)?.and_time(NaiveTime::from_num_seconds_from_midnight_opt(secs, 0).ok_or_else(bad_o)?);
    let utc: NaiveDateTime = local - Duration::minutes(off);
    let utc_secs = utc.time().num_seconds_from_midnight();
    let dt2 = DateTime2::new(date_days(utc.date()), Time::new(utc_secs as u64 * pow10(scale) + frac, scale));
    Ok(DateTimeOffset::new(dt2, off as i16))
}

fn days_since_1900(d: NaiveDate) -> i64 {
    (d - NaiveDate::from_ymd_opt(1900, 1, 1).unwrap()).num_days()
}

/// datetime: días desde 1900 y 1/300 de segundo (el servidor muestra milisegundos .000, .003, .007…).
fn datetime(s: &str) -> Result<DateTime> {
    let (d, t) = split_dt(s)?;
    let (secs, ms) = time_of(t, 3)?;
    let days = i32::try_from(days_since_1900(date_of(d)?)).map_err(|_| bad(format!("fecha fuera de rango: {s}")))?;
    Ok(DateTime::new(days, secs * 300 + (ms as f64 * 0.3).round() as u32))
}

/// smalldatetime: días desde 1900 y minutos del día.
fn smalldatetime(s: &str) -> Result<SmallDateTime> {
    let (d, t) = split_dt(s)?;
    let (secs, _) = time_of(t, 3)?;
    let days = u16::try_from(days_since_1900(date_of(d)?)).map_err(|_| bad(format!("fecha fuera de rango: {s}")))?;
    Ok(SmallDateTime::new(days, (secs / 60) as u16))
}

/// Convierte un valor (`None` = NULL) al tipo de la columna del destino.
pub fn to_column(ty: &TypeInfo, v: Option<&J>) -> Result<ColumnData<'static>> {
    let v = v.filter(|x| !x.is_null());
    // `f` convierte el valor presente; NULL queda como None del mismo tipo
    fn opt<T>(v: Option<&J>, f: impl FnOnce(&J) -> Result<T>) -> Result<Option<T>> {
        v.map(f).transpose()
    }
    let string = |x: &J| text(x).map(|s| Cow::Owned(s.into_owned()));
    match ty {
        TypeInfo::FixedLen(t) => match t {
            FixedLenType::Bit => Ok(ColumnData::Bit(opt(v, boolean)?)),
            FixedLenType::Int1 => Ok(ColumnData::U8(opt(v, |x| fit(x, "tinyint"))?)),
            FixedLenType::Int2 => Ok(ColumnData::I16(opt(v, |x| fit(x, "smallint"))?)),
            FixedLenType::Int4 => Ok(ColumnData::I32(opt(v, |x| fit(x, "int"))?)),
            FixedLenType::Int8 => Ok(ColumnData::I64(opt(v, int)?)),
            FixedLenType::Float4 => Ok(ColumnData::F32(opt(v, |x| float(x).map(|f| f as f32))?)),
            FixedLenType::Float8 => Ok(ColumnData::F64(opt(v, float)?)),
            FixedLenType::Datetime => Ok(ColumnData::DateTime(opt(v, |x| datetime(&text(x)?))?)),
            FixedLenType::Datetime4 => Ok(ColumnData::SmallDateTime(opt(v, |x| smalldatetime(&text(x)?))?)),
            other => Err(bad(format!("tipo {other:?}"))),
        },
        TypeInfo::VarLenSized(c) => {
            let scale = c.len() as u8; // en time, datetime2 y datetimeoffset la «longitud» es la escala
            match (c.r#type(), c.len()) {
                (VarLenType::Bitn, _) => Ok(ColumnData::Bit(opt(v, boolean)?)),
                (VarLenType::Intn, 1) => Ok(ColumnData::U8(opt(v, |x| fit(x, "tinyint"))?)),
                (VarLenType::Intn, 2) => Ok(ColumnData::I16(opt(v, |x| fit(x, "smallint"))?)),
                (VarLenType::Intn, 4) => Ok(ColumnData::I32(opt(v, |x| fit(x, "int"))?)),
                (VarLenType::Intn, 8) => Ok(ColumnData::I64(opt(v, int)?)),
                (VarLenType::Floatn, 4) => Ok(ColumnData::F32(opt(v, |x| float(x).map(|f| f as f32))?)),
                (VarLenType::Floatn, 8) => Ok(ColumnData::F64(opt(v, float)?)),
                (VarLenType::Guid, _) => Ok(ColumnData::Guid(opt(v, |x| Uuid::parse_str(text(x)?.trim()).map_err(|_| bad("guid no válido")))?)),
                (VarLenType::BigChar | VarLenType::BigVarChar | VarLenType::NChar | VarLenType::NVarchar, _) => Ok(ColumnData::String(opt(v, string)?)),
                (VarLenType::BigBinary | VarLenType::BigVarBin, _) => Ok(ColumnData::Binary(opt(v, |x| hex(x).map(Cow::Owned))?)),
                (VarLenType::Datetimen, 8) => Ok(ColumnData::DateTime(opt(v, |x| datetime(&text(x)?))?)),
                (VarLenType::Datetimen, 4) => Ok(ColumnData::SmallDateTime(opt(v, |x| smalldatetime(&text(x)?))?)),
                (VarLenType::Daten, _) => Ok(ColumnData::Date(opt(v, |x| date_of(&text(x)?).map(date_days))?)),
                (VarLenType::Timen, _) => Ok(ColumnData::Time(opt(v, |x| time_value(&text(x)?, scale))?)),
                (VarLenType::Datetime2, _) => Ok(ColumnData::DateTime2(opt(v, |x| datetime2(&text(x)?, scale))?)),
                (VarLenType::DatetimeOffsetn, _) => Ok(ColumnData::DateTimeOffset(opt(v, |x| datetimeoffset(&text(x)?, scale))?)),
                (other, len) => Err(bad(format!("tipo {other:?}({len})"))),
            }
        }
        TypeInfo::VarLenSizedPrecision { ty: VarLenType::Decimaln | VarLenType::Numericn, scale, .. } => Ok(ColumnData::Numeric(opt(v, |x| numeric(x, *scale))?)),
        // xml: el servidor rechaza el tipo en el flujo masivo (4816), así que esas tablas usan INSERT
        other => Err(bad(format!("tipo {other:?}"))),
    }
}

/// Para cada columna del destino (en su orden), la posición de la columna con ese nombre en las que mandó quien llama. Error si no coinciden exactamente.
pub fn map_columns(server: &[String], sent: &[String]) -> Result<Vec<usize>> {
    if server.len() != sent.len() {
        return Err(bad(format!("el destino acepta {} columnas y se enviaron {}", server.len(), sent.len())));
    }
    server
        .iter()
        .map(|n| sent.iter().position(|c| c.eq_ignore_ascii_case(n)).ok_or_else(|| bad(format!("la columna {n} del destino no está entre las enviadas"))))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tiberius::VarLenContext;

    fn vl(t: VarLenType, len: usize) -> TypeInfo {
        TypeInfo::VarLenSized(VarLenContext::new(t, len, None))
    }
    fn conv(ty: &TypeInfo, v: J) -> ColumnData<'static> {
        to_column(ty, Some(&v)).unwrap()
    }

    #[test]
    fn enteros_y_rangos() {
        assert_eq!(conv(&vl(VarLenType::Intn, 4), json!(7)), ColumnData::I32(Some(7)));
        assert_eq!(conv(&vl(VarLenType::Intn, 8), json!("9007199254740993")), ColumnData::I64(Some(9007199254740993)));
        assert_eq!(conv(&vl(VarLenType::Intn, 1), json!(255)), ColumnData::U8(Some(255)));
        assert!(to_column(&vl(VarLenType::Intn, 1), Some(&json!(256))).is_err());
        assert!(to_column(&vl(VarLenType::Intn, 2), Some(&json!(40000))).is_err());
        assert_eq!(to_column(&vl(VarLenType::Intn, 4), None).unwrap(), ColumnData::I32(None));
        assert_eq!(to_column(&vl(VarLenType::Intn, 4), Some(&J::Null)).unwrap(), ColumnData::I32(None));
        assert_eq!(conv(&vl(VarLenType::Bitn, 1), json!(true)), ColumnData::Bit(Some(true)));
        assert_eq!(conv(&TypeInfo::FixedLen(FixedLenType::Int4), json!(-3)), ColumnData::I32(Some(-3)));
    }

    #[test]
    fn decimales_sin_redondear() {
        let t = TypeInfo::VarLenSizedPrecision { ty: VarLenType::Decimaln, size: 9, precision: 12, scale: 2 };
        let n = |v: J| match conv(&t, v) {
            ColumnData::Numeric(Some(n)) => (n.value(), n.scale()),
            o => panic!("{o:?}"),
        };
        assert_eq!(n(json!("123.45")), (12345, 2));
        assert_eq!(n(json!("-0.5")), (-50, 2));
        assert_eq!(n(json!("7")), (700, 2));
        assert_eq!(n(json!("1.500")), (150, 2)); // ceros de más: se aceptan
        assert!(to_column(&t, Some(&json!("1.234"))).is_err()); // una cifra real de más: no se redondea
        assert!(to_column(&t, Some(&json!("abc"))).is_err());
    }

    #[test]
    fn fechas_y_horas() {
        // date: 0001-01-01 = día 0
        assert_eq!(conv(&vl(VarLenType::Daten, 0), json!("0001-01-01")), ColumnData::Date(Some(Date::new(0))));
        assert_eq!(conv(&vl(VarLenType::Daten, 0), json!("1900-01-01")), ColumnData::Date(Some(Date::new(693595))));
        // datetime: 1900-01-01 00:00:00.000 = (0, 0); .003 = 1 fragmento; .010 = 3
        assert_eq!(conv(&vl(VarLenType::Datetimen, 8), json!("1900-01-02 00:00:01.003")), ColumnData::DateTime(Some(DateTime::new(1, 301))));
        assert_eq!(conv(&vl(VarLenType::Datetimen, 8), json!("2026-12-11 10:20:30.010")), ColumnData::DateTime(Some(DateTime::new(46_365, (10 * 3600 + 20 * 60 + 30) * 300 + 3))));
        // smalldatetime: minutos del día
        assert_eq!(conv(&vl(VarLenType::Datetimen, 4), json!("1900-01-01 01:30:00.000")), ColumnData::SmallDateTime(Some(SmallDateTime::new(0, 90))));
        // time(4) y datetime2(5): se respeta la escala de la columna
        assert_eq!(conv(&vl(VarLenType::Timen, 4), json!("01:02:03.5")), ColumnData::Time(Some(Time::new((3723 * 10_000) + 5000, 4))));
        assert_eq!(conv(&vl(VarLenType::Timen, 0), json!("23:59:59")), ColumnData::Time(Some(Time::new(86399, 0))));
        assert_eq!(
            conv(&vl(VarLenType::Datetime2, 5), json!("0001-01-01 00:00:00.12345")),
            ColumnData::DateTime2(Some(DateTime2::new(Date::new(0), Time::new(12345, 5))))
        );
        assert!(to_column(&vl(VarLenType::Timen, 2), Some(&json!("01:02:03.1234"))).is_err()); // cifras reales de más
        assert!(to_column(&vl(VarLenType::Daten, 0), Some(&json!("2026-13-01"))).is_err());
        // datetimeoffset: la hora local -06:00 se guarda en UTC con el desplazamiento
        let o = conv(&vl(VarLenType::DatetimeOffsetn, 2), json!("2026-12-11 20:30:00.50 -06:00"));
        let want = DateTimeOffset::new(DateTime2::new(date_days(NaiveDate::from_ymd_opt(2026, 12, 12).unwrap()), Time::new((2 * 3600 + 30 * 60) * 100 + 50, 2)), -360);
        assert_eq!(o, ColumnData::DateTimeOffset(Some(want)));
    }

    #[test]
    fn textos_binarios_guid_y_xml_sin_soporte() {
        assert_eq!(conv(&vl(VarLenType::NVarchar, 100), json!("ñandú")), ColumnData::String(Some("ñandú".into())));
        assert_eq!(conv(&vl(VarLenType::BigVarBin, 8000), json!("0x00ff10")), ColumnData::Binary(Some(vec![0, 255, 16].into())));
        assert_eq!(conv(&vl(VarLenType::BigVarBin, 8000), json!("0x")), ColumnData::Binary(Some(Vec::new().into())));
        assert!(to_column(&vl(VarLenType::BigVarBin, 8000), Some(&json!("0xabc"))).is_err());
        assert!(to_column(&vl(VarLenType::BigVarBin, 8000), Some(&json!("ff"))).is_err());
        assert!(matches!(conv(&vl(VarLenType::Guid, 16), json!("6f9619ff-8b86-d011-b42d-00c04fc964ff")), ColumnData::Guid(Some(_))));
        assert!(matches!(to_column(&TypeInfo::Xml { schema: None, size: 0 }, Some(&json!("<a/>"))), Err(Error::BulkUnsupported(_))));
    }

    #[test]
    fn tipos_sin_soporte_piden_insert() {
        for ty in [vl(VarLenType::Money, 8), vl(VarLenType::Text, 16), vl(VarLenType::Udt, 0), TypeInfo::FixedLen(FixedLenType::Money)] {
            assert!(matches!(to_column(&ty, Some(&json!(1))), Err(Error::BulkUnsupported(_))), "{ty:?}");
        }
    }

    #[test]
    fn columnas() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(map_columns(&s(&["A", "b"]), &s(&["B", "a"])).unwrap(), vec![1, 0]);
        assert!(map_columns(&s(&["A"]), &s(&["A", "B"])).is_err());
        assert!(map_columns(&s(&["A", "C"]), &s(&["A", "B"])).is_err());
    }
}
