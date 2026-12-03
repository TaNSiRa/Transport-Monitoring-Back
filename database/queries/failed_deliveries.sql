/* ============================================================================
   Transport Monitoring — ลูกค้าที่ "ส่งไม่สำเร็จ" (รถไม่ได้เข้ารัศมีลูกค้า) รายวัน
   ----------------------------------------------------------------------------
   รันใน SSMS บน 172.23.10.39 · ฐาน [ScadaReport]
   อ่านอย่างเดียว (SELECT) — ไม่แก้ตาราง SOI8 หรือ TRANSPORT_* ใด ๆ
   ใช้แค่ตารางชั่วคราว #fail_check ใน tempdb ซึ่งหายไปเองเมื่อปิดหน้าต่าง query

   วิธีใช้: แก้ @from / @to ด้านล่าง แล้วกด Execute (F5) ทั้งไฟล์
     ผลลัพธ์ชุดที่ 1 = รายการลูกค้าที่ส่งไม่สำเร็จ (1 แถว = 1 FO × 1 ลูกค้า)
     ผลลัพธ์ชุดที่ 2 = สรุปรายวัน (แผน / สำเร็จ / ไม่สำเร็จ)

   นิยาม
     แผนส่งของ  = SOI8_DEL_FNISP_DATA ของวัน delivery_date นั้น ไม่รวม MOT "Customer"
                  (ลูกค้ามารับเอง) · จุดแวะ = FO × cust_no (ลูกค้าในใบ invoice)
     ส่งสำเร็จ   = มีแถวใน TRANSPORT_GEOFENCE_VISIT ของ cust_no นั้น วันเดียวกัน
                  ที่ delivered = 1 (เข้ารัศมีแล้วออก และอยู่ในรัศมีนานพอ)
                  นับรถคันไหนก็ได้ที่เข้าไป
     ส่งไม่สำเร็จ = ไม่มีแถวแบบข้างบน → ดูเหตุผลที่คอลัมน์ reason_code
   ============================================================================ */

USE [ScadaReport];
SET NOCOUNT ON;

/* ── แก้ตรงนี้ ─────────────────────────────────────────────────────────────── */
DECLARE @from        DATE         = CAST(GETDATE() AS DATE);  -- วันแรก  เช่น '2026-12-01'
DECLARE @to          DATE         = @from;                    -- วันสุดท้าย (วันเดียว = เท่ากับ @from)
DECLARE @only_failed BIT          = 1;                        -- 1 = เฉพาะที่ไม่สำเร็จ · 0 = ทุกจุด
DECLARE @near_m      INT          = 1000;                     -- จอดใกล้ลูกค้าไม่เกินกี่เมตร ถึงสงสัยว่าหมุดผิด
DECLARE @source      NVARCHAR(10) = N'live';                  -- live = GPS จริง (อย่าแก้)
/* ───────────────────────────────────────────────────────────────────────── */

IF OBJECT_ID('tempdb..#fail_check') IS NOT NULL DROP TABLE #fail_check;

