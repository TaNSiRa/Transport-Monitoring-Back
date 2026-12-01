// LINE Messaging API: push to the transport group.
//
// The channel token is in backend/.env (LINE_CHANNEL_TOKEN); the group id and
// the on/off switches are settings (Settings page). Every message — sent,
// failed, or held back because LINE is switched off — is written to
// TRANSPORT_LINE_LOG, so the office can see what went out and when.

import { config } from '../config.js';
import { query } from '../db/pool.js';
import { getSettings } from '../settings/store.js';

const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const VALIDATE_URL = 'https://api.line.me/v2/bot/message/validate/push';

/** Which setting switches each kind of message. */
const SWITCH = {
  customer_dwell: 'line_alert_customer',
  outside_park_1: 'line_alert_outside',
  outside_park_2: 'line_alert_outside',
  trip_summary: 'line_alert_trip',
  test: null,
};

async function log(kind, { plate, refId, status, error, text }) {
  try {
    const [row] = await query(
      `INSERT INTO dbo.TRANSPORT_LINE_LOG (kind, plate, ref_id, status, error, message)
       OUTPUT INSERTED.id VALUES (@kind, @plate, @ref, @status, @error, @msg)`,
      { kind, plate: plate ?? null, ref: refId ?? null, status, error: error?.slice(0, 1000) ?? null, msg: text ?? null },
    );
    return row?.id ?? null;
  } catch (e) {
    console.error('[line] log failed:', e.message);
    return null;
  }
}

async function post(url, groupId, messages) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.line.token}` },
    body: JSON.stringify({ to: groupId, messages }),
    signal: AbortSignal.timeout(15_000),
  });
  if (r.ok) return null;
  let detail = '';
  try {
    const b = await r.json();
    detail = [b.message, ...(b.details ?? []).map((d) => `${d.property}: ${d.message}`)].filter(Boolean).join(' · ');
  } catch {
    // no body
  }
  return `LINE ตอบ ${r.status}${detail ? ` — ${detail}` : ''}`;
}

/**
 * Sends [message] ({ altText, contents } flex bubble) unless switched off.
 * [force] sends even when LINE is off (the Settings page's test buttons).
 * Returns { status: 'sent'|'failed'|'disabled', error?, logId }.
 */
export async function sendLine(kind, message, { plate, refId, force = false, skip = null } = {}) {
  const s = await getSettings();
  const sw = SWITCH[kind];
  const text = message.altText;
  if (skip) {
    // e.g. an event found while catching up after a restart — too old to send
    const logId = await log(kind, { plate, refId, status: 'skipped', error: skip, text });
    return { status: 'skipped', logId };
  }
  if (!force && (!s.get('line_enabled') || (sw && !s.get(sw)))) {
    const logId = await log(kind, { plate, refId, status: 'disabled', text });
    return { status: 'disabled', logId };
  }
  if (!config.line.token) {
    const error = 'ยังไม่ได้ตั้ง LINE_CHANNEL_TOKEN ใน backend/.env';
    const logId = await log(kind, { plate, refId, status: 'failed', error, text });
    return { status: 'failed', error, logId };
  }
  let error = null;
  try {
    error = await post(PUSH_URL, s.get('line_group_id'), [
      { type: 'flex', altText: text.slice(0, 400), contents: message.contents },
    ]);
  } catch (e) {
    error = `ส่ง LINE ไม่ได้ — ${e.message}`;
  }
  const status = error ? 'failed' : 'sent';
  if (error) console.error(`[line] ${kind} ${plate ?? ''}: ${error}`);
  const logId = await log(kind, { plate, refId, status, error, text });
  return { status, error, logId };
}

/** Asks LINE whether [message] is well-formed, without sending anything. */
export async function validateLine(message) {
  if (!config.line.token) return 'ยังไม่ได้ตั้ง LINE_CHANNEL_TOKEN';
  const s = await getSettings();
  return post(VALIDATE_URL, s.get('line_group_id'), [
    { type: 'flex', altText: message.altText.slice(0, 400), contents: message.contents },
  ]);
}

export async function lineLog({ limit = 100 } = {}) {
  return query(
    `SELECT TOP (@n) id, created_at, kind, plate, ref_id, status, error, message
     FROM dbo.TRANSPORT_LINE_LOG ORDER BY id DESC`,
    { n: Math.min(500, Math.max(1, limit)) },
  );
}
