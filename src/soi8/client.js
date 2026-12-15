// SOI8 Delivery Final Inspection API — the real source for the 3D overview.
//
// Same call the SOI8 front makes for its own 3D page
// (SOI8-DEL-FINAL-INSPEC-FRONT/lib/page/P08_floor3d_page/P08_floor3d_page.dart):
//
//   POST {SOI8_API_BASE}/P01_dashboard_page/fetchData   { dateSeleted: 'YYYY-MM-DD' }
//   -> 200 [ DeliveryModel, … ]   one row per DO line, read live from SAP
//
// No login is needed for this endpoint. It hits SAP on every call, so callers
// should cache (routes/internal.js does).

import { config } from '../config.js';

export const SOI8 = {
  base: config.soi8.base,
  timeoutMs: config.soi8.timeoutMs,
};

export class Soi8Error extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

/** Delivery rows for one day. [date] is 'YYYY-MM-DD' in local time. */
export async function fetchDeliveries(date) {
  let res;
  try {
    res = await fetch(new URL('/P01_dashboard_page/fetchData', SOI8.base), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ dateSeleted: date }),
      signal: AbortSignal.timeout(SOI8.timeoutMs),
    });
  } catch (e) {
    const why =
      e.name === 'TimeoutError'
        ? 'timeout'
        : (e.cause?.code ?? e.cause?.errors?.[0]?.code ?? e.message);
    throw new Soi8Error(`ต่อ SOI8 (${SOI8.base}) ไม่ได้ — ${why}`);
  }

  let body = null;
  try {
    body = await res.json();
  } catch {
    // reported below
  }
  if (!res.ok || !Array.isArray(body)) {
    const msg = body?.message ?? `HTTP ${res.status}`;
    throw new Soi8Error(`SOI8 ตอบกลับผิดรูปแบบ: ${msg}`, res.status);
  }
  return body;
}

// SOI8 reads SAP on every call, and SAP throttles (HTTP 429 seen on
// 2026-12-15), so every caller shares one call per window and date:
//   · the overview pages: SOI8_CACHE_MS (fresh numbers, errors shown as such)
//   · the GPS side (which trucks are ours, today's plan): a longer window,
//     and the last good rows while SOI8 is failing
// Only one request per date is in flight at a time, and after a failure
// SOI8 is left alone for RETRY_MS — every caller gets that error (or the
// last good rows) meanwhile.
const cache = new Map(); // date -> { at, rows }
const inflight = new Map(); // date -> Promise<rows>
const failed = new Map(); // date -> { at, error }
const CACHE_DAYS = 4;
const RETRY_MS = 60_000;

/**
 * fetchDeliveries(date), cached.
 * [maxAgeMs]     rows younger than this are reused (default SOI8_CACHE_MS)
 * [staleOnError] answer with the last good rows (any age) when SOI8 fails
 */
export async function cachedDeliveries(date, { maxAgeMs = config.soi8.cacheMs, staleOnError = false } = {}) {
  const hit = cache.get(date);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.rows;
  const fail = failed.get(date);
  if (fail && Date.now() - fail.at < RETRY_MS) {
    if (staleOnError && hit) return hit.rows;
    throw fail.error;
  }
  if (!inflight.has(date)) {
    inflight.set(
      date,
      fetchDeliveries(date)
        .then((rows) => {
          failed.delete(date);
          cache.delete(date);
          cache.set(date, { at: Date.now(), rows });
          while (cache.size > CACHE_DAYS) cache.delete(cache.keys().next().value);
          return rows;
        })
        .catch((error) => {
          failed.set(date, { at: Date.now(), error });
          throw error;
        })
        .finally(() => inflight.delete(date)),
    );
  }
  try {
    return await inflight.get(date);
  } catch (e) {
    if (staleOnError && hit) return hit.rows;
    throw e;
  }
}
