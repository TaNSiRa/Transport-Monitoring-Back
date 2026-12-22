// The tracker: reads every truck's GPS position on a timer and turns it into
// events in the database, sending LINE alerts as it goes.
//
//   leaves the plant radius            → TRANSPORT_TRIP (status out)
//   enters a customer's area           → TRANSPORT_GEOFENCE_VISIT (enter_time)
//     (only customers on THIS truck's plan that day — plan/day.js planCodesOn;
//      SOI8 unreachable → every customer)
//   leaves it again                    → exit_time; enter + exit = delivered
//   inside a customer over N min       → LINE "อยู่ที่ลูกค้าเกิน N นาที"
//   parked outside customers/plant     → TRANSPORT_PARKING once over 15 min,
//                                         LINE at 15 and again at 30 min
//
// A truck with no DO in SOI8 that day is idle (driven home, to a garage …):
// its trips and visits are still recorded, but its parking is not watched and
// it gets no LINE alert at all — the alerts are logged as skipped. The same
// goes for a truck that has FINISHED the day (every round back at the plant,
// delivered in full or not — plan/finished.js), from the moment it got back.
//   back inside the plant radius       → trip returned, LINE trip summary
//
// Drivers take their truck home for the night: it leaves the plant after the
// day's work and comes back in the morning. That run is recorded as a trip
// like any other, but (office, 2026-12-22) it gets no trip summary, and the
// truck's parking is not watched after midnight until it is back at the plant
// (awayOvernight).
//
// Every number above is a setting (TRANSPORT_SETTING, Settings page), read
// again on every tick.
//
// Records come from the live SIAMGPS feed, our trucks only (siamgps/fleet.js
// — the SIAMGPS organisation also holds other sites' vehicles, which must not
// get trips or LINE alerts). On start the tracker catches up from where it stopped (per vehicle,
// TRANSPORT_TRACKER_STATE) using playback, so a restart loses nothing; alerts
// for events older than alert_max_age_min are logged as "skipped", not sent.
//
// Only one backend records at a time (TRANSPORT_TRACKER_LEASE). Any other
// backend on the same database stays on standby: it reads the bookmarks for
// the pages but writes nothing and sends nothing, and takes over when the
// holder stops renewing the lease.

import os from 'node:os';
import { config } from '../config.js';
import * as siamgps from '../siamgps/client.js';
import { realtimeOurs, vehiclesOurs, workingKeys } from '../siamgps/fleet.js';
import { plateKey } from '../util/plate.js';
import { query } from '../db/pool.js';
import { getSettings, onSettingsChange } from '../settings/store.js';
import { geofenceCustomers, getMaster } from '../master/store.js';
import { driverOf } from '../master/drivers.js';
import { distanceM, customersAt, insidePolygon } from '../geofence/detect.js';
import { finishedTrucks } from '../plan/finished.js';
import { planCodesOn } from '../plan/day.js';
import { checkTripAgainstPlan } from '../plan/tripPlan.js';
import { sendLine } from '../line/line.js';
import * as msg from '../line/messages.js';
import { toDb, fromDb, bkkDate, bkkMidnight } from '../util/time.js';

const MIN = 60_000;
const MAX_BACKFILL_MS = 3 * 24 * 3600_000 - MIN; // SIAMGPS playback limit
const PLAYBACK_CHUNK_MS = 12 * 3600_000;

/** vehicleId → state (see newState). */
const vehicles = new Map();

export const status = {
  running: false,
  leader: false, // holds the lease: this backend records events and sends LINE
  leaseOwner: null,
  source: null,
  recording: false,
  lastTick: null,
  lastError: null,
  note: null,
  vehicles: 0,
  backfilled: false,
};

function newState(vehicleId, plate) {
  return {
    vehicleId,
    plate,
    lastTime: null,
    lastLat: null,
    lastLng: null,
    lastMileage: null,
    lastSpeed: 0,
    lastStatus: null,
    lastPlace: null,
    atPlant: null, // unknown until the first record
    trip: null, // { id, departAt, startMileage, km }
    // open customer visits: one per customer the truck is at — several when
    // customers share one place (detect.js customersAt)
    visits: [], // [{ id, code, name, enterAt, lat, lng, alerted }]
    park: null, // { id, startAt, lat, lng, place, level }
    lastVisitAt: null, // when it last left a customer it delivered to
  };
}

