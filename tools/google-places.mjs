// Customer pins from Google Places API (New) Text Search — the same places
// Google Maps shows.
//
//   node tools/google-places.mjs fetch     look up every customer in
//                                          data/customers.json (cached)
//   node tools/google-places.mjs report    how each one matched, no changes
//   node tools/google-places.mjs apply     write the matched pins:
//                                          data/customers.json, the LOCAL
//                                          database (127.0.0.1) and
//                                          database/05_customers_google_pins.sql
//                                          for the server
//
// Key: GOOGLE_MAPS_API_KEY in backend/.env (never printed). Answers are kept
// in data/google-places.json, so a customer is only ever paid for once —
// delete its entry to look it up again.
//
// A Google result is used only when
//   · its name shares the customer's distinctive words (not CO., LTD.,
//     THAILAND, …), and
//   · it lies within MAX_KM of the customer's delivery area (SOI8 route);
// the first result that passes wins (Google ranks by relevance, biased to the
// area). Pins set by hand on the Master page (geo_source 'manual') are never
// touched.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.argv.push('--db=local');
const { config } = await import('../src/config.js');
const { AREAS } = await import('../src/plan/areas.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const MASTER = path.resolve(here, '../data/customers.json');
const CACHE = path.resolve(here, '../data/google-places.json');
const SQL_OUT = path.resolve(here, '../database/05_customers_google_pins.sql');
const MAX_KM = 60;
const BIAS_M = 50_000; // Places API maximum
const PLANT = [13.5443, 100.6661];

const mode = process.argv[2];
if (!['fetch', 'report', 'apply', 'excel'].includes(mode)) {
  console.error('usage: node tools/google-places.mjs fetch|report|apply|excel [out.xlsx]');
  process.exit(1);
}

const doc = JSON.parse(fs.readFileSync(MASTER, 'utf8'));
const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};

const rad = (d) => (d * Math.PI) / 180;
const km = (a, b) => {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

/** Where the customer should be, roughly: its SOI8 area, else its current pin. */
const areaOf = (c) => AREAS[c.route] ?? (c.lat != null ? [c.lat, c.lng] : null);

// ── fetch ──────────────────────────────────────────────────────────────────
async function search(c) {
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  if (!key) throw new Error('GOOGLE_MAPS_API_KEY is not set in backend/.env');
  const near = areaOf(c);
  const body = {
    textQuery: c.name,
    regionCode: 'TH',
    languageCode: 'en',
    maxResultCount: 5,
    ...(near && { locationBias: { circle: { center: { latitude: near[0], longitude: near[1] }, radius: BIAS_M } } }),
  };
  const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location,places.types',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${j.error?.message ?? 'error'}`);
  return (j.places ?? []).map((p) => ({
    id: p.id,
    name: p.displayName?.text ?? '',
    address: p.formattedAddress ?? '',
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    types: p.types ?? [],
  }));
}

if (mode === 'fetch') {
  const todo = doc.customers.filter((c) => !(c.code in cache));
  console.log(`${doc.customers.length} customers, ${todo.length} to look up`);
  let done = 0;
  let failed = 0;
  const save = () => fs.writeFileSync(CACHE, JSON.stringify(cache, null, 1));
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (c) => {
        try {
          cache[c.code] = { query: c.name, at: new Date().toISOString(), results: await search(c) };
          done++;
        } catch (e) {
          failed++;
          console.error(`  ${c.code} ${c.name}: ${e.message}`);
        }
      }),
    );
    if (i % 50 === 0) {
      save();
      console.log(`  ${done + failed}/${todo.length}`);
    }
  }
  save();
  console.log(`done: ${done} looked up, ${failed} failed (run fetch again to retry those)`);
  process.exit(0);
}

