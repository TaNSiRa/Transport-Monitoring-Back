// "ทดสอบส่ง" buttons on the Settings page: one sample message per alert, built
// from the latest event the tracker recorded of that kind (so it shows real
// plates, drivers and customers), or from master data when there is none yet.
// Sent even while LINE is switched off, and logged as kind "test".

import { query } from '../db/pool.js';
import { getSettings } from '../settings/store.js';
import { listMaster, getMaster } from '../master/store.js';
import { listDrivers, driverOf } from '../master/drivers.js';
import { sendLine, validateLine } from './line.js';
import * as msg from './messages.js';
import { fromDb } from '../util/time.js';

const MIN = 60_000;

async function anyDriver() {
  const list = await listDrivers();
  return list.find((d) => d.active) ?? null;
}

async function dv(plate) {
  const d = (await driverOf(plate)) ?? null;
  return d ? { name: d.fullName, phone: d.phone } : null;
}

async function sampleCustomerDwell(s) {
  const T = s.get('customer_dwell_alert_min');
  const [v] = await query(
    `SELECT TOP 1 * FROM dbo.TRANSPORT_GEOFENCE_VISIT
     WHERE ISNULL(duration_min, DATEDIFF(minute, enter_time, DATEADD(hour, 7, SYSUTCDATETIME()))) >= @t
     ORDER BY id DESC`,
    { t: T },
  );
  if (v) {
    const enterAt = fromDb(v.enter_time);
    return msg.customerDwell({
      plate: v.plate, driver: await dv(v.plate), customerName: v.customer_name, customerCode: v.customer_code,
      lat: Number(v.lat), lng: Number(v.lng), enterAt, minutes: v.duration_min ?? Math.round((Date.now() - enterAt) / MIN),
      thresholdMin: T, distanceKm: getMaster(v.customer_code)?.distanceKm ?? null, demo: v.source === 'demo',
    });
  }
  const d = await anyDriver();
  const c = listMaster().find((x) => x.lat != null) ?? {};
  return msg.customerDwell({
    plate: d?.plate ?? 'ทดสอบ', driver: d ? { name: d.fullName, phone: d.phone } : null,
    customerName: c.name ?? 'ลูกค้าทดสอบ', customerCode: c.code ?? '-', lat: c.lat ?? 13.5443, lng: c.lng ?? 100.6661,
    enterAt: Date.now() - (T + 2) * MIN, minutes: T + 2, thresholdMin: T, distanceKm: c.distanceKm ?? null, demo: true,
  });
}

async function sampleOutside(s, level) {
  const l1 = s.get('outside_park_alert1_min');
  const limit = level === 2 ? s.get('outside_park_alert2_min') : l1;
  const [p] = await query(
    `SELECT TOP 1 * FROM dbo.TRANSPORT_PARKING WHERE alert_level >= @lv ORDER BY id DESC`,
    { lv: level },
  );
  if (p) {
    const startAt = fromDb(p.start_time);
    return msg.outsidePark({
      plate: p.plate, driver: await dv(p.plate), level, thresholdMin: limit, level1Min: l1, lat: Number(p.lat), lng: Number(p.lng),
      place: p.location_text, startAt, minutes: p.duration_min ?? Math.round((Date.now() - startAt) / MIN),
      demo: p.source === 'demo',
    });
  }
  const d = await anyDriver();
  return msg.outsidePark({
    plate: d?.plate ?? 'ทดสอบ', driver: d ? { name: d.fullName, phone: d.phone } : null, level, thresholdMin: limit, level1Min: l1,
    lat: 13.6205, lng: 100.7802, place: 'ข้างทาง · ถนนบางนา-ตราด กม.18 (ตัวอย่าง)',
    startAt: Date.now() - (limit + 1) * MIN, minutes: limit + 1, engine: 'ดับเครื่อง', demo: true,
  });
}

async function sampleTrip(s) {
  const [t] = await query("SELECT TOP 1 * FROM dbo.TRANSPORT_TRIP WHERE status = 'returned' ORDER BY id DESC");
  const base = {
    plantName: s.get('plant_name'),
    customerThresholdMin: s.get('customer_dwell_alert_min'),
    park2Min: s.get('outside_park_alert2_min'),
  };
  if (t) {
    const visits = await query('SELECT * FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE trip_id = @id ORDER BY enter_time', { id: t.id });
    const parks = await query('SELECT * FROM dbo.TRANSPORT_PARKING WHERE trip_id = @id ORDER BY start_time', { id: t.id });
    return msg.tripSummary({
      ...base,
      plate: t.plate, driver: await dv(t.plate), departAt: fromDb(t.depart_time), returnAt: fromDb(t.return_time),
      minutes: t.duration_min, distanceKm: t.distance_km == null ? null : Number(t.distance_km), demo: t.source === 'demo',
      visits: visits.map((x) => ({
        customerName: x.customer_name, enterAt: fromDb(x.enter_time), exitAt: fromDb(x.exit_time),
        minutes: x.duration_min ?? 0, delivered: !!x.delivered,
      })),
      parkings: parks.map((p) => ({
        place: p.location_text, lat: Number(p.lat), lng: Number(p.lng), startAt: fromDb(p.start_time),
        endAt: fromDb(p.end_time), minutes: p.duration_min ?? 0,
      })),
    });
  }
  const d = await anyDriver();
  const cs = listMaster().filter((x) => x.lat != null).slice(0, 2);
  const now = Date.now();
  return msg.tripSummary({
    ...base,
    plate: d?.plate ?? 'ทดสอบ', driver: d ? { name: d.fullName, phone: d.phone } : null,
    departAt: now - 300 * MIN, returnAt: now, minutes: 300, distanceKm: 142.6, demo: true,
    visits: cs.map((c, i) => ({
      customerName: c.name, enterAt: now - (240 - i * 90) * MIN, exitAt: now - (240 - i * 90 - (i ? 25 : 42)) * MIN,
      minutes: i ? 25 : 42, delivered: true,
    })),
    parkings: [{ place: 'ข้างทาง (ตัวอย่าง)', lat: 13.62, lng: 100.78, startAt: now - 120 * MIN, endAt: now - 100 * MIN, minutes: 20 }],
  });
}

export async function sendTestAlert(kind, { validateOnly = false } = {}) {
  const s = await getSettings();
  let m;
  if (kind === 'customer_dwell') m = await sampleCustomerDwell(s);
  else if (kind === 'outside_park_1') m = await sampleOutside(s, 1);
  else if (kind === 'outside_park_2') m = await sampleOutside(s, 2);
  else if (kind === 'trip_summary') m = await sampleTrip(s);
  else throw new RangeError('ไม่รู้จักประเภทข้อความ');
  m = { ...m, altText: `[ทดสอบ] ${m.altText}` };
  if (validateOnly) {
    const error = await validateLine(m);
    return { status: error ? 'invalid' : 'valid', error, preview: m.altText };
  }
  const r = await sendLine('test', m, { force: true });
  return { ...r, preview: m.altText };
}
