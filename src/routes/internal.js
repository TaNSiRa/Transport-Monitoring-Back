// Everything in here is INSIDE the company network.
// The Flutter dashboard is the only client. Nothing on the internet may reach it.
//
// /internal/auth/login is open; every other route needs the token it returns
// (users and passwords are SOI8's — see auth/auth.js).

import { Router } from 'express';
import { config } from '../config.js';
import { fetchDeliveries } from '../soi8/client.js';
import { overviewSteps } from '../soi8/overview.js';
import { truckReturns } from '../soi8/trucks.js';
import { transfers } from '../soi8/rows.js';
import { planFromSoi8 } from '../plan/day.js';
import { demoToday } from '../geofence/today.js';
import { buildTrips } from '../plan/trips.js';
import { demoRealtimeList } from '../siamgps/demo.js';
import {
  listMaster, masterSource, createMaster, updateMaster, deleteMaster, recomputeDistances,
  RADIUS_MIN, RADIUS_MAX,
} from '../master/store.js';
import { listDrivers, createDriver, updateDriver, deleteDriver, driverMap } from '../master/drivers.js';
import { describeSettings, updateSettings, getSettings } from '../settings/store.js';
import { login, requireAuth, whoOf } from '../auth/auth.js';
import { summary, exportXlsx } from '../summary/summary.js';
import { status as trackerStatus, resetTracker, trackerTick } from '../tracker/engine.js';
import { lineLog } from '../line/line.js';
import { sendTestAlert } from '../line/test.js';
import { ping, lastDbError } from '../db/pool.js';
import { bkkDate } from '../util/time.js';

export const internalRouter = Router();

const todayISO = () => bkkDate();
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Wraps a handler: RangeError → 400 with its (Thai) message, anything else → 500. */
const h = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ error: 'BAD_VALUE', message: e.message });
    console.error(`[${req.method} ${req.path}]`, e);
    res.status(500).json({ error: 'INTERNAL', message: e.message });
  }
};

// ── open: login + health ────────────────────────────────────────────────────

internalRouter.post('/auth/login', h(async (req, res) => {
  const r = await login(req.body?.username, req.body?.password, req.ip);
  if (!r.ok) return res.status(r.status).json({ error: 'LOGIN', message: r.message });
  res.json({ token: r.token, user: r.user, days: config.auth.tokenDays });
}));

/** For the login page's API / SQL pills. */
internalRouter.get('/auth/health', h(async (_req, res) => {
  const db = await ping();
  res.json({ api: 'ok', database: db ? 'ok' : 'down', target: config.db.target });
}));

// ── everything below needs a login ──────────────────────────────────────────

internalRouter.use(requireAuth);

internalRouter.get('/auth/me', (req, res) => res.json({ user: req.user }));

// The 3D overview shows real data from the SOI8 Delivery Final Inspection API
// and nothing else: if SOI8 cannot answer, this endpoint fails (502) and the
// page says so — it never substitutes made-up numbers.
//
// SOI8 reads SAP on every call; every open screen (3D and card view alike)
// shares one call per window and date.
const SOI8_CACHE_MS = config.soi8.cacheMs;
const soi8Cache = new Map(); // date -> { at, rows }
const SOI8_CACHE_DAYS = 4;

async function soi8Rows(date) {
  const hit = soi8Cache.get(date);
  if (hit && Date.now() - hit.at < SOI8_CACHE_MS) return hit.rows;
  const rows = await fetchDeliveries(date);
  soi8Cache.delete(date);
  soi8Cache.set(date, { at: Date.now(), rows });
  while (soi8Cache.size > SOI8_CACHE_DAYS) soi8Cache.delete(soi8Cache.keys().next().value);
  return rows;
}

