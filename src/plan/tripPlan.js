// What a plant trip was SUPPOSED to do, for the LINE trip summary
// (office, 2026-12-17):
//   - only customers on the truck's plan are listed — a stop inside another
//     customer's circle is not a delivery (old visits recorded before the
//     tracker learnt this are dropped here too);
//   - the plan's customers of THIS round the truck never delivered are listed
//     as "ไม่ได้เข้าส่ง".
//
// The round is the trips page's (plan/trips.js buildTrips → plan/rounds.js),
// so a second-round customer is not reported missing on the first round.

import { planCodesOn } from './day.js';
import { buildTrips, trackerToday } from './trips.js';
import { today } from '../geofence/today.js';
import { getSettings } from '../settings/store.js';
import { plateKey } from '../util/plate.js';
import { bkkDate } from '../util/time.js';

/** Same plant trip: departures within a minute of each other. */
const SAME_TRIP_MS = 60_000;

/**
 * [visits] = engine.js tripDetail visits (with customerCode).
 * → { visits: the ones on the truck's plan, missed: [{ customerCode,
 *     customerName }] — planned for this round, not delivered }.
 * SOI8 unreachable → visits as given, missed [] (nothing is claimed).
 */
export async function checkTripAgainstPlan(plate, departAt, returnAt, visits, now = Date.now()) {
  const key = plateKey(plate);
  const days = [...new Set([bkkDate(departAt), bkkDate(returnAt)])];
  const plans = await Promise.all(days.map((d) => planCodesOn(d)));
  if (plans.some((p) => p == null)) return { visits, missed: [] };
  const codes = new Set(plans.flatMap((p) => [...(p.get(key) ?? [])]));
  const mine = visits.filter((x) => codes.has(x.customerCode));
  return { visits: mine, missed: await missedOnRound(key, departAt, returnAt, mine, now) };
}

async function missedOnRound(key, departAt, returnAt, visits, now) {
  // the trips page only knows today's plan
  if (bkkDate(returnAt) !== bkkDate(now)) return [];
  try {
    const t = await today();
    if (t.planError) return [];
    const [s, tracker] = await Promise.all([getSettings(), trackerToday(now)]);
    const { trips } = buildTrips(t.plan, t, new Map(), tracker, s, now);
    const round = trips.find(
      (r) => plateKey(r.truckNo) === key && r.departAt != null && Math.abs(Date.parse(r.departAt) - departAt) <= SAME_TRIP_MS,
    );
    if (!round) return [];
    // delivered by either the trips page or this trip's own visits (the
    // trips page's geofence result may be a minute behind the tracker)
    const done = new Set(visits.filter((x) => x.delivered).map((x) => x.customerCode));
    const seen = new Set();
    const missed = [];
    for (const st of round.stops) {
      if (st.status === 'done' || done.has(st.customerCode) || seen.has(st.customerCode)) continue;
      seen.add(st.customerCode);
      missed.push({ customerCode: st.customerCode, customerName: st.customerName });
    }
    return missed;
  } catch {
    return [];
  }
}
