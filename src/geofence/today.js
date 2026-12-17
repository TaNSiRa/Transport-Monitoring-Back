// Today's deliveries, worked out once and shared: the GPS page's customer
// tab and the trips page both read this, so they can never disagree about
// whether a customer has been delivered.
//
// Rule (from the office): a truck that ENTERS a customer's radius and then
// LEAVES it has delivered there. The tracker (tracker/engine.js) records each
// enter/exit from the live SIAMGPS feed in TRANSPORT_GEOFENCE_VISIT; this
// reads today's rows back.
//
// Customers are today's delivery stops in SOI8 (plan/day.js), with positions
// and radii from the customer master. A customer with no pin in the master
// cannot be geofenced: it is listed in `unpinned` so the page can ask for one.

import { realtimeOurs } from '../siamgps/fleet.js';
import { planToday, trucksInPlan } from '../plan/day.js';
import { getMaster, onMasterChange } from '../master/store.js';
import { query } from '../db/pool.js';
import { getSettings } from '../settings/store.js';
import { fromDb, toDb, bkkMidnight, bkkDate } from '../util/time.js';
import { config } from '../config.js';
import { plateKey } from '../util/plate.js';

const CACHE_MS = config.geofence.cacheMs;
const MIN = 60_000;

let cache = null; // { at, value }
onMasterChange(() => {
  cache = null; // a moved pin or a new radius must show at once
});

/**
 * Today's visits from the tracker, grouped by customer code:
 * { vehicleId, plate, driverName, from, to (ms, null while inside), minutes, counted }
 */
async function dbVisits(since, now) {
  const rows = await query(
    `SELECT vehicle_id, plate, driver_name, customer_code, enter_time, exit_time, duration_min, delivered
     FROM dbo.TRANSPORT_GEOFENCE_VISIT
     WHERE enter_time >= @since AND source = 'live' ORDER BY enter_time`,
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

/**
 * The plan's delivery locations as geofence customers (pinned in the master),
 * and the ones that have no pin yet.
 */
function planCustomers(plan) {
  const pinned = new Map();
  const unpinned = new Map();
  for (const stops of trucksInPlan(plan).values()) {
    for (const st of stops) {
      const code = st.locationCode;
      if (pinned.has(code) || unpinned.has(code)) continue;
      const m = getMaster(code);
      if (m && m.active && m.lat != null && m.lng != null) {
        pinned.set(code, { id: code, name: m.name, lat: m.lat, lng: m.lng, radiusM: m.radiusM, polygon: m.polygon, area: m.route });
      } else {
        unpinned.set(code, { code, name: m?.name ?? st.locationName, plate: st.plate, foId: st.foId });
      }
    }
  }
  return { customers: [...pinned.values()], unpinned: [...unpinned.values()] };
}

/**
 * Customers with their delivery state, from visits grouped by customer code.
 * [working] = plate keys of the trucks in today's plan: only their visits
 * count (an idle truck passing a customer neither delivers there nor
 * overstays). null = no plan to go by (SOI8 down) → every visit counts.
 */
function customersFrom(list, byCode, now, working = null) {
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  return list.map((c) => {
    const mine = (byCode.get(c.id) ?? []).filter((v) => working == null || working.has(plateKey(v.plate)));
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
 * { source: 'live', at, since, dwellMinutes, rule,
 *   plan,          today's plan from SOI8 ({ day, fos }) — empty when SOI8 is down
 *   planError,     why the plan is empty, or null
 *   customers:     [ …customer, status, deliveredAt, deliveredBy, present, visits ],
 *   unpinned:      [ { code, name, plate, foId } ] — stops with no pin in the master
 *   realtime:      [ SIAMGPS realtime records of our trucks ] }
 *
 * Throws only when SIAMGPS itself cannot be read.
 */
export async function today() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const now = Date.now();
  const since = bkkMidnight(now);
  let plan;
  let planError = null;
  const [rt] = await Promise.all([
    realtimeOurs(),
    planToday(now).then(
      (p) => { plan = p; },
      (e) => { plan = { day: bkkDate(now), fos: [] }; planError = e.message; },
    ),
  ]);
  const s = await getSettings();
  const { customers, unpinned } = planCustomers(plan);

  const value = {
    source: 'live',
    fallback: null,
    at: new Date(now).toISOString(),
    since: new Date(since).toISOString(),
    // The page's "at the customer" bar fills up to the overstay alert.
    dwellMinutes: s.get('customer_dwell_alert_min'),
    rule: 'enter-exit',
    plan,
    planError,
    customers: customersFrom(
      customers,
      await dbVisits(since, now),
      now,
      planError ? null : new Set([...trucksInPlan(plan).keys()].map(plateKey)),
    ),
    unpinned,
    realtime: rt.data ?? [],
  };
  cache = { at: Date.now(), value };
  return value;
}