WITH plan_rows AS (
  -- แผนส่งของจาก SOI8 (1 แถว = 1 บรรทัดสินค้า)
  SELECT
    CAST(d.delivery_date AS DATE)                                                       AS delivery_day,
    LTRIM(RTRIM(CAST(d.fo_id        AS NVARCHAR(30))))  COLLATE DATABASE_DEFAULT       AS fo_id,
    LTRIM(RTRIM(CAST(d.cust_no      AS NVARCHAR(20))))  COLLATE DATABASE_DEFAULT       AS cust_no,
    CAST(d.cust_name    AS NVARCHAR(300))               COLLATE DATABASE_DEFAULT       AS cust_name,
    LTRIM(RTRIM(CAST(d.driver_plate AS NVARCHAR(30))))  COLLATE DATABASE_DEFAULT       AS driver_plate,
    CAST(d.driver_name  AS NVARCHAR(200))               COLLATE DATABASE_DEFAULT       AS driver_name,
    CAST(d.route_name   AS NVARCHAR(100))               COLLATE DATABASE_DEFAULT       AS route_name,
    CAST(d.carrier_name AS NVARCHAR(200))               COLLATE DATABASE_DEFAULT       AS carrier_name,
    CAST(d.mot_name     AS NVARCHAR(100))               COLLATE DATABASE_DEFAULT       AS mot_name,
    d.fo_complete_time,
    d.invoice_no
  FROM dbo.SOI8_DEL_FNISP_DATA d WITH (NOLOCK)
  WHERE CAST(d.delivery_date AS DATE) BETWEEN @from AND @to
    AND LOWER(LTRIM(RTRIM(ISNULL(CAST(d.mot_name AS NVARCHAR(100)), N'')))) <> N'customer'
    AND NULLIF(LTRIM(RTRIM(CAST(d.cust_no AS NVARCHAR(20)))), N'') IS NOT NULL
),
stops AS (
  -- จุดแวะ = FO × ลูกค้า
  SELECT
    delivery_day, fo_id, cust_no,
    MAX(cust_name)        AS cust_name,
    MAX(driver_plate)     AS driver_plate,
    MAX(driver_name)      AS driver_name,
    MAX(route_name)       AS route_name,
    MAX(carrier_name)     AS carrier_name,
    MAX(mot_name)         AS mot_name,
    MIN(fo_complete_time) AS fo_release_time,
    COUNT(DISTINCT invoice_no) AS invoices
  FROM plan_rows
  GROUP BY delivery_day, fo_id, cust_no
)
SELECT
  s.delivery_day,
  s.fo_id,
  s.cust_no,
  s.cust_name,
  s.route_name,
  s.driver_plate,
  s.driver_name,
  s.carrier_name,
  s.mot_name,
  s.fo_release_time,
  s.invoices,
  -- ข้อมูลลูกค้าใน Master (รัศมี geofence)
  m.lat            AS cust_lat,
  m.lng            AS cust_lng,
  m.radius_m,
  m.geo_source,                                  -- google | osm | manual | area (ตำแหน่งโดยประมาณ) | none
  m.distance_km    AS cust_distance_km,
  -- ผลจาก GPS
  ok.plate         AS delivered_by_plate,
  ok.enter_time    AS delivered_enter_time,
  ok.exit_time     AS delivered_exit_time,
  ok.duration_min  AS delivered_minutes,
  inside.plate     AS inside_plate,
  inside.enter_time AS inside_since,
  trip.plate       AS gps_plate,
  trip.depart_time AS gps_first_depart,
  trip.trips       AS gps_trips,
  park.dist_m      AS nearest_park_m,
  park.start_time  AS nearest_park_time,
  park.duration_min AS nearest_park_minutes,
  park.location_text AS nearest_park_place,
  st.status,
  st.reason_code,
  st.reason_th
INTO #fail_check
FROM stops s
CROSS APPLY (
  -- ทะเบียนแบบไม่มีช่องว่าง/ขีด/จุด ไว้เทียบกับทะเบียนจาก GPS
  SELECT REPLACE(REPLACE(REPLACE(UPPER(ISNULL(s.driver_plate, N'')), N' ', N''), N'-', N''), N'.', N'') AS pk
) sp
LEFT JOIN dbo.TRANSPORT_MASTER_CUSTOMER m
  ON m.code = s.cust_no
