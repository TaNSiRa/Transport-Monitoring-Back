// The Summary page: what the tracker recorded, grouped by day (chosen range),
// month or year (whole history). Charts cover every bucket; KPIs and tables
// cover the focused bucket (the bar the user tapped). Rows export to Excel.
//
//   customerDwell  time at a customer (enter → exit) — only visits over the
//                  overstay threshold (30 min by default)
//   outsidePark    parking outside every customer over 15 / 30 min
//   trips          trips per bucket, distance, time
//   byTruck        one line per truck
//   topCustomers   customers where trucks wait longest

import ExcelJS from 'exceljs';
import { query } from '../db/pool.js';
import { getSettings } from '../settings/store.js';
import { getMaster } from '../master/store.js';
import { toDb, fromDb, thaiDateTime } from '../util/time.js';

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '');
const DAY = 86_400_000;
const GROUPS = ['day', 'month', 'year'];
const KEY_LEN = { day: 10, month: 7, year: 4 };

/** Validated range: [from 00:00, to+1 00:00) Bangkok, as DB times. */
export function range(q) {
  const from = String(q.from ?? '');
  const to = String(q.to ?? '');
  if (!isDate(from) || !isDate(to)) throw new RangeError('from / to ต้องเป็น YYYY-MM-DD');
  if (from > to) throw new RangeError('วันเริ่มต้องไม่หลังวันสิ้นสุด');
  const a = Date.parse(`${from}T00:00:00+07:00`);
  const b = Date.parse(`${to}T00:00:00+07:00`) + DAY;
  if (b - a > 400 * DAY) throw new RangeError('ดูได้ครั้งละไม่เกิน 400 วัน');
  const group = GROUPS.includes(q.group) ? q.group : 'day';
  return { from, to, a, b, group };
}

const bucketOf = (ms, group) => new Date(ms + 7 * 3600_000).toISOString().slice(0, KEY_LEN[group]);
const ymd = (ms) => new Date(ms + 7 * 3600_000).toISOString().slice(0, 10);

/** [start, end) Bangkok of bucket [key] (YYYY-MM-DD | YYYY-MM | YYYY). */
function bucketBounds(key, group) {
  const first = group === 'year' ? `${key}-01-01` : group === 'month' ? `${key}-01` : key;
  const a = Date.parse(`${first}T00:00:00+07:00`);
  const [y, m] = first.split('-').map(Number);
  const next =
    group === 'year' ? `${y + 1}-01-01`
    : group === 'month' ? new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
    : null;
  return { a, b: next ? Date.parse(`${next}T00:00:00+07:00`) : a + DAY };
}

/** When the tracker first recorded anything (null while the tables are empty). */
async function firstRecord() {
  const [row] = await query(
    `SELECT (SELECT MIN(depart_time) FROM dbo.TRANSPORT_TRIP WHERE source = 'live') AS t,
            (SELECT MIN(enter_time) FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE source = 'live') AS v,
            (SELECT MIN(start_time) FROM dbo.TRANSPORT_PARKING WHERE source = 'live') AS p`,
  );
  const ms = [row?.t, row?.v, row?.p].filter((x) => x != null).map(fromDb);
  return ms.length ? Math.min(...ms) : null;
}

/**
 * The span the charts cover.
 *   day         the chosen from/to (≤ 400 days)
 *   month/year  the whole history — from the first record (but at least from
 *               January of this year) to today; nothing to pick
 */
async function chartRange(q, now) {
  const group = GROUPS.includes(q.group) ? q.group : 'day';
  if (group === 'day') return range(q);
  const today = ymd(now);
  const first = await firstRecord();
  const jan = `${today.slice(0, 4)}-01-01`;
  const start = first != null && ymd(first) < jan ? ymd(first) : jan;
  const from = group === 'month' ? `${start.slice(0, 7)}-01` : `${start.slice(0, 4)}-01-01`;
  return { from, to: today, a: Date.parse(`${from}T00:00:00+07:00`), b: Date.parse(`${today}T00:00:00+07:00`) + DAY, group };
}

/**
 * The bucket the KPIs and tables show: the bar the user tapped, else this
 * month / this year; in day mode no bar = the whole chosen range.
 */
function focusOf(q, r, keys, now) {
  const want = String(q.focus ?? '');
  let key = keys.includes(want) ? want : null;
  if (!key && r.group !== 'day') key = bucketOf(now, r.group);
  if (!key) return { key: null, a: r.a, b: r.b, from: r.from, to: r.to };
  const { a, b } = bucketBounds(key, r.group);
  return { key, a, b, from: ymd(a), to: ymd(b - DAY) };
}

/** Every bucket in the range, so the charts show empty days too. */
function buckets({ a, b, group }) {
  const out = [];
  for (let t = a; t < b; t += DAY) {
    const k = bucketOf(t, group);
    if (out[out.length - 1] !== k) out.push(k);
  }
  return out;
}