// ── reading a SIAMGPS record ────────────────────────────────────────────────

function parse(rec) {
  const loc = rec.location ?? rec.localtion;
  const c = loc?.coordinates;
  const time = Date.parse(rec.time);
  if (!Array.isArray(c) || Number.isNaN(time)) return null;
  const lat = Number(c[1]);
  const lng = Number(c[0]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return {
    time,
    lat,
    lng,
    speed: Number(rec.speed) || 0,
    mileage: Number.isFinite(Number(rec.mileage)) ? Number(rec.mileage) : null,
    status: rec.vehicleStatus ?? null,
    place: rec.geoLocation?.sGeo ?? null,
  };
}

const plateOf = (info) => (info?._vehiPlateNo ?? '').trim() || (info?._name ?? '').trim();

// ── geometry ────────────────────────────────────────────────────────────────

function nearestCustomer(customers, lat, lng) {
  let best = null;
  let bestD = Infinity;
  for (const c of customers) {
    const d = distanceM(lat, lng, c.lat, c.lng);
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best ? { name: best.name, km: Math.round(bestD / 100) / 10 } : null;
}

const mins = (a, b) => Math.max(0, Math.round((b - a) / MIN));

/** Logged in place of a LINE alert for a truck with no work that day. */
const IDLE_SKIP = 'รถไม่มีงานใน SOI8 วันนี้';

/**
 * True when [v]'s plate carries no DO in SOI8 on the (Bangkok) day of [t].
 * False when SOI8 cannot say — then the truck is alerted as before.
 */
async function idleOn(v, ctx, t) {
  const working = await ctx.workingOn(t);
  return working != null && !working.has(plateKey(v.plate));
}

/** Logged in place of a LINE alert for a truck that has finished the day. */
const FINISHED_SKIP = 'รถกลับถึงโรงงานแล้ววันนี้ (ส่งครบหรือกลับโดยส่งไม่ครบ)';

/**
 * Why [v] gets no parking watch and no LINE alert at [t]: no DO in SOI8 that
 * day, or every FO delivered and the truck back at the plant before [t].
 * null = watched and alerted as usual.
 */
async function quietReason(v, ctx, t) {
  if (await idleOn(v, ctx, t)) return IDLE_SKIP;
  const f = ctx.finished;
  const at = f.at.get(plateKey(v.plate));
  if (at != null && t >= at && bkkDate(t) === f.day) return FINISHED_SKIP;
  return null;
}

/** Logged in place of a trip summary for a truck that only went home. */
const HOME_SKIP = 'รถขับกลับไปจอดค้างคืน ไม่ใช่เที่ยวส่งของ (ออกตั้งแต่วันก่อน และไม่ได้เข้าลูกค้า)';

/** Logged in place of a parking alert for a truck parked for the night. */
const OVERNIGHT_SKIP = 'รถจอดค้างคืนนอกโรงงาน (ออกตั้งแต่วันก่อน)';

/** True when the trip that left at [departAt] is still out, or ended, on a later (Bangkok) day. */
const pastMidnight = (departAt, t) => bkkDate(departAt) < bkkDate(t);

/**
 * True while [v] is away overnight at [t]: out of the plant since an earlier
 * day. Delivering to a customer today means it is working again, so it is
 * watched as usual from then on. (ctx.finished cannot tell: it only knows
 * today's plan, so yesterday's finished trucks are forgotten at midnight.)
 */
function awayOvernight(v, t) {
  if (!v.trip || !pastMidnight(v.trip.departAt, t)) return false;
  return v.lastVisitAt == null || bkkDate(v.lastVisitAt) !== bkkDate(t);
}

// ── the state machine, one record at a time ─────────────────────────────────

async function handle(v, r, ctx) {
  const { s, customers, plant, source, now } = ctx;
  if (v.lastTime != null && r.time <= v.lastTime) return;

  // the plant's drawn outline when there is one, otherwise its radius
  const inPlant = plant.polygon
    ? insidePolygon(plant.polygon, r.lat, r.lng)
    : distanceM(r.lat, r.lng, plant.lat, plant.lng) <= plant.radius;
  const custs = inPlant ? [] : customersAt(await ctx.customersOf(v, r.time), r.lat, r.lng);
  const cust = custs[0] ?? null;
  const stopped = r.speed < s.get('stopped_speed_kmh');
  const fresh = (eventAt) => now - eventAt <= s.get('alert_max_age_min') * MIN;
  const driver = await driverOf(v.plate);
  const dv = driver ? { name: driver.fullName, phone: driver.phone } : null;

  // distance driven this trip (mileage is better, this is the fallback)
  if (v.trip && v.lastLat != null) {
    const step = distanceM(v.lastLat, v.lastLng, r.lat, r.lng);
    if (step < 20_000) v.trip.km += step / 1000;
  }

  // A truck with no DO in SOI8 that day, or one that has finished the day,
  // is quiet: its parking is not watched and it gets no LINE alert.
  // (SOI8 / SIAMGPS unreachable → watched as before.)
  const quiet = await quietReason(v, ctx, r.time);
  const idle = quiet != null;
  const overnight = awayOvernight(v, r.time);

  // ── leaving a customer / parking ends before anything else starts ──
  for (const visit of v.visits.filter((x) => !custs.some((c) => c.code === x.code))) await closeVisit(v, visit, r.time, s);
  if (v.park && (idle || inPlant || cust || !stopped || distanceM(v.park.lat, v.park.lng, r.lat, r.lng) > s.get('park_move_m'))) {
    await closePark(v, r.time);
  }

  // ── trip: plant out / plant in ──
  if (v.atPlant === null) {
    v.atPlant = inPlant;
    if (!inPlant && !v.trip) await openTrip(v, r, source, dv); // first seen already out
  } else if (v.atPlant && !inPlant) {
    v.atPlant = false;
    if (!v.trip) await openTrip(v, r, source, dv);
  } else if (!v.atPlant && inPlant) {
    v.atPlant = true;
    if (v.trip) await closeTrip(v, r, ctx, dv, fresh);
  }

  // ── customer radius ──
  for (const c of custs.filter((c) => !v.visits.some((x) => x.code === c.code))) {
    const [row] = await query(
      `INSERT INTO dbo.TRANSPORT_GEOFENCE_VISIT
         (trip_id, vehicle_id, plate, driver_name, customer_code, customer_name, enter_time, lat, lng, source)
       OUTPUT INSERTED.id
       VALUES (@trip, @vid, @plate, @driver, @code, @name, @at, @lat, @lng, @source)`,
      {
        trip: v.trip?.id ?? null, vid: v.vehicleId, plate: v.plate, driver: dv?.name ?? null,
        code: c.code, name: c.name, at: toDb(r.time), lat: c.lat, lng: c.lng, source,
      },
    );
    v.visits.push({ id: row.id, code: c.code, name: c.name, enterAt: r.time, lat: c.lat, lng: c.lng, alerted: false });
  }
  // one dwell alert per place: customers sharing it are named together
  const limit = s.get('customer_dwell_alert_min');
  const due = v.visits.filter((x) => !x.alerted && mins(x.enterAt, r.time) >= limit);
  if (due.length) {
    const first = due[0];
    const minutes = mins(first.enterAt, r.time);
    for (const x of due) x.alerted = true;
    const crossedAt = first.enterAt + limit * MIN;
    const m = msg.customerDwell({
      plate: v.plate, driver: dv, customerName: due.map((x) => x.name).join(' / '), customerCode: first.code,
      lat: r.lat, lng: r.lng, enterAt: first.enterAt, minutes, thresholdMin: limit,
      distanceKm: getMaster(first.code)?.distanceKm ?? null, tripDepartAt: v.trip?.departAt ?? null,
      demo: source === 'demo', at: r.time,
    });
    await sendLine('customer_dwell', m, {
      plate: v.plate, refId: first.id,
      skip: quiet ?? (fresh(crossedAt) ? null : 'เหตุการณ์เก่า (ตามข้อมูลย้อนหลัง)'),
    });
    for (const x of due) {
      await query('UPDATE dbo.TRANSPORT_GEOFENCE_VISIT SET alert_sent_at = @at WHERE id = @id', { at: toDb(now), id: x.id });
    }
  }

  // ── parked outside every customer and the plant ──
  // (one that began before midnight stays open, but alerts no further)
  if (!idle && !overnight && !inPlant && !cust && stopped && !v.park) {
    v.park = { id: null, startAt: r.time, lat: r.lat, lng: r.lng, place: r.place, level: 0 };
  }
  if (v.park) {
    const minutes = mins(v.park.startAt, r.time);
    const l1 = s.get('outside_park_alert1_min');
    const l2 = s.get('outside_park_alert2_min');
    const level = minutes >= l2 ? 2 : minutes >= l1 ? 1 : 0;
    if (level > 0 && !v.park.id) {
      const [row] = await query(
        `INSERT INTO dbo.TRANSPORT_PARKING
           (trip_id, vehicle_id, plate, driver_name, start_time, lat, lng, location_text, source)
         OUTPUT INSERTED.id
         VALUES (@trip, @vid, @plate, @driver, @start, @lat, @lng, @place, @source)`,
        {
          trip: v.trip?.id ?? null, vid: v.vehicleId, plate: v.plate, driver: dv?.name ?? null,
          start: toDb(v.park.startAt), lat: v.park.lat, lng: v.park.lng, place: v.park.place ?? r.place, source,
        },
      );
      v.park.id = row.id;
    }
    // one alert per threshold passed (both if the tracker catches up past both)
    for (const lv of [1, 2]) {
      if (level < lv || v.park.level >= lv) continue;
      v.park.level = lv;
      const limit = lv === 1 ? l1 : l2;
      const m = msg.outsidePark({
        plate: v.plate, driver: dv, level: lv, thresholdMin: limit, level1Min: l1, lat: v.park.lat, lng: v.park.lng,
        place: v.park.place ?? r.place, startAt: v.park.startAt, minutes,
        engine: r.status === 'IDLE' ? 'ติดเครื่อง' : r.status === 'PARK' ? 'ดับเครื่อง' : null,
        nearest: nearestCustomer(customers, v.park.lat, v.park.lng), demo: source === 'demo', at: r.time,
      });
      const crossedAt = v.park.startAt + limit * MIN;
      await sendLine(lv === 1 ? 'outside_park_1' : 'outside_park_2', m, {
        plate: v.plate, refId: v.park.id,
        skip: overnight ? OVERNIGHT_SKIP : fresh(crossedAt) ? null : 'เหตุการณ์เก่า (ตามข้อมูลย้อนหลัง)',
      });
      await query(
        `UPDATE dbo.TRANSPORT_PARKING SET alert_level = @lv, ${lv === 1 ? 'alert1_sent_at' : 'alert2_sent_at'} = @at WHERE id = @id`,
        { lv, at: toDb(now), id: v.park.id },
      );
    }
  }

  v.lastTime = r.time;
  v.lastLat = r.lat;
  v.lastLng = r.lng;
  v.lastSpeed = r.speed;
  v.lastStatus = r.status;
  v.lastPlace = r.place;
  if (r.mileage != null) v.lastMileage = r.mileage;
}

async function openTrip(v, r, source, dv) {
  const [row] = await query(
    `INSERT INTO dbo.TRANSPORT_TRIP (vehicle_id, plate, driver_name, trip_date, depart_time, status, start_mileage, source)
     OUTPUT INSERTED.id
     VALUES (@vid, @plate, @driver, @date, @at, 'out', @mileage, @source)`,
    {
      vid: v.vehicleId, plate: v.plate, driver: dv?.name ?? null, date: bkkDate(r.time),
      at: toDb(r.time), mileage: r.mileage ?? v.lastMileage, source,
    },
  );
  v.trip = { id: row.id, departAt: r.time, startMileage: r.mileage ?? v.lastMileage, km: 0 };
}

async function closeVisit(v, visit, at, s) {
  const minutes = mins(visit.enterAt, at);
  if (minutes < s.get('visit_min_minutes')) {
    // drove through the circle without stopping — not a delivery
    await query('DELETE FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE id = @id AND alert_sent_at IS NULL', { id: visit.id });
  } else {
    await query(
      'UPDATE dbo.TRANSPORT_GEOFENCE_VISIT SET exit_time = @at, duration_min = @m, delivered = 1 WHERE id = @id',
      { at: toDb(at), m: minutes, id: visit.id },
    );
    v.lastVisitAt = at;
  }
  v.visits = v.visits.filter((x) => x !== visit);
}

async function closePark(v, at) {
  if (v.park.id) {
    await query('UPDATE dbo.TRANSPORT_PARKING SET end_time = @at, duration_min = @m WHERE id = @id', {
      at: toDb(at), m: mins(v.park.startAt, at), id: v.park.id,
    });
  }
  v.park = null;
}

/**
 * A trip's customer visits and parkings, ready for messages.tripSummary.
 * The same visit recorded twice (same customer, same entry time — e.g. two
 * backends recording at once before the lease existed) is shown once, the
 * finished row preferred. A parking whose end was never recorded keeps
 * minutes = null ("ไม่ทราบเวลาจบ") instead of showing 0 นาที.
 */
export async function tripDetail(tripId) {
  const rows = await query(
    `SELECT customer_code, customer_name, enter_time, exit_time, duration_min, delivered
     FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE trip_id = @id ORDER BY enter_time, id`,
    { id: tripId },
  );
  const byKey = new Map();
  for (const x of rows) {
    const key = `${x.customer_code}|${fromDb(x.enter_time)}`;
    const had = byKey.get(key);
    if (!had || (had.exit_time == null && x.exit_time != null) || (x.duration_min ?? 0) > (had.duration_min ?? 0)) byKey.set(key, x);
  }
  const visits = [...byKey.values()].map((x) => ({
    customerCode: x.customer_code,
    customerName: x.customer_name,
    enterAt: fromDb(x.enter_time),
    exitAt: fromDb(x.exit_time),
    minutes: x.duration_min ?? null,
    delivered: !!x.delivered,
  }));
  const parks = await query(
    `SELECT location_text, lat, lng, start_time, end_time, duration_min
     FROM dbo.TRANSPORT_PARKING WHERE trip_id = @id ORDER BY start_time, id`,
    { id: tripId },
  );
  const seen = new Set();
  const parkings = [];
  for (const p of parks) {
    const key = String(fromDb(p.start_time));
    if (seen.has(key)) continue;
    seen.add(key);
    parkings.push({
      place: p.location_text, lat: Number(p.lat), lng: Number(p.lng),
      startAt: fromDb(p.start_time), endAt: fromDb(p.end_time), minutes: p.duration_min ?? null,
    });
  }
  return { visits, parkings };
}

async function closeTrip(v, r, ctx, dv, fresh) {
  const { s, source, now } = ctx;
  const t = v.trip;
  v.trip = null;
  const minutes = mins(t.departAt, r.time);
  const byMileage =
    t.startMileage != null && r.mileage != null && r.mileage > t.startMileage ? (r.mileage - t.startMileage) / 1000 : null;
  const km = Math.round((byMileage ?? t.km) * 100) / 100;

  const { visits: recorded, parkings } = await tripDetail(t.id);

  if (minutes < s.get('trip_min_minutes') && !recorded.length && !parkings.length) {
    // a quick hop outside the gate, not a delivery run
    await query('DELETE FROM dbo.TRANSPORT_TRIP WHERE id = @id', { id: t.id });
    return;
  }
  await query(
    `UPDATE dbo.TRANSPORT_TRIP SET return_time = @at, status = 'returned', distance_km = @km,
       duration_min = @m, end_mileage = @mileage WHERE id = @id`,
    { at: toDb(r.time), km, m: minutes, mileage: r.mileage ?? null, id: t.id },
  );

  // only the truck's planned customers, and the round's ones it never reached
  const { visits, missed } = fresh(r.time)
    ? await checkTripAgainstPlan(v.plate, t.departAt, r.time, recorded)
    : { visits: recorded, missed: [] };
  const m = msg.tripSummary({
    plate: v.plate,
    driver: dv,
    plantName: s.get('plant_name'),
    departAt: t.departAt,
    returnAt: r.time,
    minutes,
    distanceKm: km,
    visits,
    missed,
    parkings,
    customerThresholdMin: s.get('customer_dwell_alert_min'),
    park2Min: s.get('outside_park_alert2_min'),
    demo: source === 'demo',
  });
  // a truck with no DO on the day it left nor the day it came back is idle
  const idle = await idleOn(v, ctx, t.departAt) && await idleOn(v, ctx, r.time);
  // a trip that left after the truck had finished the day: no summary either
  // a trip out since an earlier day that reached no customer: only went home
  const home = pastMidnight(t.departAt, r.time) && !visits.length;
  const quiet = idle ? IDLE_SKIP
    : home ? HOME_SKIP
    : (await quietReason(v, ctx, t.departAt)) === FINISHED_SKIP ? FINISHED_SKIP : null;
  await sendLine('trip_summary', m, {
    plate: v.plate, refId: t.id,
    skip: quiet ?? (fresh(r.time) ? null : 'เหตุการณ์เก่า (ตามข้อมูลย้อนหลัง)'),
  });
  await query('UPDATE dbo.TRANSPORT_TRIP SET summary_sent_at = @at WHERE id = @id', { at: toDb(now), id: t.id });
}

// ── persistence of the per-vehicle bookmark ─────────────────────────────────

function snapshot(v) {
  const { vehicleId, plate, ...rest } = v;
  return JSON.stringify(rest);
}

async function saveState(v) {
  if (v.lastTime == null) return;
  await query(
    `MERGE dbo.TRANSPORT_TRACKER_STATE AS t USING (SELECT @vid AS vehicle_id) AS s ON t.vehicle_id = s.vehicle_id
     WHEN MATCHED THEN UPDATE SET plate = @plate, last_time = @at, state = @state, updated_at = GETDATE()
     WHEN NOT MATCHED THEN INSERT (vehicle_id, plate, last_time, state) VALUES (@vid, @plate, @at, @state);`,
    { vid: v.vehicleId, plate: v.plate, at: toDb(v.lastTime), state: snapshot(v) },
  );
}

// ── lease: one recording backend per database ──────────────────────────────

// The same backend restarted (node --watch, a service restart) keeps its name
// and so gets the lease straight back; a second one on another port waits.
const ME = `${os.hostname()}:${config.port}`;
const LEASE_MIN_SEC = 300; // backfill after a restart can take a few minutes

/** Takes or renews the lease; true when this backend holds it. */
async function holdLease(pollSec) {
  const ttl = Math.max(LEASE_MIN_SEC, pollSec * 3);
  try {
    const rows = await query(
      `MERGE dbo.TRANSPORT_TRACKER_LEASE WITH (HOLDLOCK) AS t
       USING (SELECT CAST(1 AS TINYINT) AS id) AS s ON t.id = s.id
       WHEN MATCHED AND (t.owner = @me OR t.expires_at < GETDATE()) THEN
         UPDATE SET owner = @me, expires_at = DATEADD(second, @ttl, GETDATE()), updated_at = GETDATE()
       WHEN NOT MATCHED THEN
         INSERT (id, owner, expires_at) VALUES (1, @me, DATEADD(second, @ttl, GETDATE()))
       OUTPUT inserted.owner;`,
      { me: ME, ttl },
    );
    if (rows.length) {
      status.leaseOwner = ME;
      return true;
    }
    const [cur] = await query('SELECT owner FROM dbo.TRANSPORT_TRACKER_LEASE WHERE id = 1');
    status.leaseOwner = cur?.owner ?? null;
    return false;
  } catch (e) {
    if (/Invalid object name.*TRANSPORT_TRACKER_LEASE/i.test(e.message)) {
      // the database has not had 01_create_tables.sql re-run yet: record as
      // before (one backend only!) rather than stop recording altogether
      status.leaseOwner = 'ยังไม่มีตาราง TRANSPORT_TRACKER_LEASE — รัน 01_create_tables.sql';
      return true;
    }
    status.lastError = `lease: ${e.message}`;
    return false; // never record without the lease
  }
}

async function releaseLease() {
  if (!status.leader) return;
  try {
    await query('UPDATE dbo.TRANSPORT_TRACKER_LEASE SET expires_at = GETDATE() WHERE id = 1 AND owner = @me', { me: ME });
  } catch {
    // it expires by itself
  }
}

async function loadStates() {
  vehicles.clear();
  const rows = await query('SELECT vehicle_id, plate, last_time, state FROM dbo.TRANSPORT_TRACKER_STATE');
  for (const r of rows) {
    const v = newState(r.vehicle_id, r.plate);
    try {
      Object.assign(v, JSON.parse(r.state ?? '{}'));
    } catch {
      // start this one afresh
    }
    // state saved before 2026-12-21 held one open visit in `visit`
    if (v.visit) v.visits = [v.visit];
    delete v.visit;
    if (!Array.isArray(v.visits)) v.visits = [];
    v.lastTime = fromDb(r.last_time);
    vehicles.set(v.vehicleId, v);
  }
}

// ── data source ─────────────────────────────────────────────────────────────

const SOURCE = 'live'; // TRANSPORT_* rows written from SIAMGPS carry source = 'live'

async function fetchPlayback(vehicleId, from, to) {
  const out = [];
  for (let a = from; a < to; a += PLAYBACK_CHUNK_MS) {
    const b = Math.min(to, a + PLAYBACK_CHUNK_MS);
    const pb = await siamgps.playback(vehicleId, new Date(a).toISOString(), new Date(b).toISOString());
    out.push(...(pb.data ?? []));
  }
  return out;
}

async function context(source) {
  const s = await getSettings();
  const plant = { lat: s.get('plant_lat'), lng: s.get('plant_lng'), radius: s.get('plant_radius_m'), polygon: s.get('plant_area') };
  // trucks working on a record's (Bangkok) day, read once per day per tick
  const byDay = new Map();
  const workingOn = (t) => {
    const day = bkkDate(t);
    if (!byDay.has(day)) byDay.set(day, workingKeys(day));
    return byDay.get(day);
  };
  // The customers a truck may be "at": those on its plan for a record's day.
  // A truck parked in another customer's circle is not delivering there.
  // SOI8 cannot say → every customer, as before.
  const customers = geofenceCustomers();
  const planByDay = new Map();
  const mineBy = new Map();
  const customersOf = async (v, t) => {
    const day = bkkDate(t);
    if (!planByDay.has(day)) planByDay.set(day, planCodesOn(day));
    const plan = await planByDay.get(day);
    if (plan == null) return customers;
    const key = `${day}|${plateKey(v.plate)}`;
    if (!mineBy.has(key)) {
      const codes = plan.get(plateKey(v.plate));
      mineBy.set(key, codes ? customers.filter((c) => codes.has(c.code)) : []);
    }
    return mineBy.get(key);
  };
  const now = Date.now();
  // trucks done for the day (back at the plant), once per tick
  const finished = stickyFinished(await finishedTrucks(now));
  lastFinished = finished;
  return { s, plant, customers, customersOf, source, now, workingOn, finished };
}

/** The finished trucks as of the last tick — for the pages (liveState). */
let lastFinished = { day: null, at: new Map() };

/**
 * For the pages: Map plateKey → when the truck finished today (back at the
 * plant with every round done, in full or short) — the same trucks the
 * tracker sends no LINE alert. Such a truck gets no "อยู่ที่ลูกค้านาน" warning.
 */
export function finishedNow(now = Date.now()) {
  const f = lastFinished;
  const out = new Map();
  if (f.day !== bkkDate(now)) return out;
  for (const [k, at] of f.at) if (now >= at) out.set(k, at);
  return out;
}

/** The plan day, and plateKey → { at: first seen finished, fos: its FO ids then }. */
let finishedSeen = { day: null, by: new Map() };

/**
 * Once finished, a truck stays finished for the rest of the day: a truck that
 * came back short (missed) and later goes out to the missed customer would
 * otherwise read "not finished" again the moment it gets there. Only an FO
 * added to the truck after that (new work) makes it "not finished" again.
 */
function stickyFinished(f) {
  if (f.day == null) return f; // SOI8 / SIAMGPS unknown: watched as before
  if (finishedSeen.day !== f.day) finishedSeen = { day: f.day, by: new Map() };
  const by = finishedSeen.by;
  for (const [k, had] of by) {
    const now = f.fos.get(k) ?? new Set();
    if ([...now].some((id) => !had.fos.has(id))) by.delete(k); // new FO: watch again
  }
  for (const [k, t] of f.at) {
    const had = by.get(k);
    if (had == null || t < had.at) by.set(k, { at: t, fos: new Set(f.fos.get(k) ?? []) });
  }
  return { day: f.day, at: new Map([...by].map(([k, x]) => [k, x.at])) };
}

/** Catches each vehicle up from its bookmark (or today's midnight) to now. */
async function backfill() {
  const ctx = await context(SOURCE);
  const list = (await vehiclesOurs()).data ?? [];
  for (const info of list) {
    // a long catch-up must not let the lease lapse under it
    if (!(await holdLease(ctx.s.get('tracker_poll_sec')))) throw new Error('เสีย lease ระหว่างตามข้อมูลย้อนหลัง');
    const id = info._id;
    let v = vehicles.get(id);
    const floor = Math.max(ctx.now - MAX_BACKFILL_MS, bkkMidnight(ctx.now));
    if (!v || v.lastTime == null || v.lastTime < ctx.now - MAX_BACKFILL_MS) {
      v = newState(id, plateOf(info));
      vehicles.set(id, v);
    }
    const from = v.lastTime != null ? v.lastTime + 1 : floor;
    if (from >= ctx.now) continue;
    try {
      const recs = (await fetchPlayback(id, from, ctx.now)).map(parse).filter(Boolean).sort((a, b) => a.time - b.time);
      for (const r of recs) await handle(v, r, ctx);
      await saveState(v);
    } catch (e) {
      console.error(`[tracker] backfill ${v.plate}:`, e.message);
    }
  }
}

let timer = null;
let busy = false;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const s = await getSettings();
    const data = (await realtimeOurs()).data ?? [];
    status.source = SOURCE;
    status.recording = true;
    const lead = await holdLease(s.get('tracker_poll_sec'));
    if (!lead) {
      // standby: follow the recording backend's bookmarks for the pages
      status.leader = false;
      status.note = `สำรอง — backend ${status.leaseOwner ?? 'อีกตัว'} กำลังบันทึกเหตุการณ์และส่ง LINE อยู่`;
      await loadStates();
      lastFinished = stickyFinished(await finishedTrucks(Date.now())); // for the pages
      status.vehicles = vehicles.size;
      status.lastTick = new Date().toISOString();
      return;
    }
    if (!status.leader) {
      // just took over (or first tick): carry on from the bookmarks in the
      // database, not from whatever this process remembered while on standby
      status.leader = true;
      await loadStates();
      status.backfilled = false;
    }
    status.note = null;
    if (!status.backfilled) {
      await backfill();
      status.backfilled = true;
    }
    const ctx = await context(SOURCE);
    for (const rec of data) {
      const info = rec.vehicleInfo;
      if (!info) continue;
      let v = vehicles.get(info._id);
      if (!v) {
        v = newState(info._id, plateOf(info));
        vehicles.set(info._id, v);
      }
      const r = parse(rec);
      if (!r) continue;
      try {
        await handle(v, r, ctx);
        await saveState(v);
      } catch (e) {
        console.error(`[tracker] ${v.plate}:`, e.message);
      }
    }
    status.vehicles = vehicles.size;
    status.lastTick = new Date().toISOString();
    status.lastError = null;
  } catch (e) {
    status.lastError = e.message;
    console.error('[tracker]', e.message);
  } finally {
    busy = false;
  }
}

