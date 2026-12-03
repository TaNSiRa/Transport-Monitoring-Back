// STEP 4-2 Truck delivery, counted the new way (office rule, 2026-11-30):
// a truck sent out that day is finished only once it is BACK at the plant
// (ไทยปาร์คเกอร์ไรซิ่ง บางปู). 8 trucks out, 8 back = 100 %.
//
// Trucks sent out = distinct driver_plate of that day's TRUCK rows in SOI8
// (pickup_type TRUCK, a real plate — not รอจัดรถ / ไม่มี FO / Customer). Back
// = the tracker has a returned trip for that plate that day and no trip still
// out (a second round counts as out again).
//
// A DO handed to another truck by hand ("ฝากงานไปรถอีกคัน", SOI8 override)
// already carries the new truck's plate, so it counts for the truck that
// really drives it. Each truck also lists what it took over (transfersIn)
// and what it handed on (transfersOut) — see soi8/rows.js transfers().

import { query } from '../db/pool.js';
import { driverMap } from '../master/drivers.js';
import { plateKey } from '../util/plate.js';
import { fromDb } from '../util/time.js';
import { s, truckPlate, transfers as transfersOf } from './rows.js';

/**
 * [{ plate, plateKey, driverName, state: returned|out|waiting|unknown,
 *    departAt, returnAt, fos, transfersIn, transfersOut }]
 * [moves] = transfers(rows), when the caller has it already.
 */
export async function truckReturns(rows, date, moves = transfersOf(rows)) {
  const plates = new Map(); // key -> { plate, fos:Set }
  for (const r of rows) {
    const plate = truckPlate(r);
    if (!plate) continue;
    const key = plateKey(plate);
    if (!plates.has(key)) plates.set(key, { plate, fos: new Set() });
    if (s(r.fo_id)) plates.get(key).fos.add(s(r.fo_id));
  }

  let trips = [];
  try {
    trips = await query(
      `SELECT plate, status, depart_time, return_time FROM dbo.TRANSPORT_TRIP
       WHERE trip_date = @d ORDER BY depart_time`,
      { d: date },
    );
  } catch {
    trips = null; // database down: say so rather than show 0 %
  }
  const drivers = await driverMap();

  return [...plates.entries()].map(([key, p]) => {
    const mine = (trips ?? []).filter((t) => plateKey(t.plate) === key);
    const out = mine.find((t) => t.status === 'out');
    const back = [...mine].reverse().find((t) => t.status === 'returned');
    const state = trips == null ? 'unknown' : out ? 'out' : back ? 'returned' : 'waiting';
    return {
      plate: p.plate,
      plateKey: key,
      driverName: drivers.get(key)?.fullName ?? null,
      state,
      departAt: (out ?? back) ? new Date(fromDb((out ?? back).depart_time)).toISOString() : null,
      returnAt: !out && back ? new Date(fromDb(back.return_time)).toISOString() : null,
      fos: [...p.fos],
      transfersIn: moves.filter((m) => m.toPlate && plateKey(m.toPlate) === key),
      transfersOut: moves.filter((m) => m.fromPlate && plateKey(m.fromPlate) === key),
    };
  });
}
