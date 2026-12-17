// Server-side settings (TRANSPORT_SETTING): alert thresholds, the plant's
// position, LINE on/off … — edited on the Settings page, read by the tracker
// on every tick, so a change takes effect within one poll.

import { query } from '../db/pool.js';
import { SETTINGS, SETTING_BY_KEY, parseValue, toStored } from './defaults.js';
import { checkPolygon } from '../geofence/area.js';

let cache = null; // { at, values: Map }
const CACHE_MS = 10_000;
const listeners = new Set();

function defaults() {
  return new Map(SETTINGS.map((s) => [s.key, s.value]));
}

/** Every setting, typed. Falls back to the defaults if the table is unreachable. */
export async function getSettings({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.values;
  const values = defaults();
  try {
    const rows = await query('SELECT setting_key, setting_value FROM dbo.TRANSPORT_SETTING');
    for (const r of rows) {
      const def = SETTING_BY_KEY.get(r.setting_key);
      if (!def) continue;
      try {
        values.set(def.key, parseValue(def, r.setting_value));
      } catch {
        // a broken value keeps the default
      }
    }
    cache = { at: Date.now(), values };
  } catch (e) {
    if (cache) return cache.values; // last good copy beats the defaults
    throw e;
  }
  return values;
}

/** Plain object of all settings (for the page). */
export async function settingsObject() {
  return Object.fromEntries(await getSettings());
}

/** For the page: definitions + current values. */
export async function describeSettings() {
  const values = await getSettings({ fresh: true });
  return SETTINGS.map((d) => ({
    key: d.key,
    group: d.group,
    type: d.type,
    label: d.label,
    unit: d.unit ?? null,
    min: d.min ?? null,
    max: d.max ?? null,
    default: d.value,
    value: values.get(d.key),
  }));
}

/** Saves { key: value, … } (checked first, all or nothing). */
export async function updateSettings(changes, user) {
  const parsed = [];
  for (const [key, raw] of Object.entries(changes ?? {})) {
    const def = SETTING_BY_KEY.get(key);
    if (!def) throw new RangeError(`ไม่รู้จักค่าตั้ง ${key}`);
    parsed.push([def, parseValue(def, raw)]);
  }
  const current = await getSettings({ fresh: true });
  const next = new Map(current);
  for (const [def, v] of parsed) next.set(def.key, v);
  if (next.get('outside_park_alert2_min') <= next.get('outside_park_alert1_min')) {
    throw new RangeError('เวลาแจ้งเตือนจอดนอกรัศมี ครั้งที่ 2 ต้องมากกว่าครั้งที่ 1');
  }
  // the plant outline must sit around the plant pin (also when the pin moves)
  if (next.get('plant_area')) {
    const area = checkPolygon(next.get('plant_area'), next.get('plant_lat'), next.get('plant_lng'), 'โรงงาน');
    for (const p of parsed) if (p[0].key === 'plant_area') p[1] = area;
  }
  for (const [def, v] of parsed) {
    await query(
      `MERGE dbo.TRANSPORT_SETTING AS t
       USING (SELECT @k AS setting_key) AS s ON t.setting_key = s.setting_key
       WHEN MATCHED THEN UPDATE SET setting_value = @v, updated_at = GETDATE(), updated_by = @u
       WHEN NOT MATCHED THEN INSERT (setting_key, setting_value, updated_by) VALUES (@k, @v, @u);`,
      { k: def.key, v: toStored(def, v), u: user ?? null },
    );
  }
  cache = null;
  const values = await getSettings({ fresh: true });
  for (const fn of listeners) fn(values);
  return values;
}

export function onSettingsChange(fn) {
  listeners.add(fn);
}
