// An outline drawn on the map — a customer's site (TRANSPORT_MASTER_CUSTOMER
// .area_polygon) or the plant's (setting plant_area) — checked before it is
// saved. When set, it replaces the circle around the pin (geofence/detect.js).

import { distanceM } from './detect.js';

export const POLYGON_MAX_POINTS = 60;

/** A corner further than this from the pin is a stray click. */
export const POLYGON_MAX_M = 3000;

/**
 * [[lat, lng], …] — 3 to POLYGON_MAX_POINTS corners in Thailand, each within
 * POLYGON_MAX_M of the pin. null / [] = no outline (back to the circle).
 * Returns the cleaned corners (6 decimals), or null. [what] names the pin in
 * messages: ลูกค้า / โรงงาน.
 */
export function checkPolygon(polygon, pinLat, pinLng, what = 'ลูกค้า') {
  if (polygon == null || (Array.isArray(polygon) && polygon.length === 0)) return null;
  if (!Array.isArray(polygon) || polygon.length < 3) {
    throw new RangeError('พื้นที่ต้องมีอย่างน้อย 3 มุม');
  }
  if (polygon.length > POLYGON_MAX_POINTS) {
    throw new RangeError(`พื้นที่มีได้ไม่เกิน ${POLYGON_MAX_POINTS} มุม`);
  }
  if (pinLat == null || pinLng == null) throw new RangeError(`กำหนดตำแหน่งหมุด${what}ก่อนวาดพื้นที่`);
  return polygon.map((p) => {
    if (!Array.isArray(p) || p.length !== 2) throw new RangeError('รูปแบบพื้นที่ไม่ถูกต้อง');
    const la = Number(p[0]);
    const ln = Number(p[1]);
    // Thailand's bounding box, give or take — catches swapped lat/lng.
    if (!(la > 5 && la < 21 && ln > 97 && ln < 106)) {
      throw new RangeError('มุมของพื้นที่อยู่นอกประเทศไทย กรุณาวาดใหม่บนแผนที่');
    }
    if (distanceM(la, ln, pinLat, pinLng) > POLYGON_MAX_M) {
      throw new RangeError(`มุมของพื้นที่ต้องอยู่ห่างหมุด${what}ไม่เกิน ${POLYGON_MAX_M} เมตร`);
    }
    return [Number(la.toFixed(6)), Number(ln.toFixed(6))];
  });
}
