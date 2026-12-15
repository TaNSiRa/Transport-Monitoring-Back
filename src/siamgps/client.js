// SIAMGPS Public API client (Revision 1.2.3, 27 April 2026 — adds
// vehicleMarkerType and vehicleGroups to the vehicle info).
//
// The doc lives at data/SIAMGPS-PublicAPI-siriprakan_token 15Dec2569.pdf; its
// token is in backend/.env (SIAMGPS_TOKEN) and nowhere else.
//
// Why this runs on the server and not in the Flutter page:
//   * the Bearer token grants read access to the whole fleet — it must not be
//     shipped to every browser that opens the dashboard;
//   * one cached upstream call serves every open tab.
//
// Responses are passed through in SIAMGPS's own shape (vehicleInfo, location
// GeoJSON [lng, lat], vehicleStatus, fuel, battery, input[] …).

import { config } from '../config.js';

export const SIAMGPS = {
  base: config.siamgps.base,
  token: config.siamgps.token,
  timeoutMs: config.siamgps.timeoutMs,
};

/** Playback refuses windows longer than this (doc p.27: "ไม่เกิน 3 วัน"). */
export const PLAYBACK_MAX_MS = 3 * 24 * 3600 * 1000;

export class SiamGpsError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    // No token / bad token / not allowed — a setup problem, not an outage.
    this.needsSetup = status === null || status === 401 || status === 403;
  }
}

const MESSAGES = {
  400: 'คำขอไม่ถูกต้อง (400)',
  401: 'token ไม่ถูกต้องหรือไม่ได้ส่ง token (401)',
  403: 'token นี้ไม่มีสิทธิ์เรียกข้อมูลนี้ (403)',
};

/** The last answer from SIAMGPS, for /internal/gps/status and the Settings page. */
export const lastUpstream = { ok: null, status: null, message: null, at: null };

function note(error) {
  Object.assign(lastUpstream, {
    ok: !error,
    status: error?.status ?? null,
    message: error?.message ?? null,
    at: new Date().toISOString(),
  });
}

async function get(path, query) {
  try {
    const body = await request(path, query);
    note(null);
    return body;
  } catch (e) {
    note(e);
    throw e;
  }
}

async function request(path, query) {
  if (!SIAMGPS.token) {
    throw new SiamGpsError(null, 'ยังไม่ได้ตั้ง SIAMGPS_TOKEN ใน backend/.env');
  }
  const url = new URL(path, SIAMGPS.base);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  let res;
  try {
    res = await fetch(url, {
      headers: { authorization: `Bearer ${SIAMGPS.token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(SIAMGPS.timeoutMs),
    });
  } catch (e) {
    throw new SiamGpsError(502, `ต่อ SIAMGPS ไม่ได้ (${e.name === 'TimeoutError' ? 'timeout' : e.message})`);
  }

  let body = null;
  try {
    body = await res.json();
  } catch {
    // fall through — reported below with the HTTP status
  }
  if (!res.ok || (body && typeof body.status === 'number' && body.status !== 200)) {
    const status = res.ok ? body.status : res.status;
    throw new SiamGpsError(status, body?.message ?? MESSAGES[status] ?? `SIAMGPS ตอบ ${status}`);
  }
  return body;
}

/** GET /vehicles — every vehicle in the organisation. */
export const vehicles = () => get('/vehicles');

/** GET /realtime/list — the latest record for every vehicle (since 1.2.1). */
export const realtimeList = () => get('/realtime/list');

/** GET /realtime/listByVehicleId/{id} — the latest record for one vehicle. */
export const realtimeById = (id) => get(`/realtime/listByVehicleId/${encodeURIComponent(id)}`);

/**
 * GET /playback/listByVehicleId — history for one vehicle.
 * [startDate]/[endDate] are ISO 8601 in UTC; at most 3 days apart.
 */
export const playback = (vehicleId, startDate, endDate) =>
  get('/playback/listByVehicleId', { vehicleId, startDate, endDate });
