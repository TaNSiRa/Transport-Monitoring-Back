// One spelling for a Thai licence plate, so the same truck matches across
// SIAMGPS ("บต 8316", "72-6364 ชลบุรี"), SOI8 (driver_plate) and the driver
// master ("บต-8316"): drop spaces, dashes and dots, and any province name
// written after the number.

const PROVINCE_TAIL = /^[฀-๿]{3,}$/; // only Thai letters after the digits

export function plateKey(plate) {
  let s = String(plate ?? '').normalize('NFC').trim();
  s = s.replace(/[\s\-.]/g, '').toUpperCase();
  // "726364ชลบุรี" -> "726364": a Thai plate's letters come before its
  // digits, so letters trailing the last digit are a province name.
  const m = s.match(/\d(?!.*\d)/);
  if (m) {
    const tail = s.slice(m.index + 1);
    if (PROVINCE_TAIL.test(tail)) s = s.slice(0, m.index + 1);
  }
  return s;
}
