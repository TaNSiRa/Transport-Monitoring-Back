// The delivery plan the mockup runs: one real day of SOI8_DEL_FNISP_DATA
// (mot_name <> 'customer'), snapshotted read-only into backend/data/
// soi8_day.json. "Today" in the mockup is that day replayed on today's clock.
//
// Every FO goes to exactly one delivery location (true in a year of data).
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

/** FOs grouped by truck plate, in FO id order (plan/rounds.js gives the running order). */
export function trucksInPlan() {
  const byPlate = new Map();
  for (const fo of loadDay().fos) {
    if (!byPlate.has(fo.plate)) byPlate.set(fo.plate, []);
    byPlate.get(fo.plate).push(fo);
  }
  for (const list of byPlate.values()) list.sort((a, b) => a.foId.localeCompare(b.foId));
  return byPlate;
}