// ── match ──────────────────────────────────────────────────────────────────
const NOISE = new Set([
  'CO', 'LTD', 'LIMITED', 'COMPANY', 'PUBLIC', 'PCL', 'CORPORATION', 'CORP', 'INC',
  'THAILAND', 'THAI', 'THE', 'AND', 'OF', 'BRANCH', 'FACTORY', 'PLANT', 'FAC',
]);
const words = (s) =>
  String(s)
    .toUpperCase()
    .replace(/[^A-Z0-9ก-๙]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 2 && !NOISE.has(w));

/** Upper-case letters and digits only: "Fara Tech" → FARATECH, "Y.M.P." → YMP. */
const compact = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, '');
const BANGKOK = /krung thep|bangkok|กรุงเทพ/i;
/** Google's own top answer in Thai script only: trusted this close to the area. */
const THAI_NAME_KM = 30;
/** A Bangkok address this far from a customer's area is a head office, not the plant. */
const HQ_KM = 15;

/**
 * → { status, place?, km?, score? }
 *   ok      name matches, in the area
 *   likely  Google's top answer, name in Thai script only (cannot be
 *           compared), within THAI_NAME_KM of the area
 *   far     name matches but too far (or a Bangkok head office)
 *   nomatch nothing with the customer's name
 *   none    not looked up yet
 */