/** The five pipeline stations of the 3D overview. STEP 4-2 = trucks back at the plant. */
internalRouter.get('/dashboard', async (req, res) => {
  const date = String(req.query.date ?? todayISO());
  if (!isDate(date)) return res.status(400).json({ error: 'BAD_DATE', message: 'date ต้องเป็น YYYY-MM-DD' });
  try {
    const rows = await soi8Rows(date);
    const moves = transfers(rows);
    const trucks = await truckReturns(rows, date, moves);
    const steps = overviewSteps(rows, trucks);
    res.json({ date, generatedAt: new Date().toISOString(), source: 'soi8', steps, trucks, transfers: moves });
  } catch (e) {
    res.status(502).json({ error: 'SOI8', message: e.message });
  }
});

/**
 * The raw SOI8 delivery rows for one day — what the card-style Overview
 * counts and lists itself — plus each truck's return to the plant.
 */
internalRouter.get('/deliveries', async (req, res) => {
  const date = String(req.query.date ?? todayISO());
  if (!isDate(date)) return res.status(400).json({ error: 'BAD_DATE', message: 'date ต้องเป็น YYYY-MM-DD' });
  try {
    const rows = await soi8Rows(date);
    const moves = transfers(rows);
    const trucks = await truckReturns(rows, date, moves);
    res.json({ date, generatedAt: new Date().toISOString(), source: 'soi8', rows, trucks, transfers: moves });
  } catch (e) {
    res.status(502).json({ error: 'SOI8', message: e.message });
  }
});

/**
 * One day's delivery plan straight from SOI8 — truck → FO → customers → DOs,
 * on the truck that REALLY carries each DO (after any hand-over to another
 * truck), with docs[].movedFrom saying where a handed-over DO came from.
 * Same shape as backend/data/soi8_day.json, which the trips page and the GPS
 * mockup still replay; this is what they switch to once GPS is live.
 */
internalRouter.get('/plan', async (req, res) => {
  const date = String(req.query.date ?? todayISO());
  if (!isDate(date)) return res.status(400).json({ error: 'BAD_DATE', message: 'date ต้องเป็น YYYY-MM-DD' });
  try {
    const rows = await soi8Rows(date);
    res.json({ generatedAt: new Date().toISOString(), ...planFromSoi8(rows, date), transfers: transfers(rows) });
  } catch (e) {
    res.status(502).json({ error: 'SOI8', message: e.message });
  }
});

/**
 * The trips page: one trip per FO of the plan day (a real day of
 * SOI8_DEL_FNISP_DATA, mot_name <> 'customer'), with stop states from today's
 * geofence and driver names from the driver master.
 */
internalRouter.get('/trips', h(async (_req, res) => {
  // The plan is the mockup day, so the trucks driving it are the mockup too:
  // live GPS and the live tracker's rows belong to today's real trucks, not
  // to this plan, and mixing them puts every truck "at the plant".
  // (buildTrips(await today(), …, await trackerToday(), …) once the plan is live.)
  // demoToday() is also what the GPS page's customer tab shows while GPS is
  // the mockup, so the two pages agree on every delivery.
  const s = await getSettings();
  const now = Date.now();
  const day = await demoToday(now);
  const t = { customers: day.customers, realtime: demoRealtimeList(now).data, dwellMinutes: day.dwellMinutes };
  const tracker = { trips: day.plantTrips, parks: day.parks };
  const { planDay, trips } = buildTrips(t, await driverMap(), tracker, s, now);
  res.json({ date: todayISO(), planDay, source: 'demo', dwellMinutes: t.dwellMinutes, rule: 'enter-exit', trips });
}));

// ── customer master ─────────────────────────────────────────────────────────

internalRouter.get('/master/customers', h(async (_req, res) => {
  const s = await getSettings();
  res.json({
    source: 'TRANSPORT_MASTER_CUSTOMER · เริ่มจาก SOI8_DEL_FNISP_DATA · ตำแหน่งจาก OpenStreetMap (ODbL)',
    storage: masterSource(),
    radiusMin: RADIUS_MIN,
    radiusMax: RADIUS_MAX,
    defaultRadius: s.get('default_radius_m'),
    plant: { name: s.get('plant_name'), lat: s.get('plant_lat'), lng: s.get('plant_lng'), radiusM: s.get('plant_radius_m') },
    customers: listMaster(),
  });
}));

