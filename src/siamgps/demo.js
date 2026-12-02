// Mockup feed for the GPS page, shaped exactly like the SIAMGPS Public API
// (Revision 1.2.2 — the one that adds altitude, satellites and fuel):
//   location.coordinates  [lng, lat]  (GeoJSON order, not lat/lng!)
//   speed km/h · mileage metres · heading degrees · fuel % (-1 = no sensor)
//   battery.external/internal volts · vehicleStatus PARK|IDLE|MOVING|RUNNING
//
// What the trucks do comes from a real day of SOI8_DEL_FNISP_DATA
// (plan/day.js): the same plates, the same FOs, driving to the same delivery
// locations — positions and radii from the customer master. That day is
// replayed on today's clock, so the trips page, the geofence and the map all
// describe one consistent day.
//
// Each truck leaves the yard at its own time, drives to its FO locations in
// order (straight lines — a mockup, not a router), unloads, and drives back;
// FOs of a later round (plan/rounds.js) wait for the truck to come back.
// Two trucks are parked at a customer for good, mid-delivery, and two have no
// job that day (one of them offline).

import { trucksInPlan, releaseMs } from '../plan/day.js';
import { assignRounds } from '../plan/rounds.js';
import { plateKey } from '../util/plate.js';
import { onSettingsChange } from '../settings/store.js';
import { AREAS, nearestArea } from '../plan/areas.js';
import { getMaster } from '../master/store.js';

const MIN = 60_000;
const TZ_MS = 7 * 60 * MIN; // Bangkok, no daylight saving
const DAY = 24 * 60 * MIN;

/** Epoch ms of the Bangkok midnight that starts the day containing [at]. */
export function localMidnight(at) {
  return Math.floor((at + TZ_MS) / DAY) * DAY - TZ_MS;
}

/**
 * The plant (ไทยปาร์คเกอร์ไรซิ่ง โรงงานเคมี บางปู) — every run starts and ends
 * here. Follows the plant position in the settings (setDemoYard), so demo
 * trucks really leave and come back through the plant radius.
 */
let YARD = [13.5443, 100.6661];
const YARD_ADDRESS = 'ไทยปาร์คเกอร์ไรซิ่ง โรงงานเคมี นิคมอุตสาหกรรมบางปู สมุทรปราการ';

export function setDemoYard(lat, lng) {
  if (Number.isFinite(lat) && Number.isFinite(lng)) YARD = [lat, lng];
}
// The plant moved on the customer page: demo trucks leave from the new spot at once.
onSettingsChange((s) => setDemoYard(s.get('plant_lat'), s.get('plant_lng')));

/**
 * Trucks that pull over on the way out (not at a customer) for this many
 * minutes — so the outside-parking alerts (15 / 30 min) have something to
 * catch in the mockup.
 */
const ROADSIDE_STOP = { 'ผท-3236': 18, '71-1363': 34, 'ยข-1520': 22 };

/** Trucks that stay at their first customer for good, mid-delivery (the FO's other customers stay pending). */
const PARKED_AT_CUSTOMER = {
  '72-6364': { minutesAgo: 35, status: 'PARK' }, // at its first customer 35 min, still unloading
  'บต-8316': { minutesAgo: 4, status: 'IDLE' }, // just pulled in, not 10 minutes yet
};

/** Fleet vehicles with no job on the plan day. */
const SPARE = [
  { plate: 'ยข-4270', mot: '4W (2 Ton) Truck' },
  { plate: '72-5487', mot: '6W Truck', lastSeenMin: 312 },
];

const TYPE = {
  '4W (1 Ton) Truck': { name: 'กระบะ 1 ตัน', volt: 12, burn: 0.1 },
  '4W (2 Ton) Truck': { name: 'กระบะ 2 ตัน', volt: 12, burn: 0.12 },
  '4W (3-3.6 Ton) Truck': { name: '4 ล้อใหญ่ 3.5 ตัน', volt: 12, burn: 0.14 },
  '6W Truck': { name: '6 ล้อ', volt: 24, burn: 0.18 },
  '10W Truck': { name: '10 ล้อ', volt: 24, burn: 0.22 },
};
const typeOf = (mot) => TYPE[mot] ?? { name: mot || 'รถบรรทุก', volt: 24, burn: 0.15 };

