// Every server-side setting: its default, its limits, and what it means.
// Stored in [ScadaReport].[dbo].[TRANSPORT_SETTING] and edited from the
// Settings page. Shared by the backend and tools/build-seed-sql.mjs.

export const SETTINGS = [
  // ── the plant (trips start and end here) ──
  { key: 'plant_name', group: 'plant', type: 'text', value: 'ไทยปาร์คเกอร์ไรซิ่ง (โรงงานเคมี บางปู)', label: 'ชื่อโรงงาน (จุดออก-กลับของรถ)' },
  { key: 'plant_lat', group: 'plant', type: 'number', value: 13.5443, min: 5, max: 21, label: 'ละติจูดโรงงาน' },
  { key: 'plant_lng', group: 'plant', type: 'number', value: 100.6661, min: 97, max: 106, label: 'ลองจิจูดโรงงาน' },
  { key: 'plant_radius_m', group: 'plant', type: 'int', value: 500, min: 50, max: 3000, unit: 'ม.', label: 'รัศมีโรงงาน (เข้าวงนี้ = กลับถึงโรงงาน)' },
  // The plant's outline drawn on the Master page ([[lat, lng], …]); replaces
  // the radius when set. Group 'map': edited on the map, not on the Settings page.
  { key: 'plant_area', group: 'map', type: 'polygon', value: null, label: 'พื้นที่โรงงาน (วาดบนแผนที่)' },

  // ── alerts ──
  { key: 'customer_dwell_alert_min', group: 'alert', type: 'int', value: 30, min: 1, max: 600, unit: 'นาที', label: 'แจ้งเตือนเมื่ออยู่ในรัศมีลูกค้าเกิน' },
  { key: 'outside_park_alert1_min', group: 'alert', type: 'int', value: 15, min: 1, max: 600, unit: 'นาที', label: 'จอดนอกรัศมีลูกค้า — แจ้งเตือนครั้งที่ 1 เมื่อเกิน' },
  { key: 'outside_park_alert2_min', group: 'alert', type: 'int', value: 30, min: 1, max: 600, unit: 'นาที', label: 'จอดนอกรัศมีลูกค้า — แจ้งเตือนครั้งที่ 2 เมื่อเกิน' },

  // ── how movement is read ──
  { key: 'stopped_speed_kmh', group: 'rule', type: 'int', value: 5, min: 0, max: 30, unit: 'กม./ชม.', label: 'ความเร็วต่ำกว่านี้ถือว่าจอด' },
  { key: 'park_move_m', group: 'rule', type: 'int', value: 150, min: 20, max: 2000, unit: 'ม.', label: 'ขยับเกินระยะนี้ถือว่าออกจากจุดจอด' },
  { key: 'visit_min_minutes', group: 'rule', type: 'int', value: 5, min: 0, max: 120, unit: 'นาที', label: 'อยู่ในรัศมีลูกค้าอย่างน้อยเท่านี้ถึงนับว่าส่งของ (กันรถวิ่งผ่าน)' },
  { key: 'trip_min_minutes', group: 'rule', type: 'int', value: 15, min: 0, max: 600, unit: 'นาที', label: 'ออกจากโรงงานนานอย่างน้อยเท่านี้ถึงนับเป็น 1 เที่ยว' },
  { key: 'default_radius_m', group: 'rule', type: 'int', value: 300, min: 50, max: 3000, unit: 'ม.', label: 'รัศมีเริ่มต้นของลูกค้าใหม่' },
  { key: 'tracker_poll_sec', group: 'rule', type: 'int', value: 60, min: 15, max: 600, unit: 'วินาที', label: 'อ่านตำแหน่งรถทุก' },
  { key: 'alert_max_age_min', group: 'rule', type: 'int', value: 15, min: 1, max: 240, unit: 'นาที', label: 'ไม่ส่งแจ้งเตือนย้อนหลังที่เก่ากว่านี้ (ตอนเปิดระบบใหม่)' },

  // ── LINE ──
  { key: 'line_enabled', group: 'line', type: 'bool', value: false, label: 'ส่งแจ้งเตือนเข้า LINE จริง' },
  { key: 'line_group_id', group: 'line', type: 'text', value: 'Cd6a13ec5ca0f9f67ae9f43d1c57e1787', label: 'LINE Group ID' },
  { key: 'line_alert_customer', group: 'line', type: 'bool', value: true, label: 'ส่ง: อยู่ที่ลูกค้าเกินเวลา' },
  { key: 'line_alert_outside', group: 'line', type: 'bool', value: true, label: 'ส่ง: จอดนอกรัศมีลูกค้าเกินเวลา' },
  { key: 'line_alert_trip', group: 'line', type: 'bool', value: true, label: 'ส่ง: สรุปเที่ยวเมื่อกลับถึงโรงงาน' },

];

export const SETTING_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

/** Text form as stored in TRANSPORT_SETTING.setting_value. */
export function toStored(def, value) {
  if (def.type === 'bool') return value ? '1' : '0';
  if (def.type === 'polygon') return value ? JSON.stringify(value) : '';
  return String(value);
}

/** Parsed and checked; throws RangeError with a message for the page. */
export function parseValue(def, raw) {
  if (def.type === 'bool') return raw === true || raw === 1 || raw === '1' || raw === 'true';
  if (def.type === 'polygon') {
    // corners are checked against the plant pin in settings/store.js
    const v = typeof raw === 'string' ? (raw.trim() ? JSON.parse(raw) : null) : raw;
    if (v == null || (Array.isArray(v) && v.length === 0)) return null;
    if (!Array.isArray(v) || v.length < 3) throw new RangeError(`${def.label} ต้องมีอย่างน้อย 3 มุม`);
    return v;
  }
  if (def.type === 'text') {
    const s = String(raw ?? '').trim();
    if (!s) throw new RangeError(`${def.label} ต้องไม่ว่าง`);
    return s.slice(0, 500);
  }
  const n = Number(raw);
  if (raw === '' || raw == null || !Number.isFinite(n)) throw new RangeError(`${def.label} ต้องเป็นตัวเลข`);
  const v = def.type === 'int' ? Math.round(n) : n;
  if ((def.min != null && v < def.min) || (def.max != null && v > def.max)) {
    throw new RangeError(`${def.label} ต้องอยู่ระหว่าง ${def.min}–${def.max}${def.unit ? ` ${def.unit}` : ''}`);
  }
  return v;
}
