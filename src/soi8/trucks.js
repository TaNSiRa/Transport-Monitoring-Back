// STEP 4-2 Truck delivery, counted the office's way (rule of 2026-11-30): a
// truck sent out that day is finished only once it is BACK at the plant
// (ไทยปาร์คเกอร์ไรซิ่ง บางปู). 8 trucks out, 8 back = 100 %.
//
// Trucks sent out = distinct driver_plate of that day's TRUCK rows in SOI8
// (pickup_type TRUCK, a real plate — not รอจัดรถ / ไม่มี FO / Customer).
// Back = the tracker (live SIAMGPS) has a returned trip for that plate that
// day and no trip still out (a second round counts as out again).
//
// Alongside: how many of the truck's customers the geofence has seen it
// deliver to, and — for today — where it is right now (at a customer, parked
// outside, on the road).
//
// A truck that is not in SIAMGPS at all (a hired truck) can never come "back"
// by GPS: it is state `nogps`, and counts as done once SOI8 has released all
// its FOs at the gate — the only thing known about it.
//
// A DO handed to another truck by hand ("ฝากงานไปรถอีกคัน", SOI8 override)
// already carries the new truck's plate, so it counts for the truck that
// really drives it. Each truck also lists what it took over (transfersIn)
// and what it handed on (transfersOut) — see soi8/rows.js transfers().

import { query } from '../db/pool.js';
import { driverMap } from '../master/drivers.js';
import { gpsPlateKeys } from '../siamgps/fleet.js';
import { liveState } from '../tracker/engine.js';
import { plateKey } from '../util/plate.js';
import { fromDb, toDb, bkkDate } from '../util/time.js';
import { s, truckPlate, transfers as transfersOf } from './rows.js';

const iso = (d) => (d == null ? null : new Date(fromDb(d)).toISOString());

/** What the tracker knows about each plate right now (today only). */
function liveByPlate() {
  const by = new Map();
  for (const v of liveState().values()) by.set(plateKey(v.plate), v);
  return by;
}

/** Same threshold as the trips page (plan/trips.js OFFLINE_MIN). */
const OFFLINE_MS = 60 * 60_000;

function whereNow(live) {
  if (!live) return null;
  const last = live.lastAt ? Date.parse(live.lastAt) : null;
  if (last == null || Date.now() - last > OFFLINE_MS) {
    const d = last == null ? null : new Date(last + 7 * 3600_000).toISOString();
    return d == null ? 'ไม่มีสัญญาณ GPS' : `GPS ขาดตั้งแต่ ${d.slice(8, 10)}/${d.slice(5, 7)} ${d.slice(11, 16)}`;
  }
  if (live.atPlant) return 'อยู่ที่โรงงาน';
  if (live.visit) return `อยู่ที่ ${live.visit.name} ${live.visit.minutes} นาที`;
  if (live.park) return `จอดนอกรัศมีลูกค้า ${live.park.minutes} นาที`;
  return 'กำลังวิ่ง';
}

/**
 * [{ plate, plateKey, driverName, state: returned|out|waiting|nogps|unknown, done,
 *    departAt, returnAt, rounds, fos, customers, delivered, now, transfersIn, transfersOut }]
 * [moves] = transfers(rows), when the caller has it already.
 */
export async function truckReturns(rows, date, moves = transfersOf(rows)) {
  const plates = new Map(); // key -> { plate, fos:Set, released:Map fo->bool, customers:Set }
  for (const r of rows) {
    const plate = truckPlate(r);
    if (!plate) continue;
    const key = plateKey(plate);
    if (!plates.has(key)) plates.set(key, { plate, fos: new Set(), released: new Map(), customers: new Set() });
    const p = plates.get(key);
    const fo = s(r.fo_id);
    if (fo) {
      p.fos.add(fo);
      const done = s(r.fo_status).toUpperCase() === 'COMPLETED';
      p.released.set(fo, (p.released.get(fo) ?? true) && done);
    }
    if (s(r.cust_no)) p.customers.add(s(r.cust_no));
  }

  const a = Date.parse(`${date}T00:00:00+07:00`);
  let trips = [];
  let visits = [];
  try {
    trips = await query(
      `SELECT plate, status, depart_time, return_time FROM dbo.TRANSPORT_TRIP
       WHERE trip_date = @d AND source = 'live' ORDER BY depart_time`,
      { d: date },
    );
    visits = await query(
      `SELECT DISTINCT plate, customer_code FROM dbo.TRANSPORT_GEOFENCE_VISIT
       WHERE enter_time >= @a AND enter_time < @b AND delivered = 1 AND source = 'live'`,
      { a: toDb(a), b: toDb(a + 86_400_000) },
    );
  } catch {
    trips = null; // database down: say so rather than show 0 %
  }
  const [drivers, gpsKeys] = await Promise.all([driverMap(), gpsPlateKeys()]);
  const live = date === bkkDate() ? liveByPlate() : new Map();

  return [...plates.entries()].map(([key, p]) => {
    const mine = (trips ?? []).filter((t) => plateKey(t.plate) === key);
    const out = mine.find((t) => t.status === 'out');
    const back = [...mine].reverse().find((t) => t.status === 'returned');
    const noGps = gpsKeys != null && !gpsKeys.has(key);
    const allReleased = p.released.size > 0 && [...p.released.values()].every(Boolean);
    let state;
    if (noGps) state = 'nogps';
    else if (trips == null) state = 'unknown';
    else state = out ? 'out' : back ? 'returned' : 'waiting';
    const delivered = new Set(
      visits.filter((v) => plateKey(v.plate) === key && p.customers.has(v.customer_code)).map((v) => v.customer_code),
    );
    return {
      plate: p.plate,
      plateKey: key,
      driverName: drivers.get(key)?.fullName ?? null,
      state,
      done: state === 'returned' || (state === 'nogps' && allReleased),
      departAt: iso((out ?? back)?.depart_time),
      returnAt: !out && back ? iso(back.return_time) : null,
      rounds: mine.length,
      fos: [...p.fos],
      released: allReleased,
      customers: p.customers.size,
      delivered: delivered.size,
      now: noGps ? null : whereNow(live.get(key)),
      transfersIn: moves.filter((m) => m.toPlate && plateKey(m.toPlate) === key),
      transfersOut: moves.filter((m) => m.fromPlate && plateKey(m.fromPlate) === key),
    };
  });
}