async function schedule() {
  clearInterval(timer);
  let sec = 60;
  try {
    sec = (await getSettings()).get('tracker_poll_sec');
  } catch {
    // keep 60
  }
  timer = setInterval(() => void tick(), sec * 1000);
}

export async function startTracker() {
  if (status.running) return;
  status.running = true;
  try {
    await loadStates();
  } catch (e) {
    status.lastError = `โหลดสถานะเดิมไม่ได้: ${e.message}`;
  }
  onSettingsChange(() => void schedule());
  await schedule();
  // hand the lease over at once when this backend is stopped
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      clearInterval(timer);
      void releaseLease().finally(() => process.exit(0));
    });
  }
  void tick();
}

/** What the tracker knows about each vehicle right now (for the pages). */
export function liveState() {
  const now = Date.now();
  const out = new Map();
  const finished = finishedNow(now);
  for (const v of vehicles.values()) {
    // back at the plant with every round done (in full or short): no alerts
    const doneAt = finished.get(plateKey(v.plate));
    out.set(v.vehicleId, {
      plate: v.plate,
      lastAt: v.lastTime == null ? null : new Date(v.lastTime).toISOString(),
      atPlant: v.atPlant,
      finishedAt: doneAt != null ? new Date(doneAt).toISOString() : null,
      trip: v.trip ? { id: v.trip.id, departAt: new Date(v.trip.departAt).toISOString() } : null,
      visit: v.visits.length
        ? {
            code: v.visits[0].code,
            name: v.visits.map((x) => x.name).join(' / '),
            since: new Date(v.visits[0].enterAt).toISOString(),
            minutes: mins(v.visits[0].enterAt, now),
          }
        : null,
      park: v.park
        ? { since: new Date(v.park.startAt).toISOString(), minutes: mins(v.park.startAt, now), place: v.park.place, level: v.park.level }
        : null,
    });
  }
  return out;
}

/** Forget everything for a fresh replay (local testing only). */
export async function resetTracker() {
  vehicles.clear();
  status.backfilled = false;
  await query('DELETE FROM dbo.TRANSPORT_TRACKER_STATE');
  void tick();
}

export { tick as trackerTick };
