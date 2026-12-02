// Builds backend/data/customers.json — the customer master — with ONE ROW PER
// CUSTOMER (SOI8 cust_no / cust_name): the place a truck actually delivers.
// delivery_location_code/name is no longer used: one FO often carries the
// invoices of several customers in one estate, and the truck drops at each.
//
//   node tools/build-customer-master.mjs <SOI8 history export .xlsx> [--no-geocode]
//
// The .xlsx is SOI8's own history export (P04 "export Excel" of
// SOI8_DEL_FNISP_DATA, read-only). Rows with MOT "Customer" (self pick-up)
// are skipped.
//
// Positions, in this order:
//   1. the previous customers.json entry with the same code (cust_no and
//      delivery_location_code share one code list), so positions and radii the
//      office already set are kept;
//   2. OpenStreetMap Nominatim, when it finds the name within 25 km of (3);
//   3. "area": the delivery location this customer's FOs went to most often,
//      spread 0.4–1.5 km so its geofence does not sit on another customer's.
// Nominatim answers are cached in data/geocode-cache.json (1 request/second).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { AREAS } from '../src/plan/areas.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '../data/customers.json');
const CACHE = path.resolve(here, '../data/geocode-cache.json');
const DEFAULT_RADIUS = 300;
const MAX_OSM_KM = 25;

const src = process.argv[2];
const geocode = !process.argv.includes('--no-geocode');
if (!src) {
  console.error('usage: node tools/build-customer-master.mjs <history.xlsx> [--no-geocode]');
  process.exit(1);
}

// ── one entry per cust_no from the export ──────────────────────────────────
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(src);
const ws = wb.worksheets[0];
const col = {};
ws.getRow(1).eachCell((c, i) => (col[String(c.value).trim()] = i));
const get = (r, k) => String(r.getCell(col[k]).value ?? '').trim();

const byCode = new Map();
ws.eachRow((r, n) => {
  if (n === 1 || get(r, 'MOT Name').toLowerCase() === 'customer') return;
  const code = get(r, 'Cust No');
  if (!code) return;
  let c = byCode.get(code);
  if (!c) byCode.set(code, (c = { code, names: {}, routes: {}, fos: new Set(), locs: {} }));
  const bump = (o, k) => k && (o[k] = (o[k] ?? 0) + 1);
  bump(c.names, get(r, 'Cust Name'));
  bump(c.routes, get(r, 'Route Name'));
  const fo = get(r, 'FO ID');
  if (!c.fos.has(fo)) {
    c.fos.add(fo);
    bump(c.locs, get(r, 'Delivery Location Code'));
  }
});
const ranked = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k]) => k);

// ── positions ──────────────────────────────────────────────────────────────
const previous = fs.existsSync(OUT)
  ? new Map(JSON.parse(fs.readFileSync(OUT, 'utf8')).customers.map((c) => [c.code, c]))
  : new Map();
const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};

const rad = (d) => (d * Math.PI) / 180;
const km = (a, b) => {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const hash = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
function spread([lat, lng], key) {
  const h = hash(key);
  const angle = ((h % 360) * Math.PI) / 180;
  const metres = 400 + (h % 1100);
  return [
    Number((lat + (metres * Math.cos(angle)) / 111_320).toFixed(6)),
    Number((lng + (metres * Math.sin(angle)) / (111_320 * Math.cos(rad(lat)))).toFixed(6)),
  ];
}

/** Where this customer's goods were dropped most often (a placed location). */
function nearLocation(c) {
  for (const code of ranked(c.locs)) {
    const p = previous.get(code);
    if (p?.lat != null && p?.lng != null) return [p.lat, p.lng];
  }
  return AREAS[ranked(c.routes)[0]] ?? null;
}

const query = (name) =>
  name
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(CO\.?|LTD\.?|LIMITED|PUBLIC|COMPANY|CORPORATION|CORP\.?|INC\.?)\b/gi, ' ')
    .replace(/[.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

async function lookup(name) {
  const q = query(name);
  if (q in cache) return cache[q];
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({ q, countrycodes: 'th', format: 'jsonv2', limit: '5' });
  let hits = [];
  try {
    const r = await fetch(url, {
      headers: { 'user-agent': 'transport-monitoring-setup/1.0', 'accept-language': 'en' },
      signal: AbortSignal.timeout(20000),
    });
    hits = r.ok ? await r.json() : [];
  } catch {
    hits = null; // not cached: try again next run
  }
  await new Promise((r) => setTimeout(r, 1100)); // Nominatim: max 1 request/second
  if (hits == null) return [];
  cache[q] = hits.map((h) => ({ lat: Number(h.lat), lng: Number(h.lon), name: h.display_name }));
  return cache[q];
}

const customers = [];
const tally = { kept: 0, osm: 0, area: 0, none: 0 };
const list = [...byCode.values()].sort((a, b) => b.fos.size - a.fos.size);
for (const c of list) {
  const name = ranked(c.names)[0];
  const route = ranked(c.routes)[0] ?? '';
  const old = previous.get(c.code);
  if (old) {
    customers.push({ ...old, name: old.name || name, route: old.route || route, customers: [old.name || name], fos: c.fos.size });
    tally.kept++;
    continue;
  }
  const near = nearLocation(c);
  let lat = null;
  let lng = null;
  let geoSource = 'none';
  let osmName = null;
  if (geocode && near) {
    const hit = (await lookup(name)).find((h) => km(near, [h.lat, h.lng]) <= MAX_OSM_KM);
    if (hit) {
      [lat, lng, geoSource, osmName] = [Number(hit.lat.toFixed(6)), Number(hit.lng.toFixed(6)), 'osm', hit.name];
    }
  }
  if (lat == null && near) {
    [lat, lng] = spread(near, c.code);
    geoSource = 'area';
  }
  tally[geoSource]++;
  customers.push({
    code: c.code, name, route, customers: [name], fos: c.fos.size,
    lat, lng, geoSource, osmName, radiusM: DEFAULT_RADIUS, updatedAt: null,
  });
}

const dropped = [...previous.keys()].filter((code) => !byCode.has(code));
fs.writeFileSync(OUT, JSON.stringify({ customers }, null, 1));
fs.writeFileSync(CACHE, JSON.stringify(cache, null, 1));
console.log(`wrote ${customers.length} customers to ${OUT}`, JSON.stringify(tally));
console.log(`dropped ${dropped.length} delivery locations that are not a customer: ${dropped.join(', ')}`);
