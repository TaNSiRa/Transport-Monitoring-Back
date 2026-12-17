// The trips page: ONE ROW PER TRUCK ROUND (รอบ) — a run out of the plant and
// back — built from the plan day's FOs, the rounds they go out on
// (plan/rounds.js), today's geofence result, the tracker's plant trips
// (TRANSPORT_TRIP), open parkings (TRANSPORT_PARKING) and the latest SIAMGPS
// record. A round's stops are its customers — one per FO × cust_no on the
// FO's invoices (plan/day.js) — so a stop reads "delivered" here exactly when
// the GPS page shows that customer as delivered.
//
// Within one round the system does NOT know which customer the driver goes to
// first — the plan has no drop order. Only arriving inside a customer's radius
// tells which one it is; until then the round is just "on the way" with the
// customers still open.
//
// Each stop (FO × customer) first gets its own state:
//   delivered FO (entered the customer's radius, stayed ≥ visit_min_minutes, left)
//     returned   — the truck came back into the plant radius after delivering
//     returning  — every FO of this round is delivered, the plant trip is still out
//     delivered  — delivered, the truck is still out with other FOs of the round open
//   open FO
//     arrived    — the truck is inside this customer's radius now
//     missed     — the plant trip this FO went out on came back without it
//     (truck is out of the plant)
//       queued   — a later round: the truck must come back first
//       enroute  — this round is out and the truck is moving
//       stopped  — this round is out and the truck is stopped outside every customer
//     (truck is at the plant)
//       atPlant
//
// The round's `state` is the first of these its FOs have:
//   arrived › missed › (all returned) returned › (all delivered) returning ›
//   enroute › stopped › queued › atPlant
//
// Warnings (`flags`), shown on top of the state:
//   overstay — inside the customer longer than customer_dwell_alert_min
//   longPark — an open TRANSPORT_PARKING (stopped outside customers ≥ alert 1)
//   offline  — no GPS record for OFFLINE_MIN minutes
//   noGps    — the truck is not in SIAMGPS at all (a hired truck): nothing
//              but SOI8 is known about it

import { trucksInPlan, releaseMs } from './day.js';
import { assignRounds } from './rounds.js';
import { plateKey } from '../util/plate.js';
import { query } from '../db/pool.js';
import { fromDb, toDb, bkkMidnight, hhmm } from '../util/time.js';

/** Same threshold as the GPS page (gps_models.dart offlineAfter). */
const OFFLINE_MIN = 60;
const MIN = 60_000;

/** Coarse group, kept for anything that only knows three states. */
const GROUP = {
  returned: 'finished', returning: 'finished', delivered: 'finished',
  arrived: 'inprocess', enroute: 'inprocess', stopped: 'inprocess',
  queued: 'waiting', atPlant: 'waiting', missed: 'waiting',
};

/** Row order on the page: what needs a look first, finished last. */
const ORDER = {
  missed: 0, arrived: 1, stopped: 2, enroute: 3, returning: 4,
  queued: 5, atPlant: 6, delivered: 7, returned: 8,
};

/**
 * Today's plant trips (plus any still out from an earlier day) and the
 * parkings not yet closed, grouped by plate key.
 */
export async function trackerToday(now = Date.now()) {
  const since = bkkMidnight(now);
  const trips = await query(
    `SELECT plate, status, depart_time, return_time FROM dbo.TRANSPORT_TRIP
     WHERE source = 'live' AND (depart_time >= @since OR status = 'out') ORDER BY depart_time`,
    { since: toDb(since) },
  );
  const parks = await query(
    `SELECT plate, start_time, alert_level FROM dbo.TRANSPORT_PARKING
     WHERE source = 'live' AND end_time IS NULL AND start_time >= @from ORDER BY start_time`,
    { from: toDb(since - 24 * 3600_000) },
  );
  const group = (rows, map) => {
    const by = new Map();
    for (const r of rows) {
      const k = plateKey(r.plate);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(map(r));
    }
    return by;
  };
  return {
    trips: group(trips, (r) => ({
      status: r.status,
      departAt: fromDb(r.depart_time),
      returnAt: fromDb(r.return_time),
    })),
    parks: group(parks, (r) => ({ startAt: fromDb(r.start_time), level: r.alert_level })),
  };
}

