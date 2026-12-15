/* ============================================================================
   Transport Monitoring — go live with the real SIAMGPS feed (2026-12-15)
   ---------------------------------------------------------------------------
   Run once in SSMS on 172.23.10.39 after 01–05 (safe to run again):

     1. drivers: the list of 2026-12-15, 13 drivers (บร-4577 / สุก บุญเหมาะ
        leaves the list) — and 3ฒง-3854 becomes 2ฒง-3854, the spelling SOI8
        (driver_plate) and SIAMGPS (_vehiPlateNo) both use, so the truck
        matches its driver
     2. the setting record_demo_data is gone (there is no demo GPS any more);
        visit_min_minutes 2 → 5: real trucks crossing an estate pass through
        neighbouring customers' circles for 2–4 minutes without unloading
     3. every row the tracker recorded from the demo GPS (source = 'demo')
        is deleted, so Summary, Truck delivery and the LINE log show real
        trips only
     4. the tracker's bookmarks are cleared ONLY while nothing live has been
        recorded yet — it then starts afresh from today's midnight with the
        real trucks
   ============================================================================ */

USE [ScadaReport];
GO
SET NOCOUNT ON;
GO

/* ── 1. drivers ── */
IF EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'3ฒง3854')
   AND NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'2ฒง3854')
  UPDATE dbo.TRANSPORT_MASTER_DRIVER SET plate = N'2ฒง-3854', plate_key = N'2ฒง3854' WHERE plate_key = N'3ฒง3854';
