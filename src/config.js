// Every setting the backend reads, and the only place it reads them.
//
// Values come from backend/.env (next to package.json), loaded here by path —
// so it is found no matter which folder the process was started from or how
// (npm start, node src/Transport-Back.js, pm2, a Windows service …). Variables
// already set in the real environment win over the file.
//
// There are no defaults in code: a missing key stops the server at start-up
// with the list of what to add, instead of quietly running on some other
// machine's address. .env is not in git — each machine keeps its own.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENV_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env');

const envFileFound = fs.existsSync(ENV_FILE);
if (envFileFound) loadEnvFile(ENV_FILE);

/** Node's own loader where it exists (20.12+), a plain KEY=value reader otherwise. */
function loadEnvFile(file) {
  if (typeof process.loadEnvFile === 'function') return process.loadEnvFile(file);
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    const eq = line.indexOf('=');
    if (!line || line.startsWith('#') || eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const problems = [];

function str(key, { allowEmpty = false } = {}) {
  const value = process.env[key]?.trim();
  if (value === undefined || (!allowEmpty && value === '')) {
    problems.push(`${key} ไม่ได้ตั้งค่า`);
    return '';
  }
  return value;
}

function num(key) {
  const raw = str(key);
  if (raw === '') return NaN;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) problems.push(`${key}=${raw} ต้องเป็นตัวเลข`);
  return value;
}

function oneOf(key, choices) {
  const value = str(key);
  if (value !== '' && !choices.includes(value)) {
    problems.push(`${key}=${value} ต้องเป็น ${choices.join(' | ')}`);
  }
  return value;
}

// Which SQL Server: `npm run dev` passes --db=local (127.0.0.1, for testing),
// `npm start` passes --db=server (172.23.10.39, production). DB_TARGET in the
// environment works too. Only the chosen target's keys are required.
const dbArg = process.argv.find((a) => a.startsWith('--db='))?.slice(5);
const DB_TARGET = (dbArg ?? process.env.DB_TARGET ?? '').trim().toLowerCase();
if (!['local', 'server'].includes(DB_TARGET)) {
  problems.push('ไม่ได้เลือกฐานข้อมูล — รันด้วย npm run dev (local) / npm start (server) หรือตั้ง DB_TARGET=local|server');
}
const dbPrefix = DB_TARGET === 'server' ? 'DB_SERVER_' : 'DB_LOCAL_';

// Where login checks user/password: `db` = SOI8_Operator_Name in the database
// above (normal), `soi8` = SOI8's own login endpoint (test the real users of
// 172.23.10.39 while the TRANSPORT_* tables stay on 127.0.0.1:
// `npm run dev:real`).
const authArg = process.argv.find((a) => a.startsWith('--auth='))?.slice(7);
const AUTH_SOURCE = (authArg ?? process.env.AUTH_SOURCE ?? 'db').trim().toLowerCase();
if (!['db', 'soi8'].includes(AUTH_SOURCE)) problems.push(`--auth=${AUTH_SOURCE} ต้องเป็น db | soi8`);

export const config = {
  port: num('PORT'),
  db: {
    target: DB_TARGET,
    server: str(`${dbPrefix}HOST`),
    port: num(`${dbPrefix}PORT`),
    database: str(`${dbPrefix}DATABASE`),
    user: str(`${dbPrefix}USER`),
    password: str(`${dbPrefix}PASSWORD`),
  },
  auth: {
    // Signs the login tokens. Any long random string; changing it signs
    // everybody out.
    secret: str('AUTH_SECRET'),
    source: AUTH_SOURCE,
    tokenDays: num('AUTH_TOKEN_DAYS'),
  },
  line: {
    // Messaging API channel access token. The group id is a setting (page).
    token: str('LINE_CHANNEL_TOKEN', { allowEmpty: true }),
  },
  // Road distance service for new customers' distance from the plant.
  osrmBase: str('OSRM_BASE'),
  soi8: {
    base: str('SOI8_API_BASE'),
    timeoutMs: num('SOI8_TIMEOUT_MS'),
    cacheMs: num('SOI8_CACHE_MS'),
  },
  siamgps: {
    base: str('SIAMGPS_BASE'),
    // Empty is allowed: auto mode then serves the mockup.
    token: str('SIAMGPS_TOKEN', { allowEmpty: true }),
    mode: oneOf('SIAMGPS_MODE', ['auto', 'live', 'demo']),
    timeoutMs: num('SIAMGPS_TIMEOUT_MS'),
    realtimeCacheMs: num('SIAMGPS_REALTIME_CACHE_MS'),
  },
  geofence: {
    dwellMin: num('GEOFENCE_DWELL_MIN'),
    cacheMs: num('GEOFENCE_CACHE_MS'),
  },
};

if (problems.length) {
  const where = envFileFound ? ENV_FILE : `${ENV_FILE} (ไม่พบไฟล์ — สร้างใหม่ตามรายการด้านล่าง)`;
  console.error(`\n  ตั้งค่า backend ไม่ครบ — แก้ใน ${where}\n`);
  for (const p of problems) console.error(`   • ${p}`);
  console.error('');
  process.exit(1);
}
