/* ============================================================================
   Transport Monitoring — tables in [ScadaReport]
   ----------------------------------------------------------------------------
   Run this once on the server (172.23.10.39) in SSMS, then 02_seed_master.sql.
   Safe to run again: every CREATE is guarded by "IF OBJECT_ID(...) IS NULL",
   nothing is dropped and no existing row is touched.

   All tables are new and start with TRANSPORT_. The SOI8 tables
   (SOI8_DEL_FNISP_DATA, SOI8_Operator_Name, …) are only ever read by this
   system — this script does not alter them.

   Times are stored in Bangkok local time (like GETDATE() on the SOI8 tables).
   ============================================================================ */

USE [ScadaReport];
GO

/* ── Master: drivers (plate → who drives it) ───────────────────────────────
   From data/Record List Vehicle plate_Chemical 8.xlsx. plate_key is the plate
   with spaces/dashes removed, used to match GPS plates (SIAMGPS) with SOI8
   plates (SOI8_DEL_FNISP_DATA.driver_plate) whatever their spelling.        */
IF OBJECT_ID(N'dbo.TRANSPORT_MASTER_DRIVER', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_MASTER_DRIVER (
    id            INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    seq           INT            NULL,
    company       NVARCHAR(50)   NULL,      -- STS / STS-JV  (หมายเหตุ2)
    title         NVARCHAR(20)   NULL,      -- นาย / นาง / …
    first_name    NVARCHAR(100)  NOT NULL,
    last_name     NVARCHAR(100)  NULL,
    plate         NVARCHAR(30)   NOT NULL,
    plate_key     NVARCHAR(30)   NOT NULL,
    vehicle_type  NVARCHAR(50)   NULL,      -- กระบะ 1 ตัน / 6 ล้อ / …
    license_type  NVARCHAR(50)   NULL,      -- ท.2 / ท.4 / ส่วนบุคคล
    license_no    NVARCHAR(50)   NULL,
    phone         NVARCHAR(100)  NULL,
    department    NVARCHAR(100)  NULL,      -- ส่วนงานเคมี ซ.8
    active        BIT            NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_DRIVER_active DEFAULT (1),
    updated_at    DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_DRIVER_updated DEFAULT (GETDATE()),
    updated_by    NVARCHAR(100)  NULL,
    CONSTRAINT UQ_TRANSPORT_MASTER_DRIVER_plate_key UNIQUE (plate_key)
  );
END
GO

/* ── Master: customers (delivery locations + geofence) ─────────────────────
   code = SOI8_DEL_FNISP_DATA.delivery_location_code. distance_km is the road
   distance from the chemical plant (ไทยปาร์คเกอร์ไรซิ่ง บางปู).              */
IF OBJECT_ID(N'dbo.TRANSPORT_MASTER_CUSTOMER', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_MASTER_CUSTOMER (
    code            NVARCHAR(20)   NOT NULL PRIMARY KEY,
    name            NVARCHAR(300)  NOT NULL,
    route           NVARCHAR(100)  NULL,    -- SOI8 route/area name
    customers       NVARCHAR(MAX)  NULL,    -- JSON array of cust_name billed here
    fo_count        INT            NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_CUSTOMER_fo DEFAULT (0),
    lat             DECIMAL(9,6)   NULL,
    lng             DECIMAL(9,6)   NULL,
    radius_m        INT            NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_CUSTOMER_radius DEFAULT (300),
    geo_source      NVARCHAR(10)   NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_CUSTOMER_geo DEFAULT ('none'), -- osm|area|manual|none
    osm_name        NVARCHAR(500)  NULL,
    distance_km     DECIMAL(8,2)   NULL,    -- road distance from the plant
    duration_min    INT            NULL,    -- driving time from the plant
    distance_source NVARCHAR(10)   NULL,    -- road | straight
    active          BIT            NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_CUSTOMER_active DEFAULT (1),
    created_at      DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_CUSTOMER_created DEFAULT (GETDATE()),
    updated_at      DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_MASTER_CUSTOMER_updated DEFAULT (GETDATE()),
    updated_by      NVARCHAR(100)  NULL
  );
END
GO

/* ── Settings (thresholds, plant position, LINE on/off) ───────────────────
   Edited from the Settings page. The LINE channel token is NOT here — it
   stays in backend/.env.                                                    */
IF OBJECT_ID(N'dbo.TRANSPORT_SETTING', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_SETTING (
    setting_key   NVARCHAR(60)   NOT NULL PRIMARY KEY,
    setting_value NVARCHAR(500)  NULL,
    updated_at    DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_SETTING_updated DEFAULT (GETDATE()),
    updated_by    NVARCHAR(100)  NULL
  );
END
GO

/* ── Trips: leaving the plant radius → coming back into it ─────────────── */
IF OBJECT_ID(N'dbo.TRANSPORT_TRIP', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_TRIP (
    id              BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    vehicle_id      INT            NOT NULL,   -- SIAMGPS vehicleInfo._id
    plate           NVARCHAR(30)   NOT NULL,
    driver_name     NVARCHAR(200)  NULL,
    trip_date       DATE           NOT NULL,
    depart_time     DATETIME2(0)   NOT NULL,
    return_time     DATETIME2(0)   NULL,
    status          NVARCHAR(10)   NOT NULL,   -- out | returned
    distance_km     DECIMAL(9,2)   NULL,
    duration_min    INT            NULL,
    start_mileage   BIGINT         NULL,       -- metres, from the tracker
    end_mileage     BIGINT         NULL,
    summary_sent_at DATETIME2(0)   NULL,
    source          NVARCHAR(10)   NOT NULL,   -- live | demo
    created_at      DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_TRIP_created DEFAULT (GETDATE())
  );
  CREATE INDEX IX_TRANSPORT_TRIP_date ON dbo.TRANSPORT_TRIP (trip_date, plate);
END
GO

/* ── Customer visits: entering → leaving a customer's radius ────────────────
   enter + exit = delivered. alert_sent_at is set when the "over N minutes at
   the customer" LINE alert went out.                                       */
IF OBJECT_ID(N'dbo.TRANSPORT_GEOFENCE_VISIT', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_GEOFENCE_VISIT (
    id             BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    trip_id        BIGINT         NULL,
    vehicle_id     INT            NOT NULL,
    plate          NVARCHAR(30)   NOT NULL,
    driver_name    NVARCHAR(200)  NULL,
    customer_code  NVARCHAR(20)   NOT NULL,
    customer_name  NVARCHAR(300)  NULL,
    enter_time     DATETIME2(0)   NOT NULL,
    exit_time      DATETIME2(0)   NULL,
    duration_min   INT            NULL,
    delivered      BIT            NOT NULL CONSTRAINT DF_TRANSPORT_GEOFENCE_VISIT_delivered DEFAULT (0),
    lat            DECIMAL(9,6)   NULL,
    lng            DECIMAL(9,6)   NULL,
    alert_sent_at  DATETIME2(0)   NULL,
    source         NVARCHAR(10)   NOT NULL,
    created_at     DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_GEOFENCE_VISIT_created DEFAULT (GETDATE())
  );
  CREATE INDEX IX_TRANSPORT_GEOFENCE_VISIT_enter ON dbo.TRANSPORT_GEOFENCE_VISIT (enter_time, plate);
  CREATE INDEX IX_TRANSPORT_GEOFENCE_VISIT_trip ON dbo.TRANSPORT_GEOFENCE_VISIT (trip_id);
END
GO

/* ── Parking outside any customer (and outside the plant) ───────────────────
   Only stops that reach the first alert threshold (15 min) are kept.
   alert_level: 1 = passed the first threshold, 2 = passed the second.      */
IF OBJECT_ID(N'dbo.TRANSPORT_PARKING', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_PARKING (
    id             BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    trip_id        BIGINT         NULL,
    vehicle_id     INT            NOT NULL,
    plate          NVARCHAR(30)   NOT NULL,
    driver_name    NVARCHAR(200)  NULL,
    start_time     DATETIME2(0)   NOT NULL,
    end_time       DATETIME2(0)   NULL,
    duration_min   INT            NULL,
    lat            DECIMAL(9,6)   NULL,
    lng            DECIMAL(9,6)   NULL,
    location_text  NVARCHAR(500)  NULL,     -- SIAMGPS geoLocation.sGeo
    alert_level    INT            NOT NULL CONSTRAINT DF_TRANSPORT_PARKING_level DEFAULT (0),
    alert1_sent_at DATETIME2(0)   NULL,
    alert2_sent_at DATETIME2(0)   NULL,
    source         NVARCHAR(10)   NOT NULL,
    created_at     DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_PARKING_created DEFAULT (GETDATE())
  );
  CREATE INDEX IX_TRANSPORT_PARKING_start ON dbo.TRANSPORT_PARKING (start_time, plate);
  CREATE INDEX IX_TRANSPORT_PARKING_trip ON dbo.TRANSPORT_PARKING (trip_id);
END
GO

/* ── Every LINE message (sent, failed, or held back while LINE is off) ─── */
IF OBJECT_ID(N'dbo.TRANSPORT_LINE_LOG', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_LINE_LOG (
    id         BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    created_at DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_LINE_LOG_created DEFAULT (GETDATE()),
    kind       NVARCHAR(30)   NOT NULL,  -- customer_dwell | outside_park_1 | outside_park_2 | trip_summary | test
    plate      NVARCHAR(30)   NULL,
    ref_id     BIGINT         NULL,      -- visit / parking / trip id
    status     NVARCHAR(20)   NOT NULL,  -- sent | failed | disabled | skipped
    error      NVARCHAR(1000) NULL,
    message    NVARCHAR(MAX)  NULL       -- the text (alt text) of the message
  );
  CREATE INDEX IX_TRANSPORT_LINE_LOG_created ON dbo.TRANSPORT_LINE_LOG (created_at);
END
GO

/* ── Tracker bookmark: the last GPS record handled per vehicle ─────────────
   Lets a restarted backend carry on from where it stopped.                 */
IF OBJECT_ID(N'dbo.TRANSPORT_TRACKER_STATE', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_TRACKER_STATE (
    vehicle_id  INT            NOT NULL PRIMARY KEY,
    plate       NVARCHAR(30)   NULL,
    last_time   DATETIME2(0)   NOT NULL,
    state       NVARCHAR(MAX)  NULL,
    updated_at  DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_TRACKER_STATE_updated DEFAULT (GETDATE())
  );
END
GO

/* ── Tracker lease: only one backend at a time records events ──────────────
   A second backend on the same database (another port, another machine)
   waits on standby instead of writing every trip, visit and LINE alert
   again. The holder renews expires_at on every tick; if it stops, another
   backend takes over once it expires.                                      */
IF OBJECT_ID(N'dbo.TRANSPORT_TRACKER_LEASE', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TRANSPORT_TRACKER_LEASE (
    id          TINYINT        NOT NULL PRIMARY KEY,
    owner       NVARCHAR(200)  NOT NULL,
    expires_at  DATETIME2(0)   NOT NULL,
    updated_at  DATETIME2(0)   NOT NULL CONSTRAINT DF_TRANSPORT_TRACKER_LEASE_updated DEFAULT (GETDATE())
  );
END
GO
