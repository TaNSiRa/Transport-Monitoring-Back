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
import { s, truckPlate, transfers } from '../soi8/rows.js';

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

/**
 * A plan day in the same shape as soi8_day.json, built from SOI8's live rows
 * (POST /P01_dashboard_page/fetchData) of [day].
 *
 * Every DO goes on the truck that REALLY carries it: SOI8 has already applied
 * the hand edits (a DO handed to another truck — "ฝากงานไปรถอีกคัน" — has the
 * new truck's fo_id and driver_plate; soi8/rows.js). A handed-over DO keeps
 * where it came from in docs[].movedFrom, so the trips page and the GPS card
 * can say "รับฝากจาก …" — and the geofence expects that customer from the
 * truck that took it, not from the one SAP planned.
 *
 * Only truck jobs (pickup_type TRUCK with a real plate); customer pick-ups,
 * รอจัดรถ and ไม่มี FO have no truck to follow. P01 has no release time
 * (fo_complete_time), so releaseAt is null and `released` says whether the
 * gate released the FO.
 */
export function planFromSoi8(rows, day) {
  const moved = new Map(transfers(rows).map((t) => [`${t.deliveryNo}@${t.toFoId}`, t]));
  const fos = new Map();
  for (const r of rows) {
    const plate = truckPlate(r);
    if (!plate) continue;
    const foId = s(r.fo_id);
    if (!fos.has(foId)) {
      fos.set(foId, {
        foId,
        plate,
        driver: s(r.driver_name),
        releaseAt: null,
        released: false,
        mot: s(r.mot_name),
        carrier: s(r.carrier_name),
        route: s(r.route_name),
        locationCode: s(r.delivery_location_code),
        locationName: s(r.delivery_location_name),
        customers: [],
        docs: [],
        byDo: new Map(),
      });
    }
    const fo = fos.get(foId);
    if (s(r.fo_status).toUpperCase() === 'COMPLETED') fo.released = true;
    const doNo = s(r.delivery_no);
    if (!fo.byDo.has(doNo)) {
      const t = moved.get(`${doNo}@${foId}`);
      const doc = {
        invoiceNo: s(r.invoice_no) && s(r.invoice_no) !== doNo ? s(r.invoice_no) : '',
        deliveryNo: doNo,
        customerCode: s(r.cust_no),
        customer: s(r.cust_name),
        qty: 0,
        lines: 0,
        movedFrom: t
          ? { foId: t.fromFoId, plate: t.fromPlate, status: t.status, by: t.by, at: t.at, reason: t.reason, remark: t.remark }
          : null,
      };
      fo.byDo.set(doNo, doc);
      fo.docs.push(doc);
      if (doc.customer && !fo.customers.includes(doc.customer)) fo.customers.push(doc.customer);
    }
    const doc = fo.byDo.get(doNo);
    doc.lines += 1;
    doc.qty += Number.parseFloat(s(r.material_qty)) || 0;
  }
  return {
    day,
    source: 'SOI8 /P01_dashboard_page/fetchData (live, after hand edits) · docs[].movedFrom = handed over from another truck',
    fos: [...fos.values()].map(({ byDo, ...fo }) => fo).sort((a, b) => a.foId.localeCompare(b.foId)),
  };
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
