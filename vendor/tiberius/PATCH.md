Copia de tiberius 0.12.3 con un parche en `src/tds/stream/query.rs` y `token_done.rs`:
`QueryItem` expone `Info` (PRINT/RAISERROR leve) y `Done` (filas afectadas), que el crate original descarta.
Quitar cuando tiberius lo soporte upstream.
