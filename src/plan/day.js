// The delivery plan the mockup runs: one real day of SOI8_DEL_FNISP_DATA
// (mot_name <> 'customer'), snapshotted read-only into backend/data/
// soi8_day.json. "Today" in the mockup is that day replayed on today's clock.
//
// Where a truck stops is the CUSTOMER (cust_no / cust_name on each invoice),
// not SOI8's delivery_location: one FO often carries invoices of several
// customers in one estate and the truck drops at each. So the plan is read
// as STOPS — one per FO × customer — and everything downstream (rounds,
// trips, geofence, demo GPS) works on stops. A stop keeps the FO's fields
// (foId, plate, releaseAt, …); locationCode/locationName are the customer's.
//
// A truck with two FOs either takes both on one run or comes back for a
// second round — plan/rounds.js tells which from the release times (releaseAt
// = fo_complete_time) and the plant trips.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bkkMidnight } from '../util/time.js';

const FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../data/soi8_day.json',
);

let cache = null;

/** { day, source, fos: [{ foId, plate, driver, releaseAt, mot, carrier, route, locationCode, locationName, customers, docs }] } */
export function loadDay() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    cache = { day: null, fos: [] };
  }
  return cache;
}

/**
 * When [fo] was released at the gate (SOI8 fo_complete_time), replayed on the
 * day of [now] like everything else in the mockup: epoch ms, or null when it
 * has no release time. [future] keeps releases later than [now] (the demo
 * plans the whole day ahead); otherwise they have not happened yet → null.
 */
export function releaseMs(fo, now = Date.now(), { future = false } = {}) {
  const { day } = loadDay();
  if (!fo.releaseAt || !day) return null;
  const at = Date.parse(fo.releaseAt) + (bkkMidnight(now) - Date.parse(`${day}T00:00:00+07:00`));
  return future || at <= now ? at : null;
}

/**
 * One FO → one stop per customer on its invoices:
 * { ...fo, stopId: 'foId:custCode', locationCode: custCode, locationName: custName, docs: that customer's }
 */
export function stopsOf(fo) {
  const byCust = new Map();
  for (const d of fo.docs ?? []) {
    const code = d.customerCode || fo.locationCode;
    if (!byCust.has(code)) byCust.set(code, { name: d.customer || fo.locationName, docs: [] });
    byCust.get(code).docs.push(d);
  }
  if (!byCust.size) byCust.set(fo.locationCode, { name: fo.locationName, docs: [] });
  return [...byCust].map(([code, c]) => ({
    ...fo,
    stopId: `${fo.foId}:${code}`,
    locationCode: code,
    locationName: c.name,
    docs: c.docs,
  }));
}

/** Stops grouped by truck plate, in FO id then customer order (plan/rounds.js gives the running order). */
export function trucksInPlan() {
  const byPlate = new Map();
  for (const fo of loadDay().fos) {
    if (!byPlate.has(fo.plate)) byPlate.set(fo.plate, []);
    byPlate.get(fo.plate).push(...stopsOf(fo));
  }
  for (const list of byPlate.values()) list.sort((a, b) => a.stopId.localeCompare(b.stopId));
  return byPlate;
}