OUTER APPLY (
  -- ส่งสำเร็จ: เข้าแล้วออกจากรัศมีลูกค้า (รถคันไหนก็ได้) ในวันนั้น
  SELECT TOP (1) v.plate, v.enter_time, v.exit_time, v.duration_min
  FROM dbo.TRANSPORT_GEOFENCE_VISIT v
  WHERE v.customer_code = s.cust_no
    AND v.delivered = 1
    AND v.source = @source
    AND v.enter_time >= CAST(s.delivery_day AS DATETIME2(0))
    AND v.enter_time <  DATEADD(DAY, 1, CAST(s.delivery_day AS DATETIME2(0)))
  ORDER BY v.enter_time
) ok
OUTER APPLY (
  -- เข้ารัศมีแล้วแต่ยังไม่ออก (หรือ tracker ยังไม่ได้ปิดรายการ)
  SELECT TOP (1) v.plate, v.enter_time
  FROM dbo.TRANSPORT_GEOFENCE_VISIT v
  WHERE v.customer_code = s.cust_no
    AND v.exit_time IS NULL
    AND v.source = @source
    AND v.enter_time >= CAST(s.delivery_day AS DATETIME2(0))
    AND v.enter_time <  DATEADD(DAY, 1, CAST(s.delivery_day AS DATETIME2(0)))
  ORDER BY v.enter_time
) inside
OUTER APPLY (
  -- รถทะเบียนนี้มีเที่ยวใน GPS วันนั้นไหม
  SELECT TOP (1) t.plate, t.depart_time,
         COUNT(*) OVER () AS trips
  FROM dbo.TRANSPORT_TRIP t
  WHERE sp.pk <> N''
    AND t.trip_date = s.delivery_day
    AND t.source = @source
    AND (     REPLACE(REPLACE(REPLACE(UPPER(t.plate), N' ', N''), N'-', N''), N'.', N'') LIKE sp.pk + N'%'
          OR  sp.pk LIKE REPLACE(REPLACE(REPLACE(UPPER(t.plate), N' ', N''), N'-', N''), N'.', N'') + N'%')
  ORDER BY t.depart_time
) trip
OUTER APPLY (
  -- จุดจอด (นอกรัศมีลูกค้า, เกิน 15 นาที) ของรถคันนี้ที่ใกล้หมุดลูกค้าที่สุดในวันนั้น
  SELECT TOP (1) p.start_time, p.duration_min, p.location_text,
         CAST(geography::Point(p.lat, p.lng, 4326).STDistance(geography::Point(m.lat, m.lng, 4326)) AS INT) AS dist_m
  FROM dbo.TRANSPORT_PARKING p
  WHERE sp.pk <> N''
    AND m.lat IS NOT NULL AND m.lng IS NOT NULL
    AND p.lat IS NOT NULL AND p.lng IS NOT NULL
    AND p.source = @source
    AND p.start_time >= CAST(s.delivery_day AS DATETIME2(0))
    AND p.start_time <  DATEADD(DAY, 1, CAST(s.delivery_day AS DATETIME2(0)))
    AND (     REPLACE(REPLACE(REPLACE(UPPER(p.plate), N' ', N''), N'-', N''), N'.', N'') LIKE sp.pk + N'%'
          OR  sp.pk LIKE REPLACE(REPLACE(REPLACE(UPPER(p.plate), N' ', N''), N'-', N''), N'.', N'') + N'%')
  ORDER BY dist_m
) park
CROSS APPLY (
  SELECT
    CASE WHEN ok.enter_time IS NOT NULL THEN N'SUCCESS' ELSE N'FAILED' END AS status,
    CASE
      WHEN ok.enter_time IS NOT NULL                 THEN N'OK'
      WHEN m.code IS NULL                            THEN N'NO_MASTER'
      WHEN m.active = 0                              THEN N'INACTIVE'
      WHEN m.lat IS NULL OR m.lng IS NULL            THEN N'NO_PIN'
      WHEN inside.enter_time IS NOT NULL             THEN N'STILL_INSIDE'
      WHEN trip.plate IS NULL                        THEN N'NO_GPS_TRIP'
      WHEN park.dist_m IS NOT NULL AND park.dist_m <= @near_m THEN N'PARKED_NEAR'
      ELSE                                                N'NOT_ENTERED'
    END AS reason_code,
    CASE
      WHEN ok.enter_time IS NOT NULL                 THEN N'ส่งสำเร็จ'
      WHEN m.code IS NULL                            THEN N'ลูกค้าไม่อยู่ใน Master — ระบบไม่มีรัศมีให้ตรวจ (เพิ่มในหน้า ลูกค้า)'
      WHEN m.active = 0                              THEN N'ลูกค้าถูกปิดใช้งานใน Master — ระบบไม่ตรวจรัศมี'
      WHEN m.lat IS NULL OR m.lng IS NULL            THEN N'ลูกค้ายังไม่มีหมุด — ระบบไม่ตรวจรัศมี'
      WHEN inside.enter_time IS NOT NULL             THEN N'เข้ารัศมีแล้วแต่ยังไม่ออก (ยังอยู่ที่ลูกค้า / GPS ขาดหาย / backend หยุดบันทึก)'
      WHEN trip.plate IS NULL                        THEN N'ไม่พบเที่ยวรถทะเบียนนี้ใน GPS วันนั้น (รถไม่ได้ออก / ทะเบียนใน SOI8 ไม่ตรงกับ GPS / ไม่มีกล่อง GPS)'
      WHEN park.dist_m IS NOT NULL AND park.dist_m <= @near_m
                                                     THEN N'รถจอดห่างหมุดลูกค้า ' + CAST(park.dist_m AS NVARCHAR(10)) + N' ม. แต่อยู่นอกรัศมี — หมุดหรือรัศมีน่าจะผิด'
      WHEN m.geo_source = N'area'                    THEN N'ไม่ได้เข้ารัศมีลูกค้า — หมุดเป็นตำแหน่งโดยประมาณ ควรตรวจหมุดก่อน'
      ELSE                                                N'ไม่ได้เข้ารัศมีลูกค้า'
    END AS reason_th
) st;

