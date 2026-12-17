// Trucks that have finished the day: every FO of today's plan delivered and
// the truck back inside the plant radius afterwards — every round of the
// truck reads "returned" on the trips page (plan/trips.js buildTrips, the
// same rules, so the page and the tracker never disagree).
//
// From that moment the tracker treats the truck like one with no work (office
// rule, 2026-12-17): it still records trips and visits, but it no longer
// watches where the truck parks and sends it no LINE alert. A round that came
// back without a customer ("missed"), a stop with no pin in the customer
// master, or an FO added later all mean "not finished" — watched as before.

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
    return { day: t.plan.day, at: finishedFrom(trips) };
  } catch {
    return none;
  }
}

/**
 * Trips-page rows → Map plateKey → when the truck finished: only trucks whose
 * every round is "returned", at the latest of those returns.
 */
export function finishedFrom(trips) {
  const rounds = new Map(); // plateKey → [returned-at | null per round]
  for (const r of trips) {
    const k = plateKey(r.truckNo);
    if (!rounds.has(k)) rounds.set(k, []);
    rounds.get(k).push(r.state === 'returned' && r.since ? Date.parse(r.since) : null);
  }
  const at = new Map();
  for (const [k, list] of rounds) {
    if (list.every((x) => x != null && !Number.isNaN(x))) at.set(k, Math.max(...list));
  }
  return at;
}
