// Customer master (TRANSPORT_MASTER_CUSTOMER): every delivery location with a
// position, a geofence radius and the road distance from the plant.
//
// Started from SOI8_DEL_FNISP_DATA (mot_name <> 'customer', read-only) and
// OpenStreetMap lookups — see backend/data/README.md and
// database/02_seed_master.sql. The office adds, edits and deletes customers on
// the ลูกค้า page; the geofence uses every change straight away.
//
// The list is held in memory (the tracker reads it every tick) and reloaded
// from the database after each change and every minute.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from '../db/pool.js';
import { getSettings } from '../settings/store.js';
import { distanceFromPlant, distancesFromPlant } from './distance.js';
import { distanceM } from '../geofence/detect.js';

const FALLBACK_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/customers.json');

export const RADIUS_MIN = 50;
export const RADIUS_MAX = 3000;

let cache = { list: [], byCode: new Map(), at: 0, source: 'none' };
const listeners = new Set();
const RELOAD_MS = 60_000;

// The `customers` column is no longer used: each row is one customer, so it
// only ever holds ["<name>"] (kept in step with name, never sent to the app).
const onlyName = (name) => JSON.stringify([name]);

/** area_polygon as stored (JSON), or null when unset / unreadable. */
function readPolygon(v) {
  if (!v) return null;
  try {
    const p = JSON.parse(v);
    return Array.isArray(p) && p.length >= 3 ? p : null;
  } catch {
    return null;
  }
}

function shape(r) {
  const num = (v) => (v == null ? null : Number(v));
  return {
    code: r.code,
    name: r.name,
    route: r.route ?? '',
    fos: r.fo_count ?? 0,
    lat: num(r.lat),
    lng: num(r.lng),
    radiusM: r.radius_m,
    // Outline drawn on the map ([[lat, lng], …]) — replaces the circle; null = circle.
    polygon: readPolygon(r.area_polygon),
    geoSource: r.geo_source ?? 'none',
    osmName: r.osm_name ?? null,
    distanceKm: num(r.distance_km),
    durationMin: r.duration_min ?? null,
    distanceSource: r.distance_source ?? null,
    active: !!r.active,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString().replace('Z', '') : null,
    updatedBy: r.updated_by ?? null,
  };
}

function setCache(list, source) {
  cache = { list, byCode: new Map(list.map((c) => [c.code, c])), at: Date.now(), source };
  for (const fn of listeners) fn();
}

/** (Re)loads the master from the database; the JSON file only if the DB was never reachable. */
export async function loadMaster() {
  try {
    const rows = await query('SELECT * FROM dbo.TRANSPORT_MASTER_CUSTOMER ORDER BY fo_count DESC, name');
    setCache(rows.map(shape), 'db');
  } catch (e) {
    if (cache.source === 'db') return cache.list; // keep the last good copy
    try {
      const list = (JSON.parse(fs.readFileSync(FALLBACK_FILE, 'utf8')).customers ?? []).map((c) => ({ ...c, active: true }));
      setCache(list, 'file');
    } catch {
      setCache([], 'none');
    }
    console.warn(`[master] อ่านลูกค้าจากฐานข้อมูลไม่ได้ (${e.message}) — ใช้ไฟล์ customers.json ชั่วคราว (แก้ไขไม่ได้)`);
  }
  return cache.list;
}

setInterval(() => void loadMaster(), RELOAD_MS).unref();

export const listMaster = () => cache.list;
export const masterSource = () => cache.source;
export const getMaster = (code) => cache.byCode.get(code) ?? null;
/** Customers the geofence watches: active, with a position. */
export const geofenceCustomers = () => cache.list.filter((c) => c.active && c.lat != null && c.lng != null);

/** Called whenever the master changes, so cached geofence results refresh. */
export function onMasterChange(fn) {
  listeners.add(fn);
}

function requireDb() {
  if (cache.source !== 'db') throw new Error('ต่อฐานข้อมูลไม่ได้ — ตอนนี้แก้ไขรายชื่อลูกค้าไม่ได้');
}

function checkRadius(radiusM) {
  const r = Math.round(Number(radiusM));
  if (!Number.isFinite(r) || r < RADIUS_MIN || r > RADIUS_MAX) {
    throw new RangeError(`รัศมีต้องอยู่ระหว่าง ${RADIUS_MIN}–${RADIUS_MAX} เมตร`);
  }
  return r;
}

function checkPosition(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  // Thailand's bounding box, give or take — catches swapped lat/lng.
  if (!(la > 5 && la < 21 && ln > 97 && ln < 106)) {
    throw new RangeError('ตำแหน่งที่เลือกอยู่นอกประเทศไทย กรุณาเลือกใหม่บนแผนที่');
  }
  return [Number(la.toFixed(6)), Number(ln.toFixed(6))];
}

export const POLYGON_MAX_POINTS = 60;

/**
 * An outline drawn on the map: [[lat, lng], …], 3 to POLYGON_MAX_POINTS
 * corners, each within RADIUS_MAX of the customer's pin (a corner far away is
 * a stray click). null / [] = remove the outline (back to the circle).
 * Returns the JSON to store, or null.
 */
