// The LINE messages, as Flex bubbles (cards) with a plain-text altText that
// is also what TRANSPORT_LINE_LOG keeps.
//
//   customerDwell   a truck has been inside a customer's radius over N min
//   outsidePark     a truck has been parked outside any customer over 15/30 min
//   tripSummary     a truck is back at the plant: every planned customer of the
//                   trip, and the round's customers it did not deliver to
//
// The bubbles come from designs.js; the office chose the "timeline" design.

import { hhmm, duration } from '../util/time.js';
import { DESIGNS, km1 } from './designs.js';

const DESIGN = DESIGNS.timeline.render;

const mapUrl = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;
const latlng = (lat, lng) => `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
const tag = (demo) => (demo ? ' [ข้อมูลจำลอง]' : '');

/**
 * v = { plate, driver:{name,phone}, customerName, customerCode, lat, lng,
 *       enterAt, minutes, thresholdMin, distanceKm, tripDepartAt, demo, at }
 */
export function customerDwell(v) {
  const title = `⏱ อยู่ที่ลูกค้าเกิน ${v.thresholdMin} นาที${tag(v.demo)}`;
  const altText =
    `${title}\nทะเบียน ${v.plate} · ${v.driver?.name ?? '-'}\nลูกค้า ${v.customerName}\n` +
    `เข้ารัศมี ${hhmm(v.enterAt)} · อยู่มาแล้ว ${duration(v.minutes)}\nตำแหน่ง ${mapUrl(v.lat, v.lng)}`;
  return { altText, contents: DESIGN.customerDwell(v) };
}

/**
 * v = { plate, driver, level (1|2), thresholdMin, level1Min, lat, lng, place,
 *       startAt, minutes, engine ('ดับเครื่อง'|'ติดเครื่อง'), nearest:{name,km}, demo, at }
 */
export function outsidePark(v) {
  const title = `🅿 จอดนอกรัศมีลูกค้าเกิน ${v.thresholdMin} นาที${tag(v.demo)}`;
  const altText =
    `${title}\nทะเบียน ${v.plate} · ${v.driver?.name ?? '-'}\nที่ ${v.place || latlng(v.lat, v.lng)}\n` +
    `เริ่มจอด ${hhmm(v.startAt)} · จอดมาแล้ว ${duration(v.minutes)}\nตำแหน่ง ${mapUrl(v.lat, v.lng)}`;
  return { altText, contents: DESIGN.outsidePark(v) };
}

/**
 * v = { plate, driver, plantName, departAt, returnAt, minutes, distanceKm,
 *       visits:[{ customerCode, customerName, enterAt, exitAt, minutes, delivered }],
 *       missed:[{ customerCode, customerName }]  (planned, not delivered),
 *       parkings:[{ place, lat, lng, startAt, endAt, minutes }],
 *       customerThresholdMin, park2Min, demo }
 */
export function tripSummary(v) {
  const title = `✅ กลับถึงโรงงานแล้ว — สรุปเที่ยว${tag(v.demo)}`;
  const over = v.visits.filter((x) => x.minutes > v.customerThresholdMin);
  const lines = v.visits.map(
    (x, i) =>
      `${i + 1}. ${x.customerName} ถึง ${hhmm(x.enterAt)}` +
      (x.exitAt == null ? ' (ไม่ได้บันทึกเวลาออก)' : ` ออก ${hhmm(x.exitAt)} (${duration(x.minutes)})`),
  );
  const overLines = [
    ...over.map((x) => `- ที่ลูกค้า ${x.customerName} ${duration(x.minutes)}`),
    ...(v.parkings ?? []).map(
      (p) => `- นอกรัศมีลูกค้า ${p.place || latlng(p.lat, p.lng)} ${p.minutes == null ? 'ไม่ทราบเวลาจบ' : duration(p.minutes)}`,
    ),
  ];
  const altText =
    `${title}\n${v.plate} · ${v.driver?.name ?? '-'}\nออก ${hhmm(v.departAt)} กลับ ${hhmm(v.returnAt)} · ` +
    `${duration(v.minutes)} · ${km1(v.distanceKm)}\n${lines.join('\n') || 'ไม่พบการเข้ารัศมีลูกค้า'}` +
    (overLines.length ? `\nจอดเกินเวลา:\n${overLines.join('\n')}` : '') +
    (v.missed?.length ? `\nไม่ได้เข้าส่ง ${v.missed.length} ราย:\n${v.missed.map((x) => `- ${x.customerName}`).join('\n')}` : '');
  return { altText, contents: DESIGN.tripSummary(v) };
}
