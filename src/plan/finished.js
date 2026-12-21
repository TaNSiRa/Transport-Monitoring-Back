// Trucks that have finished the day: every FO of today's plan delivered and
// the truck back inside the plant radius afterwards — every round of the
// truck reads "returned" on the trips page (plan/trips.js buildTrips, the
// same rules, so the page and the tracker never disagree).
//
// From that moment the tracker treats the truck like one with no work (office
// rule, 2026-12-17): it still records trips and visits, but it no longer
// watches where the truck parks and sends it no LINE alert. A round that came
// back without a customer ("missed", กลับโดยส่งไม่ครบ) counts as back too
// (office rule 2026-12-21) — unless the truck has left the plant again since.
// A stop with no pin in the customer master, or an FO added later, still
// mean "not finished" — watched as before.

import { today } from '../geofence/today.js';
import { buildTrips, trackerToday } from './trips.js';
import { getSettings } from '../settings/store.js';
import { plateKey } from '../util/plate.js';

/**
 * { day, at: Map plateKey → when the truck got back with all its work done
 * (epoch ms) }. Unknown (SOI8 or SIAMGPS down) = nobody finished: every truck
 * is watched as before.
 */
export async function finishedTrucks(now = Date.now()) {
  const none = { day: null, at: new Map() };
  try {
    const t = await today();
    if (t.planError) return none;
    const [s, tracker] = await Promise.all([getSettings(), trackerToday(now)]);
    const { trips } = buildTrips(t.plan, t, new Map(), tracker, s, now);
    const outSince = new Map();
    for (const [k, list] of tracker.trips) {
      const out = list.find((p) => p.status === 'out');
      if (out?.departAt != null) outSince.set(k, out.departAt);
    }
    return { day: t.plan.day, at: finishedFrom(trips, outSince) };
  } catch {
    return none;
  }
}

/**
 * Trips-page rows → Map plateKey → when the truck finished: only trucks whose
 * every round is "returned" or "missed" (กลับโดยส่งไม่ครบ — back at the plant
 * all the same, office rule 2026-12-21), at the latest of those returns.
 * [outSince] = Map plateKey → departure of the plant trip out now: a truck
 * that left again after coming back short may be taking the missed customer
 * its load, so it is watched until it is back.
 */
export function finishedFrom(trips, outSince = new Map()) {
  const rounds = new Map(); // plateKey → [{ at: back-at | null, missed }] per round
  for (const r of trips) {
    const k = plateKey(r.truckNo);
    if (!rounds.has(k)) rounds.set(k, []);
    const back = (r.state === 'returned' || r.state === 'missed') && r.since ? Date.parse(r.since) : null;
    rounds.get(k).push({ at: back, missed: r.state === 'missed' });
  }
  const at = new Map();
  for (const [k, list] of rounds) {
    if (!list.every((x) => x.at != null && !Number.isNaN(x.at))) continue;
    const last = Math.max(...list.map((x) => x.at));
    const out = outSince.get(k);
    if (list.some((x) => x.missed) && out != null && out > last) continue;
    at.set(k, last);
  }
  return at;
}