function checkPolygon(polygon, pinLat, pinLng) {
  if (polygon == null || (Array.isArray(polygon) && polygon.length === 0)) return null;
  if (!Array.isArray(polygon) || polygon.length < 3) {
    throw new RangeError('พื้นที่ต้องมีอย่างน้อย 3 มุม');
  }
  if (polygon.length > POLYGON_MAX_POINTS) {
    throw new RangeError(`พื้นที่มีได้ไม่เกิน ${POLYGON_MAX_POINTS} มุม`);
  }
  if (pinLat == null || pinLng == null) throw new RangeError('กำหนดตำแหน่งหมุดลูกค้าก่อนวาดพื้นที่');
  const pts = polygon.map((p) => {
    if (!Array.isArray(p) || p.length !== 2) throw new RangeError('รูปแบบพื้นที่ไม่ถูกต้อง');
    const [la, ln] = checkPosition(p[0], p[1]);
    if (distanceM(la, ln, pinLat, pinLng) > RADIUS_MAX) {
      throw new RangeError(`มุมของพื้นที่ต้องอยู่ห่างหมุดลูกค้าไม่เกิน ${RADIUS_MAX} เมตร`);
    }
    return [la, ln];
  });
  return JSON.stringify(pts);
}

const text = (v, max) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, max) || null);

async function plant() {
  const s = await getSettings();
  return { lat: s.get('plant_lat'), lng: s.get('plant_lng') };
}

/** New customer: { code, name, route?, lat, lng, radiusM? }. */
export async function createMaster(body, user) {
  requireDb();
  const code = text(body.code, 20);
  const name = text(body.name, 300);
  if (!code) throw new RangeError('ต้องใส่รหัสลูกค้า (delivery location code)');
  if (!name) throw new RangeError('ต้องใส่ชื่อลูกค้า');
  if (getMaster(code)) throw new RangeError(`มีลูกค้ารหัส ${code} อยู่แล้ว`);
  const s = await getSettings();
  const radius = checkRadius(body.radiusM ?? s.get('default_radius_m'));
  let lat = null;
  let lng = null;
  let dist = { distanceKm: null, durationMin: null, distanceSource: null };
  if (body.lat != null && body.lng != null) {
    [lat, lng] = checkPosition(body.lat, body.lng);
    dist = await distanceFromPlant(await plant(), lat, lng);
  }
  await query(
    `INSERT INTO dbo.TRANSPORT_MASTER_CUSTOMER
       (code, name, route, customers, fo_count, lat, lng, radius_m, geo_source, distance_km, duration_min, distance_source, active, updated_by)
     VALUES (@code, @name, @route, @customers, 0, @lat, @lng, @radius, @geo, @dkm, @dmin, @dsrc, @active, @u)`,
    {
      code, name, route: text(body.route, 100), customers: onlyName(name),
      lat, lng, radius, geo: lat == null ? 'none' : 'manual',
      dkm: dist.distanceKm, dmin: dist.durationMin, dsrc: dist.distanceSource,
      active: body.active == null ? true : !!body.active, u: user ?? null,
    },
  );
  await loadMaster();
  return getMaster(code);
}

/** Edits: any of name, route, radiusM, lat+lng, polygon, active. */
export async function updateMaster(code, body = {}, user) {
  requireDb();
  const c = getMaster(code);
  if (!c) return null;
  const sets = [];
  const p = { code, u: user ?? null };
  if (body.name != null) {
    const name = text(body.name, 300);
    if (!name) throw new RangeError('ต้องใส่ชื่อลูกค้า');
    sets.push('name = @name', 'customers = @customers');
    p.name = name;
    p.customers = onlyName(name);
  }
  if (body.route != null) {
    sets.push('route = @route');
    p.route = text(body.route, 100);
  }
  if (body.radiusM != null) {
    sets.push('radius_m = @radius');
    p.radius = checkRadius(body.radiusM);
  }
  if (body.active != null) {
    sets.push('active = @active');
    p.active = !!body.active;
  }
  if (body.lat != null || body.lng != null) {
    const [lat, lng] = checkPosition(body.lat, body.lng);
    const dist = await distanceFromPlant(await plant(), lat, lng);
    sets.push("lat = @lat, lng = @lng, geo_source = 'manual', distance_km = @dkm, duration_min = @dmin, distance_source = @dsrc");
    Object.assign(p, { lat, lng, dkm: dist.distanceKm, dmin: dist.durationMin, dsrc: dist.distanceSource });
  }
  // `polygon` present (even null / []) = set or remove the outline.
  if (body.polygon !== undefined) {
    sets.push('area_polygon = @polygon');
    p.polygon = checkPolygon(body.polygon, p.lat ?? c.lat, p.lng ?? c.lng);
  }
  if (!sets.length) return c;
  await query(
    `UPDATE dbo.TRANSPORT_MASTER_CUSTOMER SET ${sets.join(', ')}, updated_at = GETDATE(), updated_by = @u WHERE code = @code`,
    p,
  );
  await loadMaster();
  return getMaster(code);
}

export async function deleteMaster(code) {
  requireDb();
  const rows = await query('DELETE FROM dbo.TRANSPORT_MASTER_CUSTOMER OUTPUT DELETED.code WHERE code = @code', { code });
  await loadMaster();
  return rows.length > 0;
}

/** Recomputes every customer's road distance (after the plant moved). */
export async function recomputeDistances(user) {
  requireDb();
  const placed = cache.list.filter((c) => c.lat != null && c.lng != null);
  const res = await distancesFromPlant(await plant(), placed.map((c) => [c.lat, c.lng]));
  let road = 0;
  for (let i = 0; i < placed.length; i++) {
    if (res[i].distanceSource === 'road') road++;
    await query(
      `UPDATE dbo.TRANSPORT_MASTER_CUSTOMER SET distance_km = @dkm, duration_min = @dmin, distance_source = @dsrc,
         updated_at = GETDATE(), updated_by = @u WHERE code = @code`,
      { code: placed[i].code, dkm: res[i].distanceKm, dmin: res[i].durationMin, dsrc: res[i].distanceSource, u: user ?? null },
    );
  }
  await loadMaster();
  return { total: placed.length, road };
}
