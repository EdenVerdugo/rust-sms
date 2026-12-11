IF DB_ID('zz_cp_src') IS NOT NULL BEGIN ALTER DATABASE zz_cp_src SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE zz_cp_src END;
IF DB_ID('zz_cp_dst') IS NOT NULL BEGIN ALTER DATABASE zz_cp_dst SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE zz_cp_dst END;
CREATE DATABASE zz_cp_src COLLATE Modern_Spanish_CI_AS
GO
USE zz_cp_src
GO
CREATE SCHEMA ven
GO
CREATE TABLE dbo.Cliente (
  Id int IDENTITY(10,5) NOT NULL CONSTRAINT PK_Cliente PRIMARY KEY,
  Nombre nvarchar(60) NOT NULL,
  Telefono varchar(20) NULL,
  Correo nvarchar(80) NULL,
  Saldo decimal(12,2) NOT NULL CONSTRAINT DF_Cliente_Saldo DEFAULT 0,
  Credito money NULL,
  Activo bit NOT NULL,
  Alta datetime NOT NULL,
  Alta2 datetime2(5) NULL,
  Zona datetimeoffset(2) NULL,
  Nac date NULL,
  Hora time(3) NULL,
  Guid uniqueidentifier NULL,
  Foto varbinary(max) NULL,
  Ratio float NULL,
  Meta xml NULL,
  Doble AS (Saldo * 2),
  Rv rowversion,
  CONSTRAINT CK_Cliente_Saldo CHECK (Saldo >= 0)
)
CREATE INDEX IX_Cliente_Nombre ON dbo.Cliente (Nombre) INCLUDE (Telefono)
GO
INSERT dbo.Cliente (Nombre, Telefono, Correo, Saldo, Credito, Activo, Alta, Alta2, Zona, Nac, Hora, Guid, Foto, Ratio, Meta)
SELECT TOP (4500) N'Cliente ñandú ' + CAST(n AS nvarchar(10)) + N' O''Brien', '5555-' + RIGHT('0000' + CAST(n AS varchar(10)), 4), N'user' + CAST(n AS nvarchar(10)) + N'@mail.com', n * 1.25, n * 3.5, n % 2,
  DATEADD(minute, n, '2020-01-01T10:00:00.123'), DATEADD(second, n, CAST('2021-02-03T04:05:06.12345' AS datetime2(5))), '2022-03-04T05:06:07.89+02:00', DATEADD(day, n, '2000-01-01'), '13:14:15.678', NEWID(), CAST(n AS varbinary(8)), n / 7.0, N'<a id="' + CAST(n AS nvarchar(10)) + N'">ñ</a>'
FROM (SELECT ROW_NUMBER() OVER (ORDER BY a.object_id, a.column_id) n FROM sys.all_columns a CROSS JOIN (SELECT TOP 2 1 x FROM sys.all_columns) b) t
GO
INSERT dbo.Cliente (Nombre, Telefono, Saldo, Activo, Alta) VALUES (N'Sin datos', NULL, 0, 0, '1999-12-31')
GO
CREATE TABLE ven.Pedido (
  Id int NOT NULL, Linea smallint NOT NULL, ClienteId int NOT NULL, Nota nvarchar(max) NULL,
  CONSTRAINT PK_Pedido PRIMARY KEY (Id, Linea),
  CONSTRAINT FK_Pedido_Cliente FOREIGN KEY (ClienteId) REFERENCES dbo.Cliente (Id) ON DELETE CASCADE
)
GO
INSERT ven.Pedido SELECT c.Id, l.n, c.Id, REPLICATE(N'x', 5000) FROM (SELECT TOP 300 Id FROM dbo.Cliente ORDER BY Id) c CROSS JOIN (VALUES (1),(2),(3)) l(n)
GO
CREATE TABLE dbo.Bitacora (Msg nvarchar(50) NULL, Tel varchar(20) NULL)
INSERT dbo.Bitacora VALUES (N'uno', '7000-1111'), (N'dos', '7000-1111'), (NULL, NULL)
GO
CREATE VIEW dbo.vActivos AS SELECT Id, Nombre FROM dbo.Cliente WHERE Activo = 1
GO
CREATE PROCEDURE dbo.pTop @n int AS SELECT TOP (@n) * FROM dbo.vActivos ORDER BY Id
GO
CREATE TRIGGER dbo.trCliente ON dbo.Cliente AFTER INSERT AS SELECT 1
GO
USE zz_cp_src
GO
CREATE TABLE dbo.Grande (A int NOT NULL, B nvarchar(40) NULL, C datetime NOT NULL)
GO
INSERT dbo.Grande SELECT TOP (150000) ROW_NUMBER() OVER (ORDER BY a.object_id), N'fila ' + CAST(ROW_NUMBER() OVER (ORDER BY a.object_id) AS nvarchar(10)), GETDATE() FROM sys.all_columns a CROSS JOIN sys.all_columns b
GO
CREATE TABLE dbo.Imagenes (Nombre varchar(20) NOT NULL, Img varbinary(max) NULL)
GO
INSERT dbo.Imagenes SELECT TOP (150) 'img' + CAST(ROW_NUMBER() OVER (ORDER BY object_id) AS varchar(10)), CAST(REPLICATE(CAST(CRYPT_GEN_RANDOM(8) AS varbinary(max)), 50000) AS varbinary(max)) FROM sys.all_columns
GO
CREATE TABLE dbo.Medicion (Id int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Medicion PRIMARY KEY, Lectura float NOT NULL, Nota nvarchar(40) NULL, Fecha datetime NOT NULL)
GO
INSERT dbo.Medicion (Lectura, Nota, Fecha) SELECT TOP (400000) n / 7.0, N'medición ' + CAST(n AS nvarchar(10)), DATEADD(second, n, '2024-01-01T00:00:00') FROM (SELECT ROW_NUMBER() OVER (ORDER BY a.object_id, a.column_id) n FROM sys.all_columns a CROSS JOIN sys.all_columns b) t
GO