async function visits(r, now) {
  const rows = await query(
    `SELECT id, trip_id, plate, driver_name, customer_code, customer_name, enter_time, exit_time,
            duration_min, delivered, alert_sent_at, source
     FROM dbo.TRANSPORT_GEOFENCE_VISIT
     WHERE enter_time >= @a AND enter_time < @b AND source = 'live' ORDER BY enter_time`,
    { a: toDb(r.a), b: toDb(r.b) },
  );
  return rows.map((x) => {
    const enter = fromDb(x.enter_time);
    const exit = fromDb(x.exit_time);
    return {
      id: Number(x.id),
      tripId: x.trip_id == null ? null : Number(x.trip_id),
      plate: x.plate,
      driverName: x.driver_name ?? '',
      customerCode: x.customer_code,
      customerName: x.customer_name ?? getMaster(x.customer_code)?.name ?? x.customer_code,
      enterAt: enter,
      exitAt: exit,
      minutes: x.duration_min ?? Math.round(((exit ?? now) - enter) / 60_000),
      ongoing: exit == null,
      delivered: !!x.delivered,
      alerted: x.alert_sent_at != null,
      source: x.source,
    };
  });
}

async function parkings(r, now) {
  const rows = await query(
    `SELECT id, trip_id, plate, driver_name, start_time, end_time, duration_min, lat, lng, location_text,
            alert_level, source
     FROM dbo.TRANSPORT_PARKING
     WHERE start_time >= @a AND start_time < @b AND source = 'live' ORDER BY start_time`,
    { a: toDb(r.a), b: toDb(r.b) },
  );
  return rows.map((x) => {
    const start = fromDb(x.start_time);
    const end = fromDb(x.end_time);
    return {
      id: Number(x.id),
      tripId: x.trip_id == null ? null : Number(x.trip_id),
      plate: x.plate,
      driverName: x.driver_name ?? '',
      startAt: start,
      endAt: end,
      minutes: x.duration_min ?? Math.round(((end ?? now) - start) / 60_000),
      ongoing: end == null,
      lat: x.lat == null ? null : Number(x.lat),
      lng: x.lng == null ? null : Number(x.lng),
      place: x.location_text ?? '',
      level: x.alert_level,
      source: x.source,
    };
  });
}

async function trips(r, now) {
  const rows = await query(
    `SELECT id, plate, driver_name, trip_date, depart_time, return_time, status, distance_km, duration_min, source,
            (SELECT COUNT(*) FROM dbo.TRANSPORT_GEOFENCE_VISIT v WHERE v.trip_id = t.id AND v.delivered = 1) AS stops
     FROM dbo.TRANSPORT_TRIP t
     WHERE depart_time >= @a AND depart_time < @b AND source = 'live' ORDER BY depart_time`,
    { a: toDb(r.a), b: toDb(r.b) },
  );
  return rows.map((x) => {
    const dep = fromDb(x.depart_time);
    const ret = fromDb(x.return_time);
    return {
      id: Number(x.id),
      plate: x.plate,
      driverName: x.driver_name ?? '',
      departAt: dep,
      returnAt: ret,
      status: x.status,
      km: x.distance_km == null ? null : Number(x.distance_km),
      minutes: x.duration_min ?? Math.round(((ret ?? now) - dep) / 60_000),
      stops: x.stops,
      source: x.source,
    };
  });
}

const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

