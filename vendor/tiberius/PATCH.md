Copia de tiberius 0.12.3 con un parche en `src/tds/stream/query.rs` y `token_done.rs`:
`QueryItem` expone `Info` (PRINT/RAISERROR leve) y `Done` (filas afectadas), que el crate original descarta.
Quitar cuando tiberius lo soporte upstream.

Más parches locales:
- `src/client.rs`: `bulk_insert` se parte en `bulk_columns(tabla, keep_identity)` (lee las columnas escribibles con su tipo y escala) y `bulk_start(tabla, columnas)` (empieza el `INSERT BULK`), para poder convertir
  las filas ANTES de enviar nada. Con `keep_identity` incluye las columnas IDENTITY: el servidor las describe como `UpdateableUnknown` y conserva los valores enviados (como `SqlBulkCopy` con `KeepIdentity`).
  `lib.rs` exporta `MetaDataColumn`, `TypeInfo`, `VarLenContext`, `VarLenType` y `FixedLenType` para ello.
- `src/tds/numeric.rs`: `Debug`/`Display` de `Numeric` formateaba el signo en la parte entera y en la decimal («-123.-45», «0.-50»); ahora «-123.45», «-0.50».
- `src/tds/codec/type_info.rs`: el `TYPE_INFO` de `date` no lleva byte de longitud; escribirlo desalineaba la fila entera en la carga masiva (error 4816/4875 en la columna siguiente).
- `src/tds/codec/token/token_col_metadata.rs`: la declaración `INSERT BULK` de `time`, `datetimeoffset` y `smalldatetime` iba sin escala o como `datetime` (el servidor rechaza el atributo).
- `src/tds/codec/column_data.rs`: no se aplica el límite de longitud a las columnas `(max)` (su «longitud» es 0xffff = ilimitada): un varbinary/varchar/nvarchar(max) de más de 64 KB fallaba con «exceed column limit».
- Sin parchear: el tipo `xml` falla en el flujo masivo (4816); `sms-core::bulk` lo rechaza y esas tablas usan INSERT.