const ms = (iso) => (iso == null ? null : Date.parse(iso));
const isoOf = (t) => (t == null ? null : new Date(t).toISOString());
const names = (legs) => legs.map((l) => l.fo.locationName).join(', ');

/**
 * [plan] = today's plan (plan/day.js planToday); [t] = geofence/today.js today().
 * [drivers] = Map plateKey → driver master entry (who drives this plate).
 * [tracker] = trackerToday(); [settings] = getSettings().
 * [gpsKeys] = plate keys SIAMGPS knows (any state) — a truck outside it has no GPS.
 */
export function buildTrips(plan, t, drivers = new Map(), tracker = null, settings = null, now = Date.now(), gpsKeys = null) {
  const byLocation = new Map(t.customers.map((c) => [c.id, c]));
  const latest = new Map(
    (t.realtime ?? []).map((r) => [plateKey(r.vehicleInfo?._vehiPlateNo), r]),
  );
  const stoppedBelow = settings?.get('stopped_speed_kmh') ?? 5;
  const dwellLimit = settings?.get('customer_dwell_alert_min') ?? t.dwellMinutes ?? 30;

  const trips = [];
  for (const [plate, fos] of trucksInPlan(plan)) {
    const key = plateKey(plate);
    const noGps = gpsKeys != null && !gpsKeys.has(key);
    const plantTrips = tracker?.trips.get(key) ?? [];
    const outTrip = plantTrips.find((p) => p.status === 'out') ?? null;
    const park = (tracker?.parks.get(key) ?? []).at(-1) ?? null;
    const gps = latest.get(key) ?? null;
    const gpsAt = ms(gps?.time);
    const offlineMin = gpsAt == null ? null : Math.floor((now - gpsAt) / MIN);
    const offline = gps == null || offlineMin >= OFFLINE_MIN;
    // Silent trackers keep their last known motion; the offline flag says so.
    const moving = gps != null && (gps.speed ?? 0) >= stoppedBelow;
    const engine = gps?.vehicleStatus === 'IDLE' ? 'on' : gps?.vehicleStatus === 'PARK' ? 'off' : null;

    // Each FO's geofence result for this truck.
    const raw = fos.map((fo) => {
      const c = byLocation.get(fo.locationCode);
      const mine = (c?.visits ?? []).filter((v) => plateKey(v.plate) === key);
      const done = mine.find((v) => v.counted) ?? null;
      const here = !done && plateKey(c?.present?.plate) === key ? mine.find((v) => v.to == null) ?? null : null;
      return { fo, done, here, doneAt: ms(done?.to), hereSince: ms(here?.from), releasedAt: releaseMs(fo) };
    });
    // Round 1 / round 2 from the plant trips and the gate release times.
    const byFo = new Map(raw.map((l) => [l.fo, l]));
    const { rounds, roundCount } = assignRounds(fos, {
      releaseAt: (fo) => byFo.get(fo).releasedAt,
      // P01 has no release time, only whether the FO was released
      released: (fo) => fo.released === true,
      visitAt: (fo) => ms((byFo.get(fo).done ?? byFo.get(fo).here)?.from),
      plantTrips,
      dayStart: bkkMidnight(now),
    });
    const legs = rounds.map((r) => ({ ...byFo.get(r.fo), round: r.round, roundSource: r.source, plantTrip: r.trip }));
    // The round that is out now: the one its plant trip carries, otherwise
    // (nothing matched to the trip yet) the earliest round with an FO open.
    const outRound = outTrip
      ? legs.find((l) => l.plantTrip === outTrip)?.round ??
        Math.min(...legs.filter((l) => !l.done).map((l) => l.round))
      : null;

    // Each FO's own state.
    for (const leg of legs) {
      const sameRound = legs.filter((l) => l.round === leg.round);
      if (leg.done) {
        const back = plantTrips.find((p) => p.status === 'returned' && p.returnAt >= leg.doneAt);
        if (back) { leg.state = 'returned'; leg.backAt = back.returnAt; }
        else if (outTrip && sameRound.every((l) => l.done)) leg.state = 'returning';
        else leg.state = 'delivered';
      } else if (leg.here) leg.state = 'arrived';
      else if (leg.plantTrip?.returnAt != null) { leg.state = 'missed'; leg.backAt = leg.plantTrip.returnAt; }
      else if (outTrip) leg.state = leg.round !== outRound ? 'queued' : moving ? 'enroute' : 'stopped';
      else leg.state = 'atPlant';
    }

    // One row per round.
    for (let round = 1; round <= roundCount; round++) {
      const mine = legs.filter((l) => l.round === round);
      if (!mine.length) continue;
      const has = (s) => mine.some((l) => l.state === s);
      const all = (...s) => mine.every((l) => s.includes(l.state));
      const done = mine.filter((l) => l.done);
      const open = mine.filter((l) => !l.done);
      const at = mine.find((l) => l.state === 'arrived') ?? null;
      const lastDoneAt = done.length ? Math.max(...done.map((l) => l.doneAt)) : null;

      let state;
      let since = null;
      if (at) { state = 'arrived'; since = at.hereSince; }
      else if (has('missed')) { state = 'missed'; since = mine.find((l) => l.state === 'missed').backAt; }
      else if (all('returned')) { state = 'returned'; since = Math.max(...mine.map((l) => l.backAt)); }
      else if (all('returned', 'returning', 'delivered')) {
        state = has('returning') ? 'returning' : 'delivered'; since = lastDoneAt;
      }
      else if (has('enroute')) { state = 'enroute'; since = outTrip?.departAt ?? null; }
      else if (has('stopped')) { state = 'stopped'; since = park?.startAt ?? null; }
      else if (has('queued')) state = 'queued';
      else state = 'atPlant';

      const flags = [];
      if (at && at.hereSince != null) {
        const m = Math.floor((now - at.hereSince) / MIN);
        if (m >= dwellLimit) flags.push({ kind: 'overstay', minutes: m, limit: dwellLimit });
      }
      if (park && ['enroute', 'stopped', 'returning'].includes(state)) {
        flags.push({ kind: 'longPark', minutes: Math.floor((now - park.startAt) / MIN), level: park.level });
      }
      if (noGps) {
        flags.push({ kind: 'noGps' });
      } else if (offline && !['returned', 'delivered'].includes(state)) {
        flags.push({ kind: 'offline', minutes: offlineMin });
      }

      const sources = mine.map((l) => l.roundSource);
      const releases = mine.map((l) => l.releasedAt).filter((x) => x != null);
      const tripId = `${plate}#${round}`;
      const stops = mine.map((leg, i) => {
        const docs = leg.fo.docs.map((d) => ({
          doNo: d.invoiceNo || d.deliveryNo,
          qty: Math.round(d.qty),
          // handed over from another truck (SOI8 hand edit) — plan/day.js planFromSoi8
          movedFrom: d.movedFrom ?? null,
        }));
        // done · arrived · missed · enroute (the round is out) · waiting
        const status = leg.done ? 'done' : leg.state === 'arrived' || leg.state === 'missed' ? leg.state
          : leg.state === 'enroute' || leg.state === 'stopped' ? 'enroute' : 'waiting';
        return {
          stopId: leg.fo.stopId ?? leg.fo.foId,
          tripId,
          foId: leg.fo.foId,
          plannedSeq: i + 1,
          customerCode: leg.fo.locationCode,
          customerName: leg.fo.locationName,
          address: leg.fo.route,
          docs,
          totalQty: docs.reduce((a, d) => a + d.qty, 0),
          status,
          // the order the driver actually took, from the geofence
          visitOrder: null,
          checkinAt: (leg.done ?? leg.here)?.from ?? null,
          checkoutAt: leg.done?.to ?? null,
          releasedAt: isoOf(leg.releasedAt),
        };
      });
      const visited = stops.filter((s) => s.checkinAt).sort((a, b) => ms(a.checkinAt) - ms(b.checkinAt));
      visited.forEach((s, i) => { s.visitOrder = i + 1; });

      const current = at ?? (['enroute', 'stopped'].includes(state) && open.length === 1 ? open[0] : null);
      // The plant trip this round went out on (TRANSPORT_TRIP).
      const plantTrip = mine.find((l) => l.plantTrip)?.plantTrip ?? null;
      trips.push({
        tripId,
        round,
        roundCount,
        // SIAMGPS vehicle id, so the GPS page can find this truck's rounds
        vehicleId: gps?.vehicleInfo?._id ?? null,
        departAt: isoOf(plantTrip?.departAt),
        returnAt: isoOf(plantTrip?.returnAt),
        // gps = confirmed by a plant trip · release = released, truck not out
        // yet · plan = not released, so only a guess (the next round)
        roundSource: sources.includes('gps') ? 'gps' : sources.includes('release') ? 'release' : 'plan',
        releasedAt: isoOf(releases.length ? Math.min(...releases) : null),
        foIds: [...new Set(mine.map((l) => l.fo.foId))],
        driverCode: plate,
        // The driver master wins; SOI8's driver_name is the fallback.
        driverName: drivers.get(key)?.fullName || mine[0].fo.driver || '-',
        driverPhone: drivers.get(key)?.phone || null,
        truckNo: plate,
        departPlan: '',
        status: GROUP[state],
        state,
        since: isoOf(since),
        engine: state === 'stopped' ? engine : null,
        detail: noGps && state === 'atPlant'
          ? `ไม่มี GPS ในระบบ SIAMGPS · ${names(mine)}`
          : detailOf(state, { mine, open, done, at, since, now, engine, lastDoneAt, outRound, releases }),
        flags,
        stopCount: stops.length,
        doneCount: done.length,
        currentStop: current ? { customerName: current.fo.locationName, status: current.state === 'arrived' ? 'arrived' : 'enroute' } : null,
        stops,
      });
    }
  }
  trips.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.truckNo.localeCompare(b.truckNo) || a.round - b.round);
  return { planDay: plan.day, trips };
}

