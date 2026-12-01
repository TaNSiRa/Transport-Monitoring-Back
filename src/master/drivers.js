// Driver master (TRANSPORT_MASTER_DRIVER): which driver drives which plate.
// The GPS feed (SIAMGPS) and SOI8 (driver_plate) only know the plate; this is
// how the trips page, the GPS page and the LINE alerts get a driver's name.

import { query } from '../db/pool.js';
import { plateKey } from '../util/plate.js';

let cache = null; // { at, list, byKey }
const CACHE_MS = 30_000;

function shape(r) {
  return {
    id: r.id,
    seq: r.seq,
    company: r.company ?? '',
    title: r.title ?? '',
    firstName: r.first_name ?? '',
    lastName: r.last_name ?? '',
    fullName: [r.title, r.first_name, r.last_name].filter(Boolean).join(' ').replace(/^(นาย|นาง|นางสาว) /, '$1'),
    plate: r.plate,
    plateKey: r.plate_key,
    vehicleType: r.vehicle_type ?? '',
    licenseType: r.license_type ?? '',
    licenseNo: r.license_no ?? '',
    phone: r.phone ?? '',
    department: r.department ?? '',
    active: !!r.active,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString().replace('Z', '') : null,
    updatedBy: r.updated_by ?? null,
  };
}

export async function listDrivers({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.list;
  try {
    const rows = await query('SELECT * FROM dbo.TRANSPORT_MASTER_DRIVER ORDER BY ISNULL(seq, 9999), plate');
    const list = rows.map(shape);
    cache = { at: Date.now(), list, byKey: new Map(list.filter((d) => d.active).map((d) => [d.plateKey, d])) };
    return list;
  } catch (e) {
    if (cache) return cache.list;
    throw e;
  }
}

/** The driver of [plate] (any spelling), or null. Never throws. */
export async function driverOf(plate) {
  try {
    await listDrivers();
  } catch {
    return null;
  }
  return cache?.byKey.get(plateKey(plate)) ?? null;
}

/** Map plateKey → driver, for bulk lookups. Never throws. */
export async function driverMap() {
  try {
    await listDrivers();
  } catch {
    return new Map();
  }
  return cache?.byKey ?? new Map();
}

const FIELDS = ['seq', 'company', 'title', 'firstName', 'lastName', 'plate', 'vehicleType', 'licenseType', 'licenseNo', 'phone', 'department', 'active'];

function clean(body) {
  const s = (v, max) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, max) || null);
  const d = {
    seq: body.seq == null || body.seq === '' ? null : Number(body.seq),
    company: s(body.company, 50),
    title: s(body.title, 20),
    firstName: s(body.firstName, 100),
    lastName: s(body.lastName, 100),
    plate: s(body.plate, 30),
    vehicleType: s(body.vehicleType, 50),
    licenseType: s(body.licenseType, 50),
    licenseNo: s(body.licenseNo, 50),
    phone: s(body.phone, 100),
    department: s(body.department, 100),
    active: body.active == null ? true : !!body.active,
  };
  if (!d.plate) throw new RangeError('ต้องใส่ทะเบียนรถ');
  if (!d.firstName) throw new RangeError('ต้องใส่ชื่อคนขับ');
  if (d.seq != null && !Number.isInteger(d.seq)) throw new RangeError('ลำดับต้องเป็นตัวเลข');
  return d;
}

async function assertPlateFree(key, exceptId) {
  const dup = await query(
    'SELECT id FROM dbo.TRANSPORT_MASTER_DRIVER WHERE plate_key = @k AND (@id IS NULL OR id <> @id)',
    { k: key, id: exceptId ?? null },
  );
  if (dup.length) throw new RangeError('ทะเบียนนี้มีคนขับอยู่แล้ว');
}

const params = (d, user) => ({
  seq: d.seq, company: d.company, title: d.title, first: d.firstName, last: d.lastName,
  plate: d.plate, key: plateKey(d.plate), vt: d.vehicleType, lt: d.licenseType, ln: d.licenseNo,
  phone: d.phone, dept: d.department, active: d.active, u: user ?? null,
});

export async function createDriver(body, user) {
  const d = clean(body);
  await assertPlateFree(plateKey(d.plate));
  const [row] = await query(
    `INSERT INTO dbo.TRANSPORT_MASTER_DRIVER
       (seq, company, title, first_name, last_name, plate, plate_key, vehicle_type, license_type, license_no, phone, department, active, updated_by)
     OUTPUT INSERTED.*
     VALUES (@seq, @company, @title, @first, @last, @plate, @key, @vt, @lt, @ln, @phone, @dept, @active, @u)`,
    params(d, user),
  );
  cache = null;
  return shape(row);
}

export async function updateDriver(id, body, user) {
  const d = clean(body);
  await assertPlateFree(plateKey(d.plate), id);
  const [row] = await query(
    `UPDATE dbo.TRANSPORT_MASTER_DRIVER SET
       seq = @seq, company = @company, title = @title, first_name = @first, last_name = @last,
       plate = @plate, plate_key = @key, vehicle_type = @vt, license_type = @lt, license_no = @ln,
       phone = @phone, department = @dept, active = @active, updated_at = GETDATE(), updated_by = @u
     OUTPUT INSERTED.*
     WHERE id = @id`,
    { ...params(d, user), id },
  );
  cache = null;
  return row ? shape(row) : null;
}

export async function deleteDriver(id) {
  const rows = await query('DELETE FROM dbo.TRANSPORT_MASTER_DRIVER OUTPUT DELETED.id WHERE id = @id', { id });
  cache = null;
  return rows.length > 0;
}

export { FIELDS as DRIVER_FIELDS };