// ── geometry ────────────────────────────────────────────────────────────────

const rad = (d) => (d * Math.PI) / 180;
function km([aLat, aLng], [bLat, bLng]) {
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function bearing([aLat, aLng], [bLat, bLng]) {
  const y = Math.sin(rad(bLng - aLng)) * Math.cos(rad(bLat));
  const x =
    Math.cos(rad(aLat)) * Math.sin(rad(bLat)) -
    Math.sin(rad(aLat)) * Math.cos(rad(bLat)) * Math.cos(rad(bLng - aLng));
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}
/** Road time: straight-line distance × 1.3 at an average 48 km/h. */
const driveMs = (a, b) => Math.max(12, Math.round(((km(a, b) * 1.3) / 48) * 60)) * MIN;
const hash = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

// ── where an FO goes ────────────────────────────────────────────────────────

/** The delivery location of an FO, from the master (area centre if missing). */
function locationOf(fo) {
  const m = getMaster(fo.locationCode);
  if (m && m.lat != null && m.lng != null) {
    return { code: fo.locationCode, name: m.name, lat: m.lat, lng: m.lng, radiusM: m.radiusM ?? 300, area: m.route };
  }
  // No master entry yet: the area centre, spread a little per location (as
  // tools/build-customer-master.mjs does) so two customers in one estate never share
  // a point — the geofence could not tell them apart.
  const [aLat, aLng] = AREAS[fo.route] ?? YARD;
  const h = hash(fo.locationCode);
  const angle = ((h % 360) * Math.PI) / 180;
  const metres = 400 + (h % 1100);
  return {
    code: fo.locationCode,
    name: fo.locationName,
    lat: aLat + (metres * Math.cos(angle)) / 111_320,
    lng: aLng + (metres * Math.sin(angle)) / (111_320 * Math.cos(rad(aLat))),
    radiusM: 300,
    area: fo.route,
  };
}

// ── the fleet and its day ───────────────────────────────────────────────────

/** Vehicles with their segments for the day of [now]. Rebuilt per call. */
function buildFleet(now) {
  const midnight = localMidnight(now);
  const plan = trucksInPlan();
  const plates = [...plan.keys()].sort();
  const fleet = [];
  let id = 311201;

  plates.forEach((plate, i) => {
    const fos = plan.get(plate);
    const t = typeOf(fos[0].mot);
    const v = {
      id: id++, plate, type: t.name, volt: t.volt, burn: t.burn, fos,
      fuelBase: plate === 'บว 9361' ? 31 : 62 + (hash(plate) % 33),
      noFuelSensor: plate === '73-3301',
      door: t.volt === 24 ? 'ประตูตู้สินค้า' : null,
      segs: [],
    };
    const anchored = PARKED_AT_CUSTOMER[plate];
    if (anchored) {
      const dest = locationOf(fos[0]);
      const at = [dest.lat, dest.lng];
      const arrive = now - anchored.minutesAgo * MIN;
      const leave = arrive - driveMs(YARD, at);
      v.segs.push({ k: 'park', from: -Infinity, to: leave, at: YARD });
      v.segs.push({ k: 'drive', from: leave, to: arrive, a: YARD, b: at, fo: fos[0] });
      v.segs.push({ k: 'stop', from: arrive, to: Infinity, at, fo: fos[0], status: anchored.status });
    } else {
      // Staggered departures from 06:40, as a dispatcher would send them.
      let t0 = midnight + (6 * 60 + 40 + i * 17) * MIN;
      let pos = YARD;
      v.segs.push({ k: 'park', from: -Infinity, to: t0, at: YARD });
      // A second round (released hours after the first, plan/rounds.js): back
      // to the plant first, and out again once its FO is released.
      const { rounds } = assignRounds(fos, {
        releaseAt: (fo) => releaseMs(fo, now, { future: true }),
        visitAt: () => null,
        dayStart: midnight,
      });
      rounds.forEach(({ fo, round }, k) => {
        if (k > 0 && round !== rounds[k - 1].round) {
          const back = driveMs(pos, YARD);
          v.segs.push({ k: 'drive', from: t0, to: t0 + back, a: pos, b: YARD, fo: null });
          t0 += back;
          const out = Math.max(t0 + 15 * MIN, (releaseMs(fo, now, { future: true }) ?? t0) + 8 * MIN);
          v.segs.push({ k: 'park', from: t0, to: out, at: YARD });
          t0 = out;
          pos = YARD;
        }
        const dest = locationOf(fo);
        const at = [dest.lat, dest.lng];
        const d = driveMs(pos, at);
        const rest = k === 0 ? ROADSIDE_STOP[plate] : null;
        if (rest) {
          // pull over 45% of the way there, then carry on
          const mid = [pos[0] + (at[0] - pos[0]) * 0.45, pos[1] + (at[1] - pos[1]) * 0.45];
          const d1 = Math.round(d * 0.45);
          v.segs.push({ k: 'drive', from: t0, to: t0 + d1, a: pos, b: mid, fo });
          t0 += d1;
          v.segs.push({ k: 'rest', from: t0, to: t0 + rest * MIN, at: mid, fo });
          t0 += rest * MIN;
          v.segs.push({ k: 'drive', from: t0, to: t0 + (d - d1), a: mid, b: at, fo });
          t0 += d - d1;
        } else {
          v.segs.push({ k: 'drive', from: t0, to: t0 + d, a: pos, b: at, fo });
          t0 += d;
        }
        // Unloading: 25–54 min at an FO's first customer, 10–24 min at each
        // further customer of the same FO (a few invoices, same estate).
        const sameFo = k > 0 && rounds[k - 1].fo.foId === fo.foId;
        const h = hash(fo.stopId ?? fo.foId);
        const dwell = (sameFo ? 10 + (h % 15) : 25 + (h % 30)) * MIN;
        v.segs.push({ k: 'stop', from: t0, to: t0 + dwell, at, fo });
        t0 += dwell;
        pos = at;
      });
      const back = driveMs(pos, YARD);
      v.segs.push({ k: 'drive', from: t0, to: t0 + back, a: pos, b: YARD, fo: null });
      v.segs.push({ k: 'park', from: t0 + back, to: Infinity, at: YARD });
    }
    fleet.push(v);
  });

  for (const s of SPARE) {
    const t = typeOf(s.mot);
    fleet.push({
      id: id++, plate: s.plate, type: t.name, volt: t.volt, burn: t.burn, fos: [],
      fuelBase: 70 + (hash(s.plate) % 25), noFuelSensor: false, door: null,
      lastSeenMin: s.lastSeenMin ?? null,
      segs: [{ k: 'park', from: -Infinity, to: Infinity, at: YARD }],
    });
  }
  return fleet;
}

/** Where [v] is at [t], plus the numbers a tracker would report. */
function stateAt(v, t) {
  let kmDone = 0;
  let seg = v.segs[0];
  for (const s of v.segs) {
    if (t >= s.from && t < s.to) {
      seg = s;
      break;
    }
    if (s.k === 'drive' && t >= s.to) kmDone += km(s.a, s.b);
  }
  let lat;
  let lng;
  let heading = 0;
  let speed = 0;
  let status = 'PARK';
  let address = YARD_ADDRESS;
  let doorOpen = false;

  if (seg.k === 'drive') {
    const f = Math.min(1, Math.max(0, (t - seg.from) / (seg.to - seg.from)));
    lat = seg.a[0] + (seg.b[0] - seg.a[0]) * f;
    lng = seg.a[1] + (seg.b[1] - seg.a[1]) * f;
    kmDone += km(seg.a, seg.b) * f;
    heading = bearing(seg.a, seg.b);
    // Slow at both ends (yards, estate gates), cruising in between.
    const edge = Math.min(t - seg.from, seg.to - t) < 4 * MIN;
    const cruise = Math.min(85, 38 + km(seg.a, seg.b) * 0.5);
    speed = Math.max(8, Math.round((edge ? 22 : cruise) + Math.sin(t / 47_000 + v.id) * 5));
    status = speed > 60 ? 'RUNNING' : 'MOVING';
    address = `ระหว่างทาง · ใกล้${nearestArea(lat, lng)}`;
  } else {
    [lat, lng] = seg.at;
    if (seg.k === 'stop') {
      status = seg.status ?? (t - seg.from < 3 * MIN ? 'IDLE' : 'PARK');
      address = `${seg.fo.locationName} (${seg.fo.route})`;
      doorOpen = true;
    } else if (seg.k === 'rest') {
      status = t - seg.from < 10 * MIN ? 'IDLE' : 'PARK';
      address = `ข้างทาง · ใกล้${nearestArea(lat, lng)}`;
    }
  }
  const fuel = v.noFuelSensor ? -1 : Math.max(4, Math.round(v.fuelBase - kmDone * v.burn));
  return { lat, lng, heading, speed, status, address, doorOpen, kmDone, fuel };
}

// ── payload builders (SIAMGPS shape) ────────────────────────────────────────

const vehicleInfo = (v) => ({ _id: v.id, _name: `${v.plate} ${v.type}`, _vehiPlateNo: v.plate });
const point = (lat, lng) => ({
  type: 'Point',
  coordinates: [Number(lng.toFixed(6)), Number(lat.toFixed(6))],
});

function record(v, at, { withInfo, exact = false }) {
  const offline = v.lastSeenMin != null;
  const t = offline ? Math.min(at, Date.now() - v.lastSeenMin * MIN) : at;
  const s = stateAt(v, t);
  const step = s.status === 'PARK' ? 5 * MIN : 30_000;
  const time = exact || offline ? t : Math.floor(t / step) * step;
  const engineOn = s.status !== 'PARK';
  const nominal = v.volt === 24 ? (engineOn ? 27.6 : 24.8) : engineOn ? 13.9 : 12.6;
  const r = {
    location: point(s.lat, s.lng),
    gpsFix: !offline,
    time: new Date(time).toISOString(),
    speed: s.speed,
    mileage: Math.round(80_000_000 + (hash(v.plate) % 90_000) * 1000 + s.kmDone * 1000),
    heading: s.heading,
    altitude: 3 + (v.id % 9),
    satellites: offline ? 0 : s.speed > 0 ? 14 + (Math.floor(at / 90_000) % 6) : 11,
    fuel: s.fuel,
    battery: {
      external: Number((nominal + Math.sin(at / 600_000 + v.id) * 0.15).toFixed(2)),
      internal: Number((3.95 + Math.sin(v.id) * 0.2).toFixed(2)),
    },
    geoLocation: { sGeo: s.address, locale: 'TH' },
    vehicleStatus: s.status,
    input: [
      v.door
        ? { inputNumber: 1, isEnable: true, inputStatus: s.doorOpen ? 'OPEN' : 'CLOSE', inputName: v.door }
        : { inputNumber: 1, isEnable: false },
      { inputNumber: 2, isEnable: false },
    ],
  };
  return withInfo ? { vehicleInfo: vehicleInfo(v), ...r } : r;
}

// ── the endpoints ───────────────────────────────────────────────────────────

/** GET /vehicles */
export function demoVehicles() {
  const fleet = buildFleet(Date.now());
  const created = '2025-03-01T02:00:00.000Z';
  return {
    status: 200,
    totalRecord: fleet.length,
    data: fleet.map((v) => ({ ...vehicleInfo(v), updatedAt: created, createdAt: created, vehiRegDate: created })),
  };
}

/** GET /realtime/list */
export function demoRealtimeList(at = Date.now()) {
  const fleet = buildFleet(at);
  return { status: 200, totalRecord: fleet.length, data: fleet.map((v) => record(v, at, { withInfo: true })) };
}

function playbackOf(v, startMs, endMs) {
  const data = [];
  const last = v.lastSeenMin != null ? Date.now() - v.lastSeenMin * MIN : endMs;
  for (let t = Math.ceil(startMs / MIN) * MIN; t <= Math.min(endMs, last); t += MIN) {
    data.push(record(v, t, { withInfo: false, exact: true }));
  }
  return { status: 200, totalRecord: data.length, vehicleInfo: vehicleInfo(v), data };
}

/** GET /playback/listByVehicleId — one record per minute, exact timestamps. */
export function demoPlayback(vehicleId, startMs, endMs) {
  const v = buildFleet(Date.now()).find((f) => f.id === Number(vehicleId));
  if (!v) return { status: 200, totalRecord: 0, vehicleInfo: null, data: [] };
  return playbackOf(v, startMs, endMs);
}

/** Every vehicle's records from [startMs] to [endMs] — the geofence input. */
export function demoTracks(startMs, endMs) {
  return buildFleet(Date.now()).map((v) => {
    const pb = playbackOf(v, startMs, endMs);
    return { vehicleInfo: pb.vehicleInfo, data: pb.data };
  });
}

/**
 * What the tracker would have recorded today from the mockup, worked out
 * straight from the demo fleet — no database, no SIAMGPS. The trips page uses
 * this while its plan is the mockup day, so real trucks (live GPS, live
 * TRANSPORT_TRIP rows) never mix into a plan they are not driving.
 *
 * → { visits: Map customerCode → [{ vehicleId, plate, from, to, counted }],
 *     plantTrips: Map plateKey → [{ status, departAt, returnAt }],
 *     parks: Map plateKey → [{ startAt, level }] (open ones only) }
 */
export function demoDay(now = Date.now(), { visitMin = 2, parkAlert1 = 15, parkAlert2 = 30 } = {}) {
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const visits = new Map();
  const plantTrips = new Map();
  const parks = new Map();
  for (const v of buildFleet(now)) {
    if (v.lastSeenMin != null) continue; // the offline spare never moves
    const key = plateKey(v.plate);
    const trips = [];
    for (const s of v.segs) {
      if (s.from > now) break;
      if (s.k === 'drive' && s.a === YARD) {
        trips.push({ status: 'out', departAt: s.from, returnAt: null });
      } else if (s.k === 'drive' && s.b === YARD && s.to <= now && trips.length) {
        Object.assign(trips.at(-1), { status: 'returned', returnAt: s.to });
      } else if (s.k === 'stop' && s.fo) {
        const left = s.to <= now ? s.to : null;
        const list = visits.get(s.fo.locationCode) ?? visits.set(s.fo.locationCode, []).get(s.fo.locationCode);
        list.push({ vehicleId: v.id, plate: v.plate, from: iso(s.from), to: iso(left), counted: left != null && left - s.from >= visitMin * MIN });
      } else if (s.k === 'rest' && s.to > now) {
        const m = (now - s.from) / MIN;
        if (m >= parkAlert1) parks.set(key, [{ startAt: s.from, level: m >= parkAlert2 ? 2 : 1 }]);
      }
    }
    if (trips.length) plantTrips.set(key, trips);
  }
  return { visits, plantTrips, parks };
}

/** The plan day's delivery locations as geofence customers. */
export function demoCustomers() {
  const seen = new Map();
  for (const fos of trucksInPlan().values()) {
    for (const fo of fos) {
      if (seen.has(fo.locationCode)) continue;
      const l = locationOf(fo);
      seen.set(fo.locationCode, { id: l.code, name: l.name, lat: l.lat, lng: l.lng, radiusM: l.radiusM, area: l.area });
    }
  }
  return [...seen.values()];
}
