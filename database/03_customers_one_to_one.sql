/* Transport Monitoring — one customer per delivery location
   ---------------------------------------------------------------------------
   Sets TRANSPORT_MASTER_CUSTOMER.customers ("ลูกค้าที่ส่งของที่จุดนี้") to
   just the location's own name, dropping the other cust_name values SOI8
   had billed there. Touches only that column (not updated_at/updated_by).

   Safe to run more than once: rows already 1:1 are left alone.
   Run in SSMS on ScadaReport after 01 and 02.                               */
SET NOCOUNT ON;
GO

DECLARE @n INT;

UPDATE dbo.TRANSPORT_MASTER_CUSTOMER
   SET customers = N'["' + STRING_ESCAPE(name, 'json') + N'"]'
 WHERE customers IS NULL
    OR customers <> N'["' + STRING_ESCAPE(name, 'json') + N'"]';

SET @n = @@ROWCOUNT;
PRINT N'customers 1:1 — แก้ ' + CAST(@n AS NVARCHAR(10)) + N' จุดส่งของ';
GO
