// Today's deliveries, worked out once and shared: the GPS page's customer
// tab and the trips page both read this, so they can never disagree about
// whether a customer has been delivered.
//
// Rule (from the office): a truck that ENTERS a customer's radius and then
// LEAVES it has delivered there. Customers are the plan day's delivery
// locations, with positions and radii from the customer master.
//
// Where the visits come from follows the GPS source:
//   live  — the tracker (tracker/engine.js) records each enter/exit in
//           TRANSPORT_GEOFENCE_VISIT; this reads today's rows back.
//   demo  — worked out straight from the mockup fleet (demoDay), the same
//           numbers the trips page uses. The database is not read: on the
//           server the tracker does not record mockup data, so the table is
//           empty and the two pages would disagree.

import * as siamgps from '../siamgps/client.js';
import { resolve } from '../siamgps/source.js';
import { demoCustomers, demoDay, demoRealtimeList, setDemoYard } from '../siamgps/demo.js';
import { onMasterChange } from '../master/store.js';
import { query } from '../db/pool.js';
import { getSettings } from '../settings/store.js';
import { fromDb, toDb, bkkMidnight } from '../util/time.js';
import { config } from '../config.js';

const CACHE_MS = config.geofence.cacheMs;
const MIN = 60_000;

let cache = null; // { at, value }
onMasterChange(() => {
  cache = null; // a moved pin or a new radius must show at once
});

/**
 * One visit, whatever its source:
 * { vehicleId, plate, driverName, from, to (ms, null while inside), minutes, counted }
 */

/** Today's visits from the tracker, grouped by customer code. */
async function dbVisits(since, now) {
  const rows = await query(
    `SELECT vehicle_id, plate, driver_name, customer_code, enter_time, exit_time, duration_min, delivered
     FROM dbo.TRANSPORT_GEOFENCE_VISIT WHERE enter_time >= @since ORDER BY enter_time`,
    { since: toDb(since) },
  );
  const by = new Map();
  for (const r of rows) {
    const from = fromDb(r.enter_time);
    const to = fromDb(r.exit_time);
    if (!by.has(r.customer_code)) by.set(r.customer_code, []);
    by.get(r.customer_code).push({
      vehicleId: r.vehicle_id,
      plate: r.plate,
      driverName: r.driver_name,
      from,
      to,
      minutes: r.duration_min ?? Math.floor(((to ?? now) - from) / MIN),
      counted: !!r.delivered,
    });
  }
  return by;
}

/** The mockup day's visits, in the same shape. */
function demoVisits(day, now) {
  const by = new Map();
  for (const [code, list] of day.visits) {
    by.set(
      code,
      list.map((v) => {
        const from = Date.parse(v.from);
        const to = v.to == null ? null : Date.parse(v.to);
        return {
          vehicleId: v.vehicleId,
          plate: v.plate,
          driverName: null,
          from,
          to,
          minutes: Math.floor(((to ?? now) - from) / MIN),
          counted: v.counted,
        };
      }),
    );
  }
  return by;
}

/** Customers with their delivery state, from visits grouped by customer code. */
function customersFrom(byCode, now) {
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  return demoCustomers().map((c) => {
    const mine = byCode.get(c.id) ?? [];
    const done = mine.find((v) => v.counted);
    const here = mine.find((v) => v.to == null);
    let status = 'pending';
    if (done) status = 'delivered';
    else if (here) status = 'dwelling';
    return {
      ...c,
      status,
      deliveredAt: done ? iso(done.to) : null,
      deliveredBy: done ? { vehicleId: done.vehicleId, plate: done.plate } : null,
      present: here
        ? { vehicleId: here.vehicleId, plate: here.plate, since: iso(here.from), minutes: Math.floor((now - here.from) / MIN) }
        : null,
      visits: mine.map((v) => ({ ...v, from: iso(v.from), to: iso(v.to) })),
    };
  });
}

/**
 * The mockup day as both pages see it — customers with delivery states plus
 * the plant trips and open parkings the trips page needs.
 * → { customers, plantTrips, parks, dwellMinutes }
 */
export async function demoToday(now = Date.now()) {
  const s = await getSettings();
  setDemoYard(s.get('plant_lat'), s.get('plant_lng'));
  const day = demoDay(now, {
    visitMin: s.get('visit_min_minutes'),
    parkAlert1: s.get('outside_park_alert1_min'),
    parkAlert2: s.get('outside_park_alert2_min'),
  });
  return {
    customers: customersFrom(demoVisits(day, now), now),
    plantTrips: day.plantTrips,
    parks: day.parks,
    dwellMinutes: s.get('customer_dwell_alert_min'),
  };
}

/**
 * { source, fallback, at, since, dwellMinutes,
 *   customers: [ …customer, status, deliveredAt, deliveredBy, present, visits ],
 *   realtime:  [ SIAMGPS realtime records ] }
 */
export async function today() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const now = Date.now();
  const since = bkkMidnight(now);
  const { source, data: realtime, fallback } = await resolve(
    async () => (await siamgps.realtimeList()).data ?? [],
    () => demoRealtimeList(now).data,
  );
  const s = await getSettings();
  const customers =
    source === 'demo'
      ? (await demoToday(now)).customers
      : customersFrom(await dbVisits(since, now), now);

  const value = {
    source,
    fallback,
    at: new Date(now).toISOString(),
    since: new Date(since).toISOString(),
    // The page's "at the customer" bar fills up to the overstay alert.
    dwellMinutes: s.get('customer_dwell_alert_min'),
    rule: 'enter-exit',
    customers,
    realtime,
  };
  cache = { at: Date.now(), value };
  return value;
}