function match(c) {
  const results = cache[c.code]?.results;
  if (!results) return { status: 'none' };
  if (!results.length) return { status: 'nomatch' };
  // Initials count as one word: Y.K.K. → YKK, V.C.S. → VCS.
  const mine = words(c.name.replace(/\b([A-Z])\.(?=[A-Z]\.)/gi, '$1').replace(/\b([A-Z]{2,})\.(?=\s|\(|$)/gi, '$1'));
  const area = areaOf(c);
  const distance = (p) => (area ? km(area, [p.lat, p.lng]) : 0);
  // The customer's first distinctive word (TOYOTA, DENSO, …) — or the first
  // two run together when the first is short (CH AUTO → CHAUTO).
  const key = mine[0]?.length >= 3 ? mine[0] : (mine[0] ?? '') + (mine[1] ?? '');
  let far = null;
  for (const [i, p] of results.entries()) {
    if (p.lat == null) continue;
    const latin = compact(p.name);
    const d = distance(p);
    if (!latin.replace(/\d/g, '')) {
      if (i === 0 && d <= THAI_NAME_KM) return { status: 'likely', place: p, km: d, score: 0 };
      continue;
    }
    const score = mine.length ? mine.filter((w) => latin.includes(w)).length / mine.length : 0;
    if (!key || !latin.includes(key)) continue;
    // Brand word matches but the rest of a long name does not (VALEO COMFORT
    // AND DRIVING … → "Valeo CDA"): only Google's top answer, close by.
    if (score < 0.34) {
      if (i === 0 && key.length >= 4 && d <= THAI_NAME_KM) return { status: 'likely', place: p, km: d, score };
      continue;
    }
    const hq = BANGKOK.test(p.address) && d > HQ_KM;
    if (d <= MAX_KM && !hq) return { status: 'ok', place: p, km: d, score };
    far ??= { status: 'far', place: p, km: d, score };
  }
  return far ?? { status: 'nomatch', place: results[0] };
}

const results = doc.customers.map((c) => ({ c, m: match(c) }));
const tally = {};
for (const { m } of results) tally[m.status] = (tally[m.status] ?? 0) + 1;

if (mode === 'report') {
  console.log(JSON.stringify(tally));
  for (const st of ['far', 'nomatch', 'none']) {
    const list = results.filter((r) => r.m.status === st);
    if (!list.length) continue;
    console.log(`\n── ${st} (${list.length}) ──`);
    for (const { c, m } of list.slice(0, 40)) {
      console.log(`  ${c.code} ${c.name} [${c.route}] → ${m.place ? `${m.place.name} · ${Math.round(m.km ?? -1)} km · ${m.place.address}` : '-'}`);
    }
  }
  console.log(`\n── likely (Thai-script name, top answer in the area) ──`);
  for (const { c, m } of results.filter((r) => r.m.status === 'likely').slice(0, 40)) {
    console.log(`  ${c.code} ${c.name} [${c.route}] → ${m.place.name} · ${Math.round(m.km)} km`);
  }
  const ok = results.filter((r) => ['ok', 'likely'].includes(r.m.status));
  const moved = ok.filter(({ c, m }) => c.lat == null || km([c.lat, c.lng], [m.place.lat, m.place.lng]) > 1);
  console.log(`\nok: ${ok.length}, of which ${moved.length} move more than 1 km from the current pin`);
  for (const { c, m } of ok.slice(0, 15)) {
    console.log(`  ${c.code} ${c.name} → ${m.place.name} (${m.score.toFixed(2)})`);
  }
  process.exit(0);
}

// ── excel: a review list for the office ────────────────────────────────────
if (mode === 'excel') {
  const { default: ExcelJS } = await import('exceljs');
  const out = path.resolve(process.argv.slice(3).find((a) => a.endsWith('.xlsx')) ?? path.resolve(here, '../../ตรวจหมุดลูกค้า.xlsx'));
  const FONT = 'Arial';
  const STATUS = {
    far: { group: 'ต้องแก้', why: 'Google เจอชื่อนี้ แต่ไกลจากพื้นที่ลูกค้า (มักเป็นสำนักงานใหญ่) — ยังใช้หมุดเดิมโดยประมาณ', fill: 'FFFDE2E1' },
    nomatch: { group: 'ต้องแก้', why: 'Google หาไม่เจอ หรือได้บริษัทอื่น — ยังใช้หมุดเดิมโดยประมาณ', fill: 'FFFDE2E1' },
    none: { group: 'ต้องแก้', why: 'ยังไม่ได้ค้นใน Google — ใช้หมุดเดิมโดยประมาณ', fill: 'FFFDE2E1' },
    likely: { group: 'ควรตรวจ', why: 'ใช้หมุด Google แล้ว แต่ชื่อเทียบได้ไม่เต็มที่ (Google ตอบเป็นภาษาไทย หรือตรงแค่ชื่อแบรนด์)', fill: 'FFFEF3C7' },
    ok: { group: 'ใช้ได้', why: 'ชื่อตรงและอยู่ในพื้นที่ลูกค้า — ใช้หมุด Google', fill: 'FFDCFCE7' },
  };
  const GROUP_ORDER = { 'ต้องแก้': 0, 'ควรตรวจ': 1, 'ใช้ได้': 2 };
  const SOURCE = { google: 'Google Maps', area: 'โดยประมาณ', osm: 'OpenStreetMap', manual: 'แก้แล้ว (manual)', none: 'ไม่มีตำแหน่ง' };
  const gmaps = (q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

  const rows = results
    .map(({ c, m }) => {
      // A pin moved by hand wins over whatever Google said.
      const st = c.geoSource === 'manual' ? null : STATUS[m.status];
      return { c, m, st: st ?? { group: 'ใช้ได้', why: 'office กำหนดตำแหน่งเองแล้ว', fill: 'FFDBEAFE' } };
    })
    .sort((a, b) => GROUP_ORDER[a.st.group] - GROUP_ORDER[b.st.group] || (b.c.fos ?? 0) - (a.c.fos ?? 0));

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Transport Monitoring';
  const sum = wb.addWorksheet('สรุป');
  const list = wb.addWorksheet('ลูกค้าทั้งหมด', { views: [{ state: 'frozen', ySplit: 1, xSplit: 3 }] });

  const cols = [
    ['ผลตรวจ', 10], ['รหัสลูกค้า', 12], ['ชื่อลูกค้า', 46], ['พื้นที่ (route)', 18], ['FO ใน 1 ปี', 10],
    ['หมุดที่ใช้อยู่', 16], ['เหตุผล', 52], ['ละติจูด', 11], ['ลองจิจูด', 11],
    ['ชื่อที่ Google เจอ', 44], ['ที่อยู่ที่ Google เจอ', 60], ['ห่างจากพื้นที่ (กม.)', 12],
    ['ดูหมุดปัจจุบัน', 16], ['ค้นชื่อใน Google Maps', 18], ['ผลการตรวจ / ตำแหน่งที่ถูกต้อง (กรอก)', 40],
  ];
  list.columns = cols.map(([header, width]) => ({ header, width }));
  const head = list.getRow(1);
  head.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  head.alignment = { vertical: 'middle', wrapText: true };
  head.height = 32;

  for (const { c, m, st } of rows) {
    const p = m.place;
    const r = list.addRow([
      st.group, c.code, c.name, c.route ?? '', c.fos ?? 0,
      SOURCE[c.geoSource] ?? c.geoSource, st.why,
      c.lat ?? null, c.lng ?? null,
      p?.name ?? '', p?.address ?? '', m.km == null ? null : Math.round(m.km * 10) / 10,
      c.lat == null ? '' : { text: 'เปิดแผนที่', hyperlink: gmaps(`${c.lat},${c.lng}`) },
      { text: 'ค้นชื่อ', hyperlink: gmaps(c.name) },
      '',
    ]);
    r.font = { name: FONT, size: 10 };
    r.alignment = { vertical: 'top', wrapText: true };
    r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } };
    r.getCell(1).font = { name: FONT, size: 10, bold: true };
    for (const k of [13, 14]) r.getCell(k).font = { name: FONT, size: 10, color: { argb: 'FF2563EB' }, underline: true };
    r.getCell(8).numFmt = '0.000000';
    r.getCell(9).numFmt = '0.000000';
    r.getCell(12).numFmt = '0.0';
    r.getCell(15).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
  }
  const last = rows.length + 1;
  list.autoFilter = { from: 'A1', to: { row: last, column: cols.length } };

  // สรุป — counts are formulas over the list, so they follow any edits.
  sum.columns = [{ width: 16 }, { width: 12 }, { width: 70 }];
  const title = sum.getCell('A1');
  title.value = 'ตรวจหมุดลูกค้า — หมุดจาก Google Maps';
  title.font = { name: FONT, size: 14, bold: true };
  sum.getCell('A2').value = `สร้างเมื่อ ${new Date().toISOString().slice(0, 10)} จาก backend/tools/google-places.mjs · ลูกค้า ${rows.length} ราย (1 แถวต่อ cust_no ใน SOI8)`;
  sum.getCell('A2').font = { name: FONT, size: 10, color: { argb: 'FF64748B' } };
  const sh = sum.getRow(4);
  sh.values = ['ผลตรวจ', 'จำนวน', 'ต้องทำอะไร'];
  sh.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' } };
  sh.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  const todo = {
    'ต้องแก้': ['FFFDE2E1', 'หมุดยังเป็นตำแหน่งโดยประมาณ — กด "ค้นชื่อ" หาโรงงานจริง แล้วย้ายหมุดในหน้าลูกค้าของระบบ (เรียงตามจำนวน FO มากไปน้อย)'],
    'ควรตรวจ': ['FFFEF3C7', 'ใช้หมุด Google แล้ว — กด "เปิดแผนที่" ดูว่าเป็นโรงงานถูกแห่งไหม ถ้าไม่ใช่ให้ย้ายหมุด'],
    'ใช้ได้': ['FFDCFCE7', 'ชื่อตรงและอยู่ในพื้นที่ลูกค้า — ไม่ต้องทำอะไร (สุ่มตรวจได้)'],
  };
  const groups = Object.keys(todo);
  const counts = Object.fromEntries(groups.map((g) => [g, rows.filter((x) => x.st.group === g).length]));
  groups.forEach((g, i) => {
    const r = sum.getRow(5 + i);
    r.values = [g, { formula: `COUNTIF('ลูกค้าทั้งหมด'!$A$2:$A$${last},A${5 + i})`, result: counts[g] }, todo[g][1]];
    r.font = { name: FONT, size: 11 };
    r.alignment = { vertical: 'top', wrapText: true };
    r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: todo[g][0] } };
    r.getCell(1).font = { name: FONT, size: 11, bold: true };
  });
  const tot = sum.getRow(8);
  tot.values = ['รวม', { formula: 'SUM(B5:B7)', result: rows.length }, ''];
  tot.font = { name: FONT, size: 11, bold: true };

  const note = [
    'วิธีใช้',
    '1. แท็บ "ลูกค้าทั้งหมด" เรียง ต้องแก้ → ควรตรวจ → ใช้ได้ และในแต่ละกลุ่มเรียงตามจำนวน FO (ลูกค้าที่ส่งบ่อยอยู่บน)',
    '2. "เปิดแผนที่" = ดูหมุดที่ระบบใช้อยู่ตอนนี้ใน Google Maps · "ค้นชื่อ" = ค้นชื่อลูกค้าใน Google Maps',
    '3. ถ้าหมุดผิด ให้ย้ายหมุดในหน้า "ลูกค้า" ของ Transport Monitoring — หมุดจะเป็น "แก้แล้ว" และระบบจะไม่เขียนทับอีก',
    '4. ช่องสีเหลือง (คอลัมน์สุดท้าย) ไว้จดผลการตรวจ เช่น "ถูกแล้ว" หรือพิกัดที่ถูกต้อง',
    'หมุดจาก Google Places API เก็บใช้ได้ไม่เกิน 30 วันตามเงื่อนไขของ Google (ดึงเมื่อ 2 ธ.ค. 2026) — หมุดที่ office ยืนยันเองจะแทนที่ต่อไป',
  ];
  note.forEach((t, i) => {
    const cell = sum.getCell(`A${10 + i}`);
    cell.value = t;
    cell.font = { name: FONT, size: 10, bold: i === 0 };
    sum.mergeCells(`A${10 + i}:C${10 + i}`);
  });

  await wb.xlsx.writeFile(out);
  console.log(`wrote ${out}`, JSON.stringify(counts));
  process.exit(0);
}