/** Everything the Summary page shows. */
export async function summary(q) {
  const now = Date.now();
  const r = await chartRange(q, now);
  const s = await getSettings();
  const T = s.get('customer_dwell_alert_min');
  const P1 = s.get('outside_park_alert1_min');
  const P2 = s.get('outside_park_alert2_min');

  const [allVs, allPs, allTs] = await Promise.all([visits(r, now), parkings(r, now), trips(r, now)]);
  const keys = buckets(r);
  const f = focusOf(q, r, keys, now);
  const inFocus = (ms) => ms >= f.a && ms < f.b;

  // charts: every bucket of the range
  const per = (list, at) => {
    const m = new Map(keys.map((k) => [k, []]));
    for (const x of list) m.get(bucketOf(at(x), r.group))?.push(x);
    return m;
  };
  const allDelivered = allVs.filter((v) => v.delivered || v.ongoing);
  const overBy = per(allDelivered.filter((v) => v.minutes > T), (v) => v.enterAt);
  const allVisitsBy = per(allDelivered, (v) => v.enterAt);
  const p1By = per(allPs.filter((p) => p.minutes >= P1 && p.minutes < P2), (p) => p.startAt);
  const p2By = per(allPs.filter((p) => p.minutes >= P2), (p) => p.startAt);
  const tripsBy = per(allTs.filter((t) => t.status === 'returned'), (t) => t.departAt);

  // KPIs + tables: the focused bucket only
  const vs = allVs.filter((v) => inFocus(v.enterAt));
  const ps = allPs.filter((p) => inFocus(p.startAt));
  const ts = allTs.filter((t) => inFocus(t.departAt));
  const delivered = vs.filter((v) => v.delivered || v.ongoing);
  const over = delivered.filter((v) => v.minutes > T);
  const park1 = ps.filter((p) => p.minutes >= P1 && p.minutes < P2);
  const park2 = ps.filter((p) => p.minutes >= P2);
  const returned = ts.filter((t) => t.status === 'returned');

  // per truck
  const trucks = new Map();
  const truck = (plate, name) => {
    if (!trucks.has(plate)) {
      trucks.set(plate, { plate, driverName: name, trips: 0, km: 0, tripMinutes: [], deliveries: 0, visitMinutes: [], customerOver: 0, park1: 0, park2: 0, parkMinutes: 0 });
    }
    const t = trucks.get(plate);
    if (!t.driverName && name) t.driverName = name;
    return t;
  };
  for (const t of returned) {
    const x = truck(t.plate, t.driverName);
    x.trips++;
    x.km += t.km ?? 0;
    x.tripMinutes.push(t.minutes);
  }
  for (const v of delivered) {
    const x = truck(v.plate, v.driverName);
    x.deliveries++;
    x.visitMinutes.push(v.minutes);
    if (v.minutes > T) x.customerOver++;
  }
  for (const p of ps) {
    const x = truck(p.plate, p.driverName);
    if (p.minutes >= P2) x.park2++;
    else if (p.minutes >= P1) x.park1++;
    x.parkMinutes += p.minutes;
  }

  // per customer
  const custs = new Map();
  for (const v of delivered) {
    if (!custs.has(v.customerCode)) custs.set(v.customerCode, { code: v.customerCode, name: v.customerName, visits: 0, minutes: [], over: 0 });
    const c = custs.get(v.customerCode);
    c.visits++;
    c.minutes.push(v.minutes);
    if (v.minutes > T) c.over++;
  }

  const visitRow = (v) => ({ ...v, enterAt: iso(v.enterAt), exitAt: iso(v.exitAt) });
  const parkRow = (p) => ({ ...p, startAt: iso(p.startAt), endAt: iso(p.endAt) });

  return {
    from: r.from,
    to: r.to,
    group: r.group,
    // what the KPIs/tables cover (and what the Export buttons download)
    focus: f.key,
    focusFrom: f.from,
    focusTo: f.to,
    thresholds: { customerMin: T, park1Min: P1, park2Min: P2 },
    kpi: {
      trips: returned.length,
      tripsOut: ts.filter((t) => t.status === 'out').length,
      trucks: new Set(ts.map((t) => t.plate)).size,
      deliveries: delivered.length,
      avgVisitMin: avg(delivered.map((v) => v.minutes)),
      customerOver: over.length,
      park1: park1.length,
      park2: park2.length,
      km: Math.round(sum(returned.map((t) => t.km ?? 0)) * 10) / 10,
      avgTripMin: avg(returned.map((t) => t.minutes)),
    },
    series: keys.map((k) => ({
      bucket: k,
      customerOver: overBy.get(k).length,
      customerOverAvgMin: avg(overBy.get(k).map((v) => v.minutes)),
      customerOverMaxMin: Math.max(0, ...overBy.get(k).map((v) => v.minutes)),
      visits: allVisitsBy.get(k).length,
      avgVisitMin: avg(allVisitsBy.get(k).map((v) => v.minutes)),
      park1: p1By.get(k).length,
      park2: p2By.get(k).length,
      trips: tripsBy.get(k).length,
      km: Math.round(sum(tripsBy.get(k).map((t) => t.km ?? 0)) * 10) / 10,
      avgTripMin: avg(tripsBy.get(k).map((t) => t.minutes)),
    })),
    customerDwell: over.map(visitRow),
    outsidePark: [...park1, ...park2].sort((a, b) => a.startAt - b.startAt).map(parkRow),
    // every trip of the focused period, back or still out (the page's "เที่ยวรถ" tab)
    trips: ts.map((t) => ({ ...t, departAt: iso(t.departAt), returnAt: iso(t.returnAt) })),
    byTruck: [...trucks.values()]
      .map((t) => ({
        plate: t.plate,
        driverName: t.driverName,
        trips: t.trips,
        km: Math.round(t.km * 10) / 10,
        avgTripMin: avg(t.tripMinutes),
        deliveries: t.deliveries,
        avgVisitMin: avg(t.visitMinutes),
        customerOver: t.customerOver,
        park1: t.park1,
        park2: t.park2,
        parkMinutes: t.parkMinutes,
      }))
      .sort((a, b) => b.deliveries - a.deliveries || a.plate.localeCompare(b.plate)),
    topCustomers: [...custs.values()]
      .map((c) => ({ code: c.code, name: c.name, visits: c.visits, avgMin: avg(c.minutes), maxMin: Math.max(...c.minutes), over: c.over }))
      .sort((a, b) => b.avgMin - a.avgMin)
      .slice(0, 15),
  };
}

