// How to read one SOI8 delivery row (POST /P01_dashboard_page/fetchData) now
// that SOI8 lets people edit a DO by hand (SOI8 back 706ebb2b, table
// SOI8_DEL_FNISP_DO_OVERRIDE):
//
//   · ย้าย FO  — the forklift driver hands a DO from the truck SAP planned to
//                another truck ("ฝากงานไปรถอีกคัน")
//   · ลูกค้ามารับเอง — the DO leaves the truck, the customer collects it
//   · แก้วันส่ง
//
// SOI8 applies those edits before it answers, so in every row
//   fo_id, driver_plate, driver_name, carrier_*, mot_*, pickup_type, delivery_date
// are already the EFFECTIVE values (the truck that really carries the DO),
// while SAP's own values stay next to them as sap_fo_id, sap_driver_plate, …
// and the edit itself is in ovr_assign_* (empty = no edit, or SAP has caught
// up — status SYNCED — and the DO now sits on the new FO in SAP too).
//
// So everything here that asks "which truck carries this DO" reads fo_id /
// driver_plate as they come; transfers() only explains the move.

export const s = (v) => (v == null ? '' : String(v)).trim();

/** SOI8's labels for "no truck" written into carrier / driver / plate. */
const PLACEHOLDER_PLATES = new Set(['', 'CUSTOMER', 'รอจัดรถ', 'ไม่มี FO'].map((p) => p.toUpperCase()));

export const isPlaceholderPlate = (plate) => PLACEHOLDER_PLATES.has(s(plate).toUpperCase());

/**
 * CUSTOMER (ลูกค้ามารับเอง) · TRUCK · UNPLANNED (รอจัดรถ, delivery day not yet
 * reached) · NO_FO (no FO but the day has come — someone collects it without
 * one). Rows from an SOI8 older than 706ebb2b have no pickup_type: carrier
 * "Customer" was the only marker then.
 */
export function pickupType(r) {
  const t = s(r.pickup_type).toUpperCase();
  if (t) return t;
  return s(r.carrier_name).toUpperCase() === 'CUSTOMER' ? 'CUSTOMER' : 'TRUCK';
}

/** A real FO number — SOI8 puts fo_id = delivery_no when SAP has none. */
export const realFo = (foId, doNo) => (s(foId) && s(foId) !== s(doNo) ? s(foId) : null);

/** The plate of the truck that really carries this row, or '' (not a truck job). */
export const truckPlate = (r) =>
  pickupType(r) === 'TRUCK' && !isPlaceholderPlate(r.driver_plate) ? s(r.driver_plate) : '';

/**
 * Every DO of [rows] that was moved by hand and is still in effect
 * (ovr_assign_status ACTIVE or CONFLICT), one entry per DO × the FO it is on:
 *
 * { deliveryNo, invoiceNo, customerCode, customer, lines, qty,
 *   kind: 'truck' (ฝากไปรถอีกคัน) | 'customer' (ลูกค้ามารับเอง),
 *   status: 'ACTIVE' | 'CONFLICT' (SAP has since put the DO on yet another FO),
 *   fromFoId, fromPlate,   — the truck it came off (null: it had no FO)
 *   toFoId, toPlate,       — the truck it is on now (null for kind customer)
 *   sapFoId,               — where SAP has it today
 *   by, at, reason, remark }
 */
export function transfers(rows) {
  // FO → plate, from SAP's values and from the effective ones.
  const plateOfFo = new Map();
  for (const r of rows) {
    const sapFo = realFo(r.sap_fo_id, r.delivery_no);
    if (sapFo && !isPlaceholderPlate(r.sap_driver_plate) && !plateOfFo.has(sapFo)) {
      plateOfFo.set(sapFo, s(r.sap_driver_plate));
    }
  }
  for (const r of rows) {
    const fo = realFo(r.fo_id, r.delivery_no);
    if (fo && truckPlate(r) && !plateOfFo.has(fo)) plateOfFo.set(fo, truckPlate(r));
  }

  const out = new Map();
  for (const r of rows) {
    const type = s(r.ovr_assign_type).toUpperCase();
    if (type !== 'FO' && type !== 'CUSTOMER') continue;
    const doNo = s(r.delivery_no);
    const key = `${doNo}@${s(r.fo_id)}`;
    if (!out.has(key)) {
      const fromFoId = realFo(r.ovr_from_fo_id, doNo);
      const kind = type === 'FO' ? 'truck' : 'customer';
      const toFoId = kind === 'truck' ? realFo(r.fo_id, doNo) : null;
      out.set(key, {
        deliveryNo: doNo,
        invoiceNo: s(r.invoice_no) && s(r.invoice_no) !== doNo ? s(r.invoice_no) : '',
        customerCode: s(r.cust_no),
        customer: s(r.cust_name),
        lines: 0,
        qty: 0,
        kind,
        status: s(r.ovr_assign_status).toUpperCase() || 'ACTIVE',
        fromFoId,
        fromPlate: fromFoId ? plateOfFo.get(fromFoId) ?? null : null,
        toFoId,
        toPlate: kind === 'truck' ? truckPlate(r) || (toFoId && plateOfFo.get(toFoId)) || null : null,
        sapFoId: realFo(r.sap_fo_id, doNo),
        by: s(r.ovr_assign_user) || null,
        at: s(r.ovr_assign_time) || null,
        reason: s(r.ovr_assign_reason) || null,
        remark: s(r.ovr_assign_remark) || null,
      });
    }
    const t = out.get(key);
    t.lines += 1;
    t.qty += Number.parseFloat(s(r.material_qty)) || 0;
  }
  return [...out.values()];
}
