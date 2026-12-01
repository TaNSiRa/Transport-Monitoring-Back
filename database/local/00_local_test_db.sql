/* ============================================================================
   LOCAL TEST ONLY (127.0.0.1) — never run this on 172.23.10.39.

   Makes a [ScadaReport] database on this PC that looks enough like the server
   for Transport Monitoring to run against it:
     • the database itself
     • a stand-in SOI8_Operator_Name (the SOI8 login table) with test users,
       because the real one lives only on 172.23.10.39

   Test logins (local only):
     user TEST01  password -JdI1us8   (Permission 9 = admin)
     user TEST02  password -JdI1us8   (Permission 1)

   `npm run db:setup-local` runs this, then ../01_create_tables.sql and
   ../02_seed_master.sql, then turns on recording of demo GPS data.
   ============================================================================ */

IF DB_ID(N'ScadaReport') IS NULL
  CREATE DATABASE [ScadaReport];
GO

USE [ScadaReport];
GO

/* Same columns the SOI8 login reads (P00_login_page.js). */
IF OBJECT_ID(N'dbo.SOI8_Operator_Name', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.SOI8_Operator_Name (
    ID          INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    StrBarcode  NVARCHAR(50)  NOT NULL,
    StrOper     NVARCHAR(200) NULL,
    Password    NVARCHAR(100) NULL,
    Dept        NVARCHAR(100) NULL,
    Role        NVARCHAR(100) NULL,
    Permission  INT           NULL
  );
  INSERT INTO dbo.SOI8_Operator_Name (StrBarcode, StrOper, Password, Dept, Role, Permission) VALUES
    (N'TEST01', N'ผู้ทดสอบ (admin)', N'-JdI1us8', N'Automation', N'Admin', 9),
    (N'TEST02', N'ผู้ทดสอบ (user)',  N'-JdI1us8', N'Transport',  N'User',  1);
END
GO