// ── apply ──────────────────────────────────────────────────────────────────
const OSRM = process.env.OSRM_BASE || 'https://router.project-osrm.org';
async function roadFromPlant(list) {
  for (let i = 0; i < list.length; i += 80) {
    const chunk = list.slice(i, i + 80);
    const coords = [PLANT, ...chunk.map((x) => [x.lat, x.lng])].map(([la, ln]) => `${ln},${la}`).join(';');
    let body = null;
    try {
      const r = await fetch(`${OSRM}/table/v1/driving/${coords}?sources=0&annotations=distance,duration`, {
        headers: { 'user-agent': 'transport-monitoring-setup/1.0' },
        signal: AbortSignal.timeout(60_000),
      });
      body = await r.json();
    } catch {
      // straight line below
    }
    chunk.forEach((x, k) => {
      const d = body?.distances?.[0]?.[k + 1];
      const t = body?.durations?.[0]?.[k + 1];
      if (body?.code === 'Ok' && d != null) {
        Object.assign(x, { distanceKm: Math.round(d / 10) / 100, durationMin: Math.round(t / 60), distanceSource: 'road' });
      } else {
        const s = Math.round(km(PLANT, [x.lat, x.lng]) * 1.3 * 100) / 100;
        Object.assign(x, { distanceKm: s, durationMin: Math.round((s / 48) * 60), distanceSource: 'straight' });
      }
    });
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const pins = results
  .filter(({ m }) => ['ok', 'likely'].includes(m.status))
  .map(({ c, m }) => ({
    code: c.code,
    lat: Number(m.place.lat.toFixed(6)),
    lng: Number(m.place.lng.toFixed(6)),
    placeName: `${m.place.name} · ${m.place.address}`.slice(0, 500),
  }));
await roadFromPlant(pins);

// customers.json
const byCode = new Map(pins.map((p) => [p.code, p]));
let fileChanged = 0;
for (const c of doc.customers) {
  const p = byCode.get(c.code);
  if (!p || c.geoSource === 'manual') continue;
  Object.assign(c, {
    lat: p.lat, lng: p.lng, geoSource: 'google', osmName: p.placeName,
    distanceKm: p.distanceKm, durationMin: p.durationMin, distanceSource: p.distanceSource,
  });
  fileChanged++;
}
fs.writeFileSync(MASTER, JSON.stringify(doc, null, 1));

// SQL (server) — same guard as the local update: never a manual pin.
const q = (v) => (v == null || v === '' ? 'NULL' : `N'${String(v).replace(/'/g, "''")}'`);
const n = (v) => (v == null || !Number.isFinite(Number(v)) ? 'NULL' : String(Number(v)));
const L = [`/* ============================================================================
   Transport Monitoring — customer pins from Google Places (Google Maps)
   ---------------------------------------------------------------------------
   Generated by backend/tools/google-places.mjs apply. Moves ${pins.length} customers to
   the place Google Maps finds for their name (within ${MAX_KM} km of their SOI8
   area) and sets geo_source = 'google'. Pins set by hand (geo_source =
   'manual') are left alone. Safe to run more than once. Run after 04.
   ============================================================================ */

USE [ScadaReport];
GO
SET NOCOUNT ON;
GO
`];
pins.forEach((p, i) => {
  L.push(
    `UPDATE dbo.TRANSPORT_MASTER_CUSTOMER SET lat = ${n(p.lat)}, lng = ${n(p.lng)}, geo_source = N'google', osm_name = ${q(p.placeName)}, ` +
      `distance_km = ${n(p.distanceKm)}, duration_min = ${n(p.durationMin)}, distance_source = ${q(p.distanceSource)} ` +
      `WHERE code = ${q(p.code)} AND geo_source <> N'manual';`,
  );
  if (i % 100 === 99) L.push('GO');
});
L.push('GO', '');
L.push(`DECLARE @g INT = (SELECT COUNT(*) FROM dbo.TRANSPORT_MASTER_CUSTOMER WHERE geo_source = N'google');`);
L.push(`PRINT N'ลูกค้าที่ใช้หมุดจาก Google ' + CAST(@g AS NVARCHAR(10)) + N' ราย';`);
L.push('GO', '');
fs.writeFileSync(SQL_OUT, '﻿' + L.join('\r\n'), 'utf8');

// Local database (127.0.0.1 only).
const { default: sql } = await import('mssql');
if (!['127.0.0.1', 'localhost', '.'].includes(config.db.server)) {
  console.error(`DB_LOCAL_HOST is ${config.db.server} — not updating it; run the SQL file instead.`);
} else {
  const pool = await new sql.ConnectionPool({
    server: config.db.server, port: config.db.port, user: config.db.user, password: config.db.password,
    database: config.db.database, options: { encrypt: false, trustServerCertificate: true },
  }).connect();
  const text = fs.readFileSync(SQL_OUT, 'utf8').replace(/^﻿/, '');
  for (const b of text.split(/^\s*GO\s*$/im).map((s) => s.trim()).filter(Boolean)) {
    if (/^USE\b/i.test(b)) continue;
    await pool.request().batch(b);
  }
  const [r] = (await pool.request().query(
    "SELECT SUM(CASE WHEN geo_source = 'google' THEN 1 ELSE 0 END) g, COUNT(*) n FROM dbo.TRANSPORT_MASTER_CUSTOMER",
  )).recordset;
  await pool.close();
  console.log(`local DB: ${r.g}/${r.n} customers on a Google pin`);
}
console.log(`customers.json: ${fileChanged} moved · ${path.relative(process.cwd(), SQL_OUT)} written (${pins.length} pins)`, JSON.stringify(tally));
