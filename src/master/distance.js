// Road distance from the plant (ไทยปาร์คเกอร์ไรซิ่ง บางปู) to a customer, via
// OSRM (OpenStreetMap routing). If OSRM cannot be reached the straight-line
// distance × 1.3 is used instead and marked "straight".

import { config } from '../config.js';

const R = 6371;
const rad = (d) => (d * Math.PI) / 180;

export function straightKm(aLat, aLng, bLat, bLng) {
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const round2 = (n) => Math.round(n * 100) / 100;

function fallback(plant, lat, lng) {
  const km = round2(straightKm(plant.lat, plant.lng, lat, lng) * 1.3);
  return { distanceKm: km, durationMin: Math.round((km / 48) * 60), distanceSource: 'straight' };
}

async function osrmTable(plant, points) {
  const coords = [[plant.lat, plant.lng], ...points].map(([la, ln]) => `${ln},${la}`).join(';');
  const url = `${config.osrmBase.replace(/\/+$/, '')}/table/v1/driving/${coords}?sources=0&annotations=distance,duration`;
  const r = await fetch(url, {
    headers: { 'user-agent': 'transport-monitoring/1.0' },
    signal: AbortSignal.timeout(30_000),
  });
  const body = await r.json();
  if (body.code !== 'Ok') throw new Error(body.message ?? body.code);
  return points.map((_, i) => ({
    d: body.distances?.[0]?.[i + 1],
    t: body.durations?.[0]?.[i + 1],
  }));
}

/** { distanceKm, durationMin, distanceSource } for one place. */
export async function distanceFromPlant(plant, lat, lng) {
  try {
    const [res] = await osrmTable(plant, [[lat, lng]]);
    if (res.d == null) return fallback(plant, lat, lng);
    return { distanceKm: round2(res.d / 1000), durationMin: Math.round(res.t / 60), distanceSource: 'road' };
  } catch {
    return fallback(plant, lat, lng);
  }
}

/** Same for many places at once (batches of 80); [points] = [[lat, lng], …]. */
export async function distancesFromPlant(plant, points) {
  const out = [];
  for (let i = 0; i < points.length; i += 80) {
    const chunk = points.slice(i, i + 80);
    let res = null;
    try {
      res = await osrmTable(plant, chunk);
    } catch {
      res = null;
    }
    chunk.forEach(([lat, lng], k) => {
      const r = res?.[k];
      out.push(
        r?.d != null
          ? { distanceKm: round2(r.d / 1000), durationMin: Math.round(r.t / 60), distanceSource: 'road' }
          : fallback(plant, lat, lng),
      );
    });
    if (i + 80 < points.length) await new Promise((r) => setTimeout(r, 1200)); // public server: go easy
  }
  return out;
}