// ── export (xlsx) ───────────────────────────────────────────────────────────

const HEAD = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1FA85A' } } };

function sheet(wb, name, columns, rows) {
  const ws = wb.addWorksheet(name);
  ws.columns = columns.map(([header, key, width]) => ({ header, key, width: width ?? 16 }));
  ws.getRow(1).eachCell((c) => Object.assign(c, HEAD));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of rows) ws.addRow(r);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return ws;
}

const dt = (ms) => (ms == null ? 'ยังไม่จบ' : thaiDateTime(ms));

/** xlsx of the chosen data; kind = customer | outside | trips | all. */
export async function exportXlsx(q) {
  const r = range(q);
  const kind = ['customer', 'outside', 'trips', 'all'].includes(q.kind) ? q.kind : 'all';
  const now = Date.now();
  const s = await getSettings();
  const T = s.get('customer_dwell_alert_min');
  const P1 = s.get('outside_park_alert1_min');
  const P2 = s.get('outside_park_alert2_min');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Transport Monitoring';

  if (kind === 'customer' || kind === 'all') {
    const vs = (await visits(r, now)).filter((v) => (v.delivered || v.ongoing) && (q.all === '1' || v.minutes > T));
    sheet(
      wb,
      q.all === '1' ? 'เวลาที่ลูกค้า (ทั้งหมด)' : `ที่ลูกค้าเกิน ${T} นาที`,
      [['วันที่เข้า', 'enter', 20], ['เวลาออก', 'exit', 20], ['นาที', 'minutes', 8], ['ทะเบียน', 'plate', 12], ['คนขับ', 'driver', 26],
        ['รหัสลูกค้า', 'code', 12], ['ลูกค้า', 'customer', 44], ['แจ้ง LINE', 'alerted', 10], ['ข้อมูล', 'source', 8]],
      vs.map((v) => ({
        enter: dt(v.enterAt), exit: dt(v.exitAt), minutes: v.minutes, plate: v.plate, driver: v.driverName,
        code: v.customerCode, customer: v.customerName, alerted: v.alerted ? 'ส่งแล้ว' : '', source: v.source,
      })),
    );
  }
  if (kind === 'outside' || kind === 'all') {
    const ps = (await parkings(r, now)).filter((p) => p.minutes >= P1);
    sheet(
      wb,
      `จอดนอกรัศมีเกิน ${P1} นาที`,
      [['เริ่มจอด', 'start', 20], ['ออก', 'end', 20], ['นาที', 'minutes', 8], ['ระดับ', 'level', 12], ['ทะเบียน', 'plate', 12],
        ['คนขับ', 'driver', 26], ['สถานที่', 'place', 44], ['พิกัด', 'latlng', 24], ['แผนที่', 'map', 40], ['ข้อมูล', 'source', 8]],
      ps.map((p) => ({
        start: dt(p.startAt), end: dt(p.endAt), minutes: p.minutes, level: p.minutes >= P2 ? `เกิน ${P2} นาที` : `เกิน ${P1} นาที`,
        plate: p.plate, driver: p.driverName, place: p.place, latlng: p.lat == null ? '' : `${p.lat}, ${p.lng}`,
        map: p.lat == null ? '' : `https://www.google.com/maps?q=${p.lat},${p.lng}`, source: p.source,
      })),
    );
  }
  if (kind === 'trips' || kind === 'all') {
    const ts = await trips(r, now);
    sheet(
      wb,
      'เที่ยวรถ',
      [['ออกโรงงาน', 'depart', 20], ['กลับถึง', 'ret', 20], ['สถานะ', 'status', 12], ['นาที', 'minutes', 8], ['กม.', 'km', 8],
        ['จุดส่ง', 'stops', 8], ['ทะเบียน', 'plate', 12], ['คนขับ', 'driver', 26], ['ข้อมูล', 'source', 8]],
      ts.map((t) => ({
        depart: dt(t.departAt), ret: dt(t.returnAt), status: t.status === 'returned' ? 'กลับแล้ว' : 'ยังไม่กลับ',
        minutes: t.minutes, km: t.km, stops: t.stops, plate: t.plate, driver: t.driverName, source: t.source,
      })),
    );
  }
  const name = `transport-${kind}-${r.from}_${r.to}.xlsx`;
  return { name, buffer: await wb.xlsx.writeBuffer() };
}
