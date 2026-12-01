// Login with the SOI8 users: the same user/password as the SOI8 Delivery
// Final Inspection system, read from [ScadaReport].[dbo].[SOI8_Operator_Name]
// (StrBarcode = user, Password, StrOper = name, Permission 9 = admin) —
// exactly the check SOI8's own /P00_login_page/login does, but parameterised.
// That table is only ever read here.
//
// A successful login gets a signed token (HMAC-SHA256 with AUTH_SECRET) that
// lasts AUTH_TOKEN_DAYS, so a wall TV stays signed in.

import crypto from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db/pool.js';

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', config.auth.secret).update(data).digest('base64url');

export function issueToken(user) {
  const payload = b64(
    JSON.stringify({
      id: user.id,
      user: user.username,
      name: user.name,
      lv: user.level,
      exp: Date.now() + config.auth.tokenDays * 86_400_000,
    }),
  );
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, mac] = token.split('.');
  const expected = sign(payload);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

// ── brute-force guard: 8 tries per user+IP per 5 minutes ──
const attempts = new Map();
const WINDOW_MS = 5 * 60_000;
const MAX_TRIES = 8;

function tooMany(key) {
  const now = Date.now();
  const list = (attempts.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  attempts.set(key, list);
  return list.length >= MAX_TRIES;
}
const noteFail = (key) => attempts.set(key, [...(attempts.get(key) ?? []), Date.now()]);

/** { ok, token, user } or { ok:false, status, message }. */
export async function login(username, password, ip) {
  const u = String(username ?? '').trim();
  const p = String(password ?? '');
  if (!u || !p) return { ok: false, status: 400, message: 'กรุณาใส่ชื่อผู้ใช้และรหัสผ่าน' };
  const key = `${u.toLowerCase()}|${ip}`;
  if (tooMany(key)) return { ok: false, status: 429, message: 'ลองผิดหลายครั้งเกินไป กรุณารอ 5 นาทีแล้วลองใหม่' };

  if (config.auth.source === 'soi8') return loginViaSoi8(u, p, key);

  let row;
  try {
    [row] = await query(
      `SELECT TOP 1 ID, StrBarcode, StrOper, Password, Dept, Role, Permission
       FROM [ScadaReport].[dbo].[SOI8_Operator_Name] WHERE StrBarcode = @u`,
      { u },
    );
  } catch (e) {
    console.error('[auth]', e.message);
    return { ok: false, status: 503, message: 'ต่อฐานข้อมูลผู้ใช้ไม่ได้ ลองใหม่อีกครั้ง ถ้ายังไม่ได้ให้แจ้งผู้ดูแลระบบ' };
  }
  if (!row || String(row.Password ?? '') !== p) {
    noteFail(key);
    // Same words either way: do not tell a stranger which user names exist.
    return { ok: false, status: 401, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  attempts.delete(key);
  const user = {
    id: row.ID,
    username: row.StrBarcode,
    name: row.StrOper || row.StrBarcode,
    dept: row.Dept || '',
    role: row.Role || '',
    level: Number(row.Permission || 1),
  };
  return { ok: true, token: issueToken(user), user: { ...user, isAdmin: user.level === 9 } };
}

// ── --auth=soi8: ask SOI8's own login endpoint instead of the database ──────
// For testing with the real users on 172.23.10.39 from a machine that has no
// credentials for it. SOI8's /P00_login_page/login only SELECTs from
// SOI8_Operator_Name, but it builds its SQL by string (WHERE StrBarcode LIKE
// '<input>'), so only plain user names are ever forwarded — no quotes, no
// LIKE wildcards.
const SAFE_USER = /^[A-Za-z0-9.@-]{1,50}$/;

async function loginViaSoi8(u, p, key) {
  if (!SAFE_USER.test(u)) {
    noteFail(key);
    return { ok: false, status: 401, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  let out;
  try {
    const r = await fetch(`${config.soi8.base}/P00_login_page/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ UserName: u, Password: p }),
      signal: AbortSignal.timeout(config.soi8.timeoutMs),
    });
    if (!r.ok) throw new Error(`SOI8 login HTTP ${r.status}`);
    out = await r.json();
  } catch (e) {
    console.error('[auth soi8]', e.message);
    return { ok: false, status: 503, message: 'ต่อระบบ SOI8 ไม่ได้ ลองใหม่อีกครั้ง' };
  }
  // SOI8 answers "PASSWORD INCORRECT", or "ERROR" for an unknown user.
  if (out?.return !== 'OK') {
    noteFail(key);
    return { ok: false, status: 401, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  attempts.delete(key);
  const user = {
    id: out.Id,
    username: u,
    name: out.Name || u,
    dept: out.Dept || '',
    role: out.Role || '',
    level: Number(out.LV || 1),
  };
  return { ok: true, token: issueToken(user), user: { ...user, isAdmin: user.level === 9 } };
}

/** Express middleware: needs a valid token (header, or ?token= for downloads). */
export function requireAuth(req, res, next) {
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const p = verifyToken(token);
  if (!p) return res.status(401).json({ error: 'UNAUTHORIZED', message: 'กรุณาเข้าสู่ระบบใหม่' });
  req.user = p;
  next();
}

/** Who did it, for updated_by columns. */
export const whoOf = (req) => (req.user ? `${req.user.user} ${req.user.name}`.slice(0, 100) : null);
