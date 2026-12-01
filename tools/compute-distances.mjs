// Fills distanceKm / durationMin / distanceSource in data/customers.json:
// road distance from the chemical plant (Thai Parkerizing, Bang Poo) to each
// delivery location, via the OSRM table service (one request per ~80 places).
// Places OSRM cannot route get the straight-line distance × 1.3 instead.
//
//   node tools/compute-distances.mjs [plantLat plantLng]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/customers.json');
const PLANT = [Number(process.argv[2] ?? 13.5443), Number(process.argv[3] ?? 100.6661)];
const OSRM = process.env.OSRM_BASE || 'https://router.project-osrm.org';
const BATCH = 80;

const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
const straightKm = (a, b) => {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const placed = doc.customers.filter((c) => c.lat != null && c.lng != null);
let road = 0;
for (let i = 0; i < placed.length; i += BATCH) {
  const chunk = placed.slice(i, i + BATCH);
  const coords = [PLANT, ...chunk.map((c) => [c.lat, c.lng])].map(([la, ln]) => `${ln},${la}`).join(';');
  const url = `${OSRM}/table/v1/driving/${coords}?sources=0&annotations=distance,duration`;
  let body = null;
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'transport-monitoring-setup/1.0' }, signal: AbortSignal.timeout(60000) });
    body = await r.json();
  } catch (e) {
    console.error('batch', i, e.message);
  }
  chunk.forEach((c, k) => {
    const d = body?.distances?.[0]?.[k + 1];
    const t = body?.durations?.[0]?.[k + 1];
    if (body?.code === 'Ok' && d != null) {
      c.distanceKm = Math.round(d / 10) / 100;
      c.durationMin = Math.round(t / 60);
      c.distanceSource = 'road';
      road++;
    } else {
      c.distanceKm = Math.round(straightKm(PLANT, [c.lat, c.lng]) * 1.3 * 100) / 100;
      c.durationMin = Math.round((c.distanceKm / 48) * 60);
      c.distanceSource = 'straight';
    }
  });
  console.log(`batch ${i / BATCH + 1}: ${body?.code ?? 'failed'}`);
  await new Promise((r) => setTimeout(r, 1500)); // be polite to the public server
}
fs.writeFileSync(FILE, JSON.stringify(doc, null, 1));
console.log(`done: ${road}/${placed.length} by road, the rest straight-line × 1.3`);
