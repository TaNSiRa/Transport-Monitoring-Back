/* ============================================================================
   Transport Monitoring — customer / plant area drawn on the map (2026-12-17)
   ---------------------------------------------------------------------------
   Run once in SSMS on 172.23.10.39 after 01–06 (safe to run again).

   A circle around the pin spills onto the road when the pin is not in the
   middle of the customer's site. The office can now draw the site's outline
   on the ลูกค้า page instead:

     area_polygon  JSON [[lat, lng], …] — 3 or more corners, in order.
                   NULL = no outline: the geofence uses radius_m as before.

   A customer with an outline is "reached" when the truck is inside the
   outline; radius_m is then only kept for when the outline is removed.

   The plant can have an outline too: setting plant_area (same JSON) replaces
   plant_radius_m for "left the plant / back at the plant". Up to 60 corners
   do not fit TRANSPORT_SETTING.setting_value NVARCHAR(500), so the column
   becomes NVARCHAR(MAX).
   ============================================================================ */

USE [ScadaReport];
GO
SET NOCOUNT ON;
GO

IF COL_LENGTH(N'dbo.TRANSPORT_MASTER_CUSTOMER', N'area_polygon') IS NULL
  ALTER TABLE dbo.TRANSPORT_MASTER_CUSTOMER ADD area_polygon NVARCHAR(MAX) NULL;
GO

IF EXISTS (SELECT 1 FROM sys.columns
           WHERE object_id = OBJECT_ID(N'dbo.TRANSPORT_SETTING') AND name = N'setting_value' AND max_length <> -1)
  ALTER TABLE dbo.TRANSPORT_SETTING ALTER COLUMN setting_value NVARCHAR(MAX) NULL;
GO
