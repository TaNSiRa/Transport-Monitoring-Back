// Which SIAMGPS vehicles are ours.
//
// The SIAMGPS organisation holds every site's trucks (39 on 2026-12-15:
// เคมีบางปู, เหมราช, ACT, SRP, ชุบบางปู …). This dashboard, its tracker and
// its LINE alerts follow only the Chemical 8 trucks:
//   · every plate in the driver master (TRANSPORT_MASTER_DRIVER, active), and
//   · every truck that carries a DO for this plant today in SOI8 (a stand-in
//     truck not in the master yet still gets followed on the day it works).
// Plates are compared with plateKey, so "ฒญ5273" (SIAMGPS) = "ฒญ-5273" (SOI8).

import * as siamgps from './client.js';
import { config } from '../config.js';
import { driverMap } from '../master/drivers.js';
import { cachedDeliveries } from '../soi8/client.js';
import { truckPlate } from '../soi8/rows.js';
import { plateKey } from '../util/plate.js';
import { bkkDate } from '../util/time.js';

/** Plate keys of our trucks today. Never throws (SOI8 down → driver master only). */
export async function fleetKeys(now = Date.now()) {
  const keys = new Set((await driverMap()).keys());
  try {
    // which trucks work today changes slowly: SOI8 (→ SAP) at most every 5 min
    for (const r of await cachedDeliveries(bkkDate(now), { maxAgeMs: 5 * 60_000, staleOnError: true })) {
      const p = truckPlate(r);
      if (p) keys.add(plateKey(p));
    }
  } catch {
    // SOI8 unreachable: the driver master alone
  }
  return keys;
}

/**
 * Plate keys of the trucks that carry a DO in SOI8 on [day] (YYYY-MM-DD,
 * Bangkok) — the trucks that work that day. A truck of the driver master that
 * is not among them is idle: followed on the map, but not alerted for parking.
 * null when SOI8 cannot say (unreachable and nothing cached).
 */
export async function workingKeys(day) {
  try {
    const rows = await cachedDeliveries(day, { maxAgeMs: 5 * 60_000, staleOnError: true });
    return new Set(rows.map(truckPlate).filter(Boolean).map(plateKey));
  } catch {
    return null;
  }
}

export const plateOfInfo =(info) => (info?._vehiPlateNo ?? '').trim() || (info?._name ?? '').trim();

const ours = (keys, info) => keys.has(plateKey(plateOfInfo(info)));

let realtimeCache = null; // { at, payload }

/**
 * GET /realtime/list, our trucks only. Every open page and the tracker share
 * one upstream call per SIAMGPS_REALTIME_CACHE_MS.
 */
export async function realtimeOurs() {
  if (realtimeCache && Date.now() - realtimeCache.at < config.siamgps.realtimeCacheMs) {
    return { ...realtimeCache.payload, cached: true };
  }
  const [body, keys] = await Promise.all([siamgps.realtimeList(), fleetKeys()]);
  const data = (body.data ?? []).filter((r) => ours(keys, r.vehicleInfo));
  const payload = { ...body, totalRecord: data.length, fleetTotal: body.data?.length ?? 0, data, at: new Date().toISOString() };
  realtimeCache = { at: Date.now(), payload };
  return { ...payload, cached: false };
}

/** GET /vehicles, our trucks only. */
export async function vehiclesOurs() {
  const [body, keys] = await Promise.all([siamgps.vehicles(), fleetKeys()]);
  const data = (body.data ?? []).filter((v) => ours(keys, v));
  return { ...body, totalRecord: data.length, data };
}

let known = { at: 0, keys: null };

/**
 * Plate keys of every vehicle SIAMGPS has (any site), re-read every 10 min.
 * A truck of ours outside this set has no GPS at all (a hired truck), not
 * just a silent tracker. null until SIAMGPS has answered once.
 */
export async function gpsPlateKeys() {
  if (Date.now() - known.at < 10 * 60_000) return known.keys;
  try {
    const v = await siamgps.vehicles();
    known = { at: Date.now(), keys: new Set((v.data ?? []).map((x) => plateKey(plateOfInfo(x)))) };
  } catch {
    known.at = Date.now() - 9 * 60_000; // try again in a minute
  }
  return known.keys;
}