/* ── ผลลัพธ์ชุดที่ 1: รายการ ───────────────────────────────────────────────── */
SELECT
  delivery_day      AS [วันที่ส่ง],
  status            AS [สถานะ],
  reason_code,
  reason_th         AS [เหตุผล],
  cust_no           AS [รหัสลูกค้า],
  cust_name         AS [ลูกค้า],
  route_name        AS [เส้นทาง],
  fo_id             AS [FO],
  invoices          AS [จำนวน invoice],
  driver_plate      AS [ทะเบียน (SOI8)],
  driver_name       AS [คนขับ],
  carrier_name      AS [บริษัทรถ],
  fo_release_time   AS [ปล่อยรถ],
  gps_plate         AS [ทะเบียน (GPS)],
  gps_first_depart  AS [ออกโรงงาน],
  gps_trips         AS [จำนวนเที่ยว],
  cust_lat, cust_lng, radius_m AS [รัศมี (ม.)], geo_source,
  nearest_park_m    AS [จอดใกล้สุด (ม.)],
  nearest_park_time AS [เวลาที่จอด],
  nearest_park_minutes AS [จอดกี่นาที],
  nearest_park_place AS [สถานที่จอด],
  inside_plate, inside_since,
  delivered_by_plate, delivered_enter_time, delivered_exit_time, delivered_minutes
FROM #fail_check
WHERE @only_failed = 0 OR status = N'FAILED'
ORDER BY delivery_day, status, reason_code, route_name, cust_name, fo_id;

/* ── ผลลัพธ์ชุดที่ 2: สรุปรายวัน ───────────────────────────────────────────── */
SELECT
  delivery_day                                              AS [วันที่ส่ง],
  COUNT(*)                                                  AS [จุดแวะตามแผน],
  SUM(CASE WHEN status = N'SUCCESS' THEN 1 ELSE 0 END)      AS [สำเร็จ],
  SUM(CASE WHEN status = N'FAILED'  THEN 1 ELSE 0 END)      AS [ไม่สำเร็จ],
  CAST(100.0 * SUM(CASE WHEN status = N'SUCCESS' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0) AS DECIMAL(5,1)) AS [% สำเร็จ],
  SUM(CASE WHEN reason_code = N'NOT_ENTERED'  THEN 1 ELSE 0 END) AS [ไม่ได้เข้ารัศมี],
  SUM(CASE WHEN reason_code = N'PARKED_NEAR'  THEN 1 ELSE 0 END) AS [จอดใกล้แต่นอกรัศมี],
  SUM(CASE WHEN reason_code = N'STILL_INSIDE' THEN 1 ELSE 0 END) AS [ยังไม่ออกจากรัศมี],
  SUM(CASE WHEN reason_code = N'NO_GPS_TRIP'  THEN 1 ELSE 0 END) AS [ไม่มีข้อมูล GPS],
  SUM(CASE WHEN reason_code IN (N'NO_MASTER', N'INACTIVE', N'NO_PIN') THEN 1 ELSE 0 END) AS [Master ไม่พร้อม]
FROM #fail_check
GROUP BY delivery_day
ORDER BY delivery_day;

DROP TABLE #fail_check;