internalRouter.post('/master/customers', h(async (req, res) => {
  res.status(201).json({ customer: await createMaster(req.body ?? {}, whoOf(req)) });
}));

/** PATCH /master/customers/:code — any of { name, route, radiusM, lat, lng, active } */
internalRouter.patch('/master/customers/:code', h(async (req, res) => {
  const c = await updateMaster(req.params.code, req.body ?? {}, whoOf(req));
  if (!c) return res.status(404).json({ error: 'NOT_FOUND', message: 'ไม่พบลูกค้ารหัสนี้' });
  res.json({ customer: c });
}));

internalRouter.delete('/master/customers/:code', h(async (req, res) => {
  const ok = await deleteMaster(req.params.code);
  if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'ไม่พบลูกค้ารหัสนี้' });
  res.json({ ok: true });
}));

/** Recompute every customer's road distance from the plant (after moving the plant). */
internalRouter.post('/master/customers/recompute-distances', h(async (req, res) => {
  res.json(await recomputeDistances(whoOf(req)));
}));

// ── driver master ───────────────────────────────────────────────────────────

internalRouter.get('/master/drivers', h(async (_req, res) => {
  res.json({ drivers: await listDrivers({ fresh: true }) });
}));

internalRouter.post('/master/drivers', h(async (req, res) => {
  res.status(201).json({ driver: await createDriver(req.body ?? {}, whoOf(req)) });
}));

internalRouter.put('/master/drivers/:id', h(async (req, res) => {
  const d = await updateDriver(Number(req.params.id), req.body ?? {}, whoOf(req));
  if (!d) return res.status(404).json({ error: 'NOT_FOUND', message: 'ไม่พบคนขับนี้' });
  res.json({ driver: d });
}));

internalRouter.delete('/master/drivers/:id', h(async (req, res) => {
  const ok = await deleteDriver(Number(req.params.id));
  if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'ไม่พบคนขับนี้' });
  res.json({ ok: true });
}));

// ── server settings (thresholds, plant, LINE) ───────────────────────────────

internalRouter.get('/settings', h(async (_req, res) => {
  res.json({
    settings: await describeSettings(),
    lineTokenSet: config.line.token.length > 0,
    db: { target: config.db.target, server: config.db.server, ok: await ping(), error: lastDbError },
    tracker: trackerStatus,
  });
}));

internalRouter.put('/settings', h(async (req, res) => {
  await updateSettings(req.body ?? {}, whoOf(req));
  res.json({ settings: await describeSettings() });
}));

/** Sends one sample LINE message of [kind] (customer_dwell | outside_park_1 | outside_park_2 | trip_summary). */
internalRouter.post('/line/test', h(async (req, res) => {
  res.json(await sendTestAlert(String(req.body?.kind ?? ''), { validateOnly: req.body?.validateOnly === true }));
}));

internalRouter.get('/line/log', h(async (req, res) => {
  res.json({ log: await lineLog({ limit: Number(req.query.limit) || 100 }) });
}));

/** Local testing: forget the tracker's bookmarks and replay today (only on the local DB). */
internalRouter.post('/tracker/replay', h(async (_req, res) => {
  if (config.db.target !== 'local') {
    return res.status(403).json({ error: 'LOCAL_ONLY', message: 'ใช้ได้เฉพาะตอนทดสอบกับฐานข้อมูลในเครื่อง' });
  }
  await resetTracker();
  res.json({ ok: true });
}));

internalRouter.post('/tracker/tick', h(async (_req, res) => {
  await trackerTick();
  res.json({ tracker: trackerStatus });
}));

// ── summary ─────────────────────────────────────────────────────────────────

internalRouter.get('/summary', h(async (req, res) => {
  res.json(await summary(req.query));
}));

/** xlsx download; ?kind=customer|outside|trips|all&from=&to=  (token in ?token= for a plain link) */
internalRouter.get('/summary/export', h(async (req, res) => {
  const { name, buffer } = await exportXlsx(req.query);
  res.setHeader('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('content-disposition', `attachment; filename="${name}"`);
  res.send(Buffer.from(buffer));
}));