/**
 * The "รายละเอียด" column, in the office's words. Times and counts go first:
 * customer names are long and the column cuts them off.
 */
function detailOf(state, { mine, open, done, at, since, now, engine, lastDoneAt, outRound, releases }) {
  const released = mine.some((l) => l.fo.released);
  const mins = since == null ? null : Math.max(0, Math.floor((now - since) / MIN));
  // One customer left: that is where the truck is going. More than one: it is
  // going to one of them, the system cannot tell which.
  const where = open.length === 1 ? `→ ${names(open)}` : `เหลือ ${open.length} ราย · ${names(open)}`;
  const finished = mine.length > 1 ? `ส่งครบ ${mine.length} ราย เสร็จ ${hhmm(lastDoneAt)}` : `ส่ง ${hhmm(lastDoneAt)}`;
  switch (state) {
    case 'returned': return `${finished} · ถึงโรงงาน ${hhmm(since)}`;
    case 'returning': return `${finished} · กำลังกลับโรงงาน`;
    case 'delivered': return finished;
    case 'arrived': return `อยู่มา ${mins ?? 0} นาที · ${at.fo.locationName}`;
    case 'missed': {
      const missed = mine.filter((l) => l.state === 'missed');
      return `กลับโรงงาน ${hhmm(since)} · ไม่ได้ส่ง ${names(missed)}`;
    }
    case 'enroute': return where;
    case 'stopped': {
      const how = engine === 'on' ? 'จอดติดเครื่อง' : engine === 'off' ? 'จอดดับเครื่อง' : 'จอด';
      return `${how}${mins != null ? ` ${mins} นาที` : ''} · ${where}`;
    }
    case 'queued': return `รอรถกลับจากรอบ ${outRound ?? 'ก่อนหน้า'} · ${names(mine)}`;
    default:
      if (releases.length) return `ปล่อย FO ${hhmm(Math.min(...releases))} · ${names(mine)}`;
      return released ? `ปล่อย FO แล้ว · ${names(mine)}` : `ยังไม่ปล่อย FO · ${names(mine)}`;
  }
}
