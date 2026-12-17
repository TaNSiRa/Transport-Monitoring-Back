// Today's delivery plan, straight from SOI8 (POST /P01_dashboard_page/fetchData,
// after the hand edits): truck → FO → customers → DOs.
//
// Where a truck stops is the CUSTOMER (cust_no / cust_name on each invoice),
// not SOI8's delivery_location: one FO often carries invoices of several
// customers in one estate and the truck drops at each. So the plan is read
// as STOPS — one per FO × customer — and everything downstream (rounds,
// trips, geofence) works on stops. A stop keeps the FO's fields (foId, plate,
// released, …); locationCode/locationName are the customer's.
//
// A truck with two FOs either takes both on one run or comes back for a
// second round — plan/rounds.js tells which from the plant trips.

import { cachedDeliveries } from '../soi8/client.js';
import { bkkDate } from '../util/time.js';
import { s, truckPlate, transfers } from '../soi8/rows.js';
import { plateKey } from '../util/plate.js';

/** Today's plan (Bangkok date of [now]); SOI8's rows are shared and cached. */
export async function planToday(now = Date.now()) {
  const day = bkkDate(now);
  // the trips/GPS pages poll often; SOI8 (→ SAP) at most once a minute, and
  // the last good plan while SOI8 is failing
  return planFromSoi8(await cachedDeliveries(day, { maxAgeMs: 60_000, staleOnError: true }), day);
}

/**
 * When [fo] was released at the gate, epoch ms — or null: P01 has no release
 * time (release_time), only whether it was released (fo.released = fo_status
 * COMPLETED, set by the guard's Release; RECHECKED ALL = loaded, not out yet).
 */
export function releaseMs(fo) {
  const at = fo.releaseAt ? Date.parse(fo.releaseAt) : NaN;
  return Number.isNaN(at) ? null : at;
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
 * A plan day built from SOI8's live rows (POST /P01_dashboard_page/fetchData)
 * of [day]: { day, source, fos: [{ foId, plate, driver, releaseAt, released,
 * mot, carrier, route, locationCode, locationName, customers, docs }] }.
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
 * (release_time), so releaseAt is null and `released` says whether the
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

/** [plan]'s stops grouped by truck plate, in FO id then customer order (plan/rounds.js gives the running order). */
/**
 * The customers each truck delivers to on [day] (Bangkok date): Map plateKey →
 * Set of customer codes — or null when SOI8 cannot say. The tracker counts a
 * truck "at a customer" only for these (office rule, 2026-12-17): a
 * neighbour's circle the truck parks in is not a delivery.
 */
export async function planCodesOn(day) {
  try {
    const plan = planFromSoi8(await cachedDeliveries(day, { maxAgeMs: 60_000, staleOnError: true }), day);
    const out = new Map();
    for (const [plate, stops] of trucksInPlan(plan)) {
      out.set(plateKey(plate), new Set(stops.map((st) => st.locationCode)));
    }
    return out;
  } catch {
    return null;
  }
}

export function trucksInPlan(plan) {
  const byPlate = new Map();
  for (const fo of plan.fos) {
    if (!byPlate.has(fo.plate)) byPlate.set(fo.plate, []);
    byPlate.get(fo.plate).push(...stopsOf(fo));
  }
  for (const list of byPlate.values()) list.sort((a, b) => a.stopId.localeCompare(b.stopId));
  return byPlate;
}