DELETE FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key IN (N'บร4577', N'3ฒง3854');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 1, company = N'STS-JV', title = N'นาย', first_name = N'นพดล', last_name = N'พ้นความทุกข์', plate = N'ยข-4270', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00216/2004', phone = N'099-1167531', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'ยข4270';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'ยข4270') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (1, N'STS-JV', N'นาย', N'นพดล', N'พ้นความทุกข์', N'ยข-4270', N'ยข4270', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00216/2004', N'099-1167531', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 2, company = N'STS-JV', title = N'นาย', first_name = N'ณัฐพงศ์', last_name = N'ภูมิสวัสดิ์', plate = N'ฒญ-5273', vehicle_type = N'กระบะ 1 ตัน', license_type = N'ท.2', license_no = N'SPK/00444/2026', phone = N'080-0856011', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'ฒญ5273';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'ฒญ5273') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (2, N'STS-JV', N'นาย', N'ณัฐพงศ์', N'ภูมิสวัสดิ์', N'ฒญ-5273', N'ฒญ5273', N'กระบะ 1 ตัน', N'ท.2', N'SPK/00444/2026', N'080-0856011', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 3, company = N'STS-JV', title = N'นาย', first_name = N'สุรพล', last_name = N'แผ่นทอง', plate = N'บต-8316', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00090/2014', phone = N'097-2024515', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'บต8316';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'บต8316') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (3, N'STS-JV', N'นาย', N'สุรพล', N'แผ่นทอง', N'บต-8316', N'บต8316', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00090/2014', N'097-2024515', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 4, company = N'STS-JV', title = N'นาย', first_name = N'วุฒิศักดิ์', last_name = N'อังคะนาวิน', plate = N'ผท-3236', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00264/2017', phone = N'081-9458626', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'ผท3236';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'ผท3236') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (4, N'STS-JV', N'นาย', N'วุฒิศักดิ์', N'อังคะนาวิน', N'ผท-3236', N'ผท3236', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00264/2017', N'081-9458626', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 5, company = N'STS', title = N'นาย', first_name = N'ต้อยติ่ง', last_name = N'แก้วสีคร้าม', plate = N'71-1363', vehicle_type = N'6 ล้อ', license_type = N'ท.4', license_no = N'SPK/00281/2018', phone = N'089-0295422', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'711363';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'711363') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (5, N'STS', N'นาย', N'ต้อยติ่ง', N'แก้วสีคร้าม', N'71-1363', N'711363', N'6 ล้อ', N'ท.4', N'SPK/00281/2018', N'089-0295422', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 6, company = N'STS', title = N'นาย', first_name = N'ประจวบ', last_name = N'สุจริต', plate = N'73-2538', vehicle_type = N'6 ล้อ', license_type = N'ท.4', license_no = N'SPK/00541/2018', phone = N'098-3728509', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'732538';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'732538') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (6, N'STS', N'นาย', N'ประจวบ', N'สุจริต', N'73-2538', N'732538', N'6 ล้อ', N'ท.4', N'SPK/00541/2018', N'098-3728509', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 7, company = N'STS', title = N'นาย', first_name = N'นิมิตร', last_name = N'ช้างปาน', plate = N'72-5487', vehicle_type = N'6 ล้อ', license_type = N'ท.4', license_no = N'SPK/00395/2009', phone = N'082-1704231', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'725487';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'725487') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (7, N'STS', N'นาย', N'นิมิตร', N'ช้างปาน', N'72-5487', N'725487', N'6 ล้อ', N'ท.4', N'SPK/00395/2009', N'082-1704231', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 8, company = N'STS', title = N'นาย', first_name = N'ทวีศักดิ์', last_name = N'คำมี', plate = N'72-6364', vehicle_type = N'10 ล้อ', license_type = N'ท.4', license_no = N'SPK/00679/2018', phone = N'063-3515810', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'726364';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'726364') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (8, N'STS', N'นาย', N'ทวีศักดิ์', N'คำมี', N'72-6364', N'726364', N'10 ล้อ', N'ท.4', N'SPK/00679/2018', N'063-3515810', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 9, company = N'STS-JV', title = N'นาย', first_name = N'ธนวัฒน์', last_name = N'พัดศรี', plate = N'2ฒง-3854', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00585/2015', phone = N'080-5594946', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'2ฒง3854';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'2ฒง3854') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (9, N'STS-JV', N'นาย', N'ธนวัฒน์', N'พัดศรี', N'2ฒง-3854', N'2ฒง3854', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00585/2015', N'080-5594946', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 10, company = N'STS-JV', title = N'นาย', first_name = N'เทวัญ', last_name = N'ภู่วิเศษ', plate = N'ยฉ-2788', vehicle_type = N'กระบะ 1 ตัน', license_type = N'ส่วนบุคคล', license_no = N'65008454', phone = N'095-8532408,0994294201', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'ยฉ2788';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'ยฉ2788') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (10, N'STS-JV', N'นาย', N'เทวัญ', N'ภู่วิเศษ', N'ยฉ-2788', N'ยฉ2788', N'กระบะ 1 ตัน', N'ส่วนบุคคล', N'65008454', N'095-8532408,0994294201', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 11, company = N'STS-JV', title = N'นาย', first_name = N'นันทวัฒน์', last_name = N'ชมวิหก', plate = N'ยข-1520', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00481/2016', phone = N'095-4900999/ 096-9755211', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'ยข1520';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'ยข1520') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (11, N'STS-JV', N'นาย', N'นันทวัฒน์', N'ชมวิหก', N'ยข-1520', N'ยข1520', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00481/2016', N'095-4900999/ 096-9755211', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 12, company = N'STS-JV', title = N'นาย', first_name = N'อนันต์', last_name = N'พ้นความทุกข์', plate = N'บล-133', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00626/2025', phone = N'091-7381595', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'บล133';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'บล133') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (12, N'STS-JV', N'นาย', N'อนันต์', N'พ้นความทุกข์', N'บล-133', N'บล133', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00626/2025', N'091-7381595', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
UPDATE dbo.TRANSPORT_MASTER_DRIVER SET seq = 13, company = N'STS-JV', title = N'นาย', first_name = N'เกียรติศักดิ์', last_name = N'จูมเพชร', plate = N'3ฒฆ-9073', vehicle_type = N'กระบะ 2 ตัน', license_type = N'ท.4', license_no = N'SPK/00675/2025', phone = N'099-4417785', department = N'ส่วนงานเคมี ซ.8', active = 1, updated_at = GETDATE(), updated_by = N'go-live 2026-12-15' WHERE plate_key = N'3ฒฆ9073';
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = N'3ฒฆ9073') INSERT INTO dbo.TRANSPORT_MASTER_DRIVER (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, updated_by) VALUES (13, N'STS-JV', N'นาย', N'เกียรติศักดิ์', N'จูมเพชร', N'3ฒฆ-9073', N'3ฒฆ9073', N'กระบะ 2 ตัน', N'ท.4', N'SPK/00675/2025', N'099-4417785', N'ส่วนงานเคมี ซ.8', N'go-live 2026-12-15');
GO

/* ── 2. settings ── */
DELETE FROM dbo.TRANSPORT_SETTING WHERE setting_key = N'record_demo_data';
UPDATE dbo.TRANSPORT_SETTING SET setting_value = N'5', updated_at = GETDATE(), updated_by = N'go-live 2026-12-15'
 WHERE setting_key = N'visit_min_minutes' AND setting_value = N'2';
GO

/* ── 3. demo rows ── */
DELETE FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE source = N'demo';
DELETE FROM dbo.TRANSPORT_PARKING WHERE source = N'demo';
DELETE FROM dbo.TRANSPORT_TRIP WHERE source = N'demo';
GO

/* ── 4. tracker bookmarks (first go-live only) ── */
IF NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_TRIP WHERE source = N'live')
   AND NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE source = N'live')
   AND NOT EXISTS (SELECT 1 FROM dbo.TRANSPORT_PARKING WHERE source = N'live')
  DELETE FROM dbo.TRANSPORT_TRACKER_STATE;
GO

DECLARE @d INT = (SELECT COUNT(*) FROM dbo.TRANSPORT_MASTER_DRIVER);
PRINT N'Transport Monitoring go-live done: ' + CAST(@d AS NVARCHAR(10)) + N' drivers';
GO
