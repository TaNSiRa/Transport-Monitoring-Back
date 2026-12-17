// Flex bubble designs for the three LINE alerts. Every design takes the same
// input as messages.js (customerDwell / outsidePark / tripSummary) and returns
// only the bubble; messages.js adds the altText.
//
//   card      การ์ดสถานะ   white card, Thai-plate badge, big duration, over-limit bar
//   timeline  ไทม์ไลน์      coloured header, what happened in order
//   night     แดชบอร์ดมืด  dark card, large figures, bar per customer
//   compact   กะทัดรัด     small card, four lines — for a busy group

import { hhmm, duration, thaiDate, thaiDateTime } from '../util/time.js';

// ── palette ──
const C = {
  ink: '#0F172A',
  sub: '#334155',
  muted: '#64748B',
  faint: '#94A3B8',
  line: '#E2E8F0',
  soft: '#F1F5F9',
  green: '#16A34A',
  greenSoft: '#DCFCE7',
  amber: '#D97706',
  amberSoft: '#FEF3C7',
  orange: '#EA580C',
  orangeSoft: '#FFEDD5',
  red: '#DC2626',
  redSoft: '#FEE2E2',
  blue: '#2563EB',
};
const N = {
  bg: '#0B1220',
  card: '#152036',
  line: '#24324D',
  ink: '#F8FAFC',
  muted: '#8FA3C0',
  orange: '#FB923C',
  amber: '#FBBF24',
  red: '#F87171',
  green: '#4ADE80',
};

// ── building blocks ──
const str = (x) => String(x ?? '-') || '-';
const T = (text, o = {}) => ({ type: 'text', text: str(text), size: 'sm', color: C.ink, wrap: true, ...o });
const S = (text, o = {}) => ({ type: 'span', text: str(text), ...o });
const V = (contents, o = {}) => ({ type: 'box', layout: 'vertical', contents, ...o });
const H = (contents, o = {}) => ({ type: 'box', layout: 'horizontal', contents, ...o });
const B = (contents, o = {}) => ({ type: 'box', layout: 'baseline', contents, ...o });
const sep = (o = {}) => ({ type: 'separator', color: C.line, margin: 'lg', ...o });
const filler = () => ({ type: 'filler' });
const dot = (color, size = 8) => V([], { width: `${size}px`, height: `${size}px`, cornerRadius: `${size}px`, backgroundColor: color });

const mapUrl = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;
const latlng = (lat, lng) => `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
const telUri = (phone) => (phone ? `tel:${String(phone).replace(/[^\d+]/g, '')}` : null);
const nowOf = (v) => v.at ?? Date.now();

/** 102 → [{n:'1',u:'ชม.'},{n:'42',u:'นาที'}] */
function durParts(min) {
  const m = Math.max(0, Math.round(min ?? 0));
  if (m < 60) return [{ n: String(m), u: 'นาที' }];
  return [
    { n: String(Math.floor(m / 60)), u: 'ชม.' },
    { n: String(m % 60), u: 'นาที' },
  ];
}

/** "42 นาที" with the numbers large. */
function bigDuration(min, color, { size = 'xxl', unit = 'sm', unitColor } = {}) {
  return T(duration(min), {
    contents: durParts(min).flatMap((p, i) => [
      S(`${i ? ' ' : ''}${p.n}`, { size, weight: 'bold', color }),
      S(` ${p.u}`, { size: unit, color: unitColor ?? color }),
    ]),
    wrap: false,
  });
}

function chip(text, color, bg) {
  return H([T(text, { size: 'xxs', weight: 'bold', color, wrap: false, flex: 0 })], {
    backgroundColor: bg,
    cornerRadius: '12px',
    paddingStart: '10px',
    paddingEnd: '10px',
    paddingTop: '3px',
    paddingBottom: '3px',
    flex: 0,
  });
}

/** Thai number plate: white plate, black rim. */
function plate(text, { dark = false } = {}) {
  return V([T(text, { size: 'md', weight: 'bold', align: 'center', wrap: false, color: dark ? N.ink : '#111111' })], {
    borderWidth: '2px',
    borderColor: dark ? N.muted : '#111111',
    backgroundColor: dark ? N.bg : '#FFFFFF',
    cornerRadius: '6px',
    paddingTop: '4px',
    paddingBottom: '4px',
    paddingStart: '10px',
    paddingEnd: '10px',
    flex: 0,
  });
}

/** Bar: the allowed time, then how far past it. */
function overBar(minutes, limit, color, track, { height = '8px' } = {}) {
  const over = Math.max(0, Math.round(minutes - limit));
  return H(
    [
      V([], { flex: Math.max(1, Math.round(limit)), backgroundColor: track }),
      ...(over ? [V([], { flex: Math.max(1, over), backgroundColor: color })] : []),
    ],
    { height, cornerRadius: '4px', spacing: 'xs' },
  );
}

function info(label, value, o = {}) {
  return B(
    [
      T(label, { size: 'xs', color: o.labelColor ?? C.muted, flex: 0, wrap: false }),
      T(value, { size: 'sm', color: o.color ?? C.ink, align: 'end', weight: o.bold ? 'bold' : 'regular' }),
    ],
    { spacing: 'lg', margin: o.margin ?? 'sm' },
  );
}

function buttons(v, color, { dark = false } = {}) {
  const tel = telUri(v.driver?.phone);
  const list = [];
  if (v.lat != null) {
    list.push({
      type: 'button',
      style: 'primary',
      height: 'sm',
      color,
      action: { type: 'uri', label: 'ดูแผนที่', uri: mapUrl(v.lat, v.lng) },
    });
  }
  if (tel) {
    list.push({
      type: 'button',
      style: dark ? 'primary' : 'secondary',
      height: 'sm',
      ...(dark ? { color: N.line } : {}),
      action: { type: 'uri', label: 'โทรหาคนขับ', uri: tel },
    });
  }
  return list.length ? H(list, { spacing: 'sm' }) : null;
}

const driverName = (d) => d?.name || 'ไม่พบใน Master คนขับ';
const demoChip = (v, dark) => (v.demo ? [chip('ข้อมูลจำลอง', dark ? N.muted : C.muted, dark ? N.line : C.soft)] : []);

function withFooter(bubble, footer, o = {}) {
  if (footer) bubble.footer = V([footer], { paddingAll: '12px', paddingTop: '0px', ...o });
  return bubble;
}

// Everything that happened on a trip, in order.
function tripEvents(v) {
  const ev = v.visits.map((x) => ({ kind: 'visit', at: x.enterAt, x }));
  for (const p of v.parkings ?? []) ev.push({ kind: 'park', at: p.startAt, x: p });
  return ev.sort((a, b) => a.at - b.at);
}

/** "ไม่ได้เข้าส่ง": the round's planned customers the truck never delivered to. */
function missedBox(v, dark = false) {
  const list = v.missed ?? [];
  if (!list.length) return [];
  const red = dark ? N.red : C.red;
  return [
    V(
      [
        T(`ไม่ได้เข้าส่ง ${list.length} ราย`, { size: 'xs', weight: 'bold', color: red }),
        ...list.map((x) => T(`• ${x.customerName}`, { size: 'xs', color: dark ? N.ink : C.sub, margin: 'xs' })),
      ],
      { margin: 'lg', paddingAll: '10px', cornerRadius: '10px', backgroundColor: dark ? N.card : C.redSoft },
    ),
  ];
}

/** "3 จุด", or "3/5 จุด" when some planned customers were not delivered. */
const pointCount = (v) => {
  const done = v.visits.filter((x) => x.delivered).length;
  return v.missed?.length ? `${done}/${done + v.missed.length} จุด` : `${done} จุด`;
};

const overCount = (v) =>
  v.visits.filter((x) => x.minutes > v.customerThresholdMin).length + (v.parkings?.length ?? 0);

// ═════════════════════════════════════════════════════════════════════════
// A · card — การ์ดสถานะ
// ═════════════════════════════════════════════════════════════════════════

function cardHead(label, color, bg, v) {
  return H(
    [chip(label, color, bg), ...demoChip(v), filler(), T(hhmm(nowOf(v)), { size: 'xs', color: C.faint, flex: 0, align: 'end', gravity: 'center' })],
    { spacing: 'sm', alignItems: 'center' },
  );
}

function cardTruck(v) {
  return H(
    [
      plate(v.plate),
      V(
        [
          T(driverName(v.driver), { size: 'sm', weight: 'bold', wrap: false }),
          T(v.driver?.phone ?? 'ไม่มีเบอร์โทร', { size: 'xs', color: C.muted, wrap: false }),
        ],
        { flex: 1, justifyContent: 'center' },
      ),
    ],
    { spacing: 'md', alignItems: 'center', margin: 'lg' },
  );
}

const card = {
  customerDwell(v) {
    const over = Math.max(0, v.minutes - v.thresholdMin);
    const body = V(
      [
        cardHead('อยู่ที่ลูกค้านาน', C.orange, C.orangeSoft, v),
        T(v.customerName, { size: 'md', weight: 'bold', margin: 'lg' }),
        T(`รหัส ${v.customerCode}${v.distanceKm != null ? ` · ห่างโรงงาน ${v.distanceKm} กม.` : ''}`, { size: 'xs', color: C.muted, margin: 'xs' }),
        V(
          [
            T('อยู่ในรัศมีมาแล้ว', { size: 'xs', color: C.muted }),
            bigDuration(v.minutes, C.orange),
            overBar(v.minutes, v.thresholdMin, C.orange, C.line),
            B(
              [
                T(`เกณฑ์ ${v.thresholdMin} นาที`, { size: 'xxs', color: C.muted }),
                T(`เกิน ${duration(over)}`, { size: 'xxs', color: C.orange, weight: 'bold', align: 'end' }),
              ],
              { margin: 'sm' },
            ),
          ],
          { margin: 'lg', paddingAll: '12px', backgroundColor: '#FFF7ED', cornerRadius: '10px', spacing: 'xs' },
        ),
        cardTruck(v),
        sep(),
        info('เข้ารัศมีลูกค้า', thaiDateTime(v.enterAt), { margin: 'lg' }),
        ...(v.tripDepartAt ? [info('ออกจากโรงงาน', hhmm(v.tripDepartAt))] : []),
      ],
      { paddingAll: '16px' },
    );
    return withFooter({ type: 'bubble', size: 'mega', body }, buttons(v, C.orange));
  },

  outsidePark(v) {
    const lv2 = v.level >= 2;
    const color = lv2 ? C.red : C.amber;
    const soft = lv2 ? C.redSoft : C.amberSoft;
    const step = (n) =>
      H(
        [dot(v.level >= n ? color : C.line, 10), T(`ครั้งที่ ${n}`, { size: 'xxs', color: v.level >= n ? color : C.faint, flex: 0, wrap: false })],
        { spacing: 'xs', alignItems: 'center', flex: 0 },
      );
    const engineColor = v.engine === 'ติดเครื่อง' ? C.red : C.muted;
    const body = V(
      [
        cardHead(`จอดนอกรัศมี · ครั้งที่ ${v.level}`, color, soft, v),
        T(v.place || latlng(v.lat, v.lng), { size: 'md', weight: 'bold', margin: 'lg' }),
        ...(v.nearest ? [T(`ลูกค้าใกล้สุด ${v.nearest.name} (${v.nearest.km} กม.)`, { size: 'xs', color: C.muted, margin: 'xs' })] : []),
        V(
          [
            T('จอดมาแล้ว', { size: 'xs', color: C.muted }),
            H(
              [bigDuration(v.minutes, color), H([step(1), step(2)], { spacing: 'md', flex: 0, alignItems: 'center' })],
              { alignItems: 'center' },
            ),
            overBar(v.minutes, v.thresholdMin, color, C.line),
            T(`แจ้งเตือนเมื่อจอดเกิน ${v.thresholdMin} นาที`, { size: 'xxs', color: C.muted, margin: 'sm' }),
          ],
          { margin: 'lg', paddingAll: '12px', backgroundColor: lv2 ? '#FEF2F2' : '#FFFBEB', cornerRadius: '10px', spacing: 'xs' },
        ),
        cardTruck(v),
        sep(),
        info('เริ่มจอด', thaiDateTime(v.startAt), { margin: 'lg' }),
        ...(v.engine ? [info('เครื่องยนต์', v.engine, { color: engineColor, bold: v.engine === 'ติดเครื่อง' })] : []),
        info('พิกัด', latlng(v.lat, v.lng)),
      ],
      { paddingAll: '16px' },
    );
    return withFooter({ type: 'bubble', size: 'mega', body }, buttons(v, color));
  },

  tripSummary(v) {
    const issues = overCount(v);
    const tile = (value, label) =>
      V(
        [T(value, { size: 'md', weight: 'bold', align: 'center', wrap: false }), T(label, { size: 'xxs', color: C.muted, align: 'center' })],
        { backgroundColor: C.soft, cornerRadius: '8px', paddingAll: '8px', flex: 1 },
      );
    const visitRow = (x, i) => {
      const late = x.minutes > v.customerThresholdMin;
      return H(
        [
          V([T(String(i + 1), { size: 'xxs', weight: 'bold', color: '#FFFFFF', align: 'center' })], {
            width: '20px',
            height: '20px',
            cornerRadius: '10px',
            backgroundColor: late ? C.orange : C.green,
            justifyContent: 'center',
            flex: 0,
          }),
          V(
            [
              T(x.customerName, { size: 'sm', weight: 'bold' }),
              T(`${hhmm(x.enterAt)} – ${hhmm(x.exitAt)} · ${duration(x.minutes)}${late ? ' · เกินเวลา' : ''}`, {
                size: 'xs',
                color: late ? C.orange : C.muted,
              }),
            ],
            { flex: 1 },
          ),
        ],
        { spacing: 'md', margin: 'md' },
      );
    };
    const overLines = [
      ...v.visits
        .filter((x) => x.minutes > v.customerThresholdMin)
        .map((x) => `ที่ลูกค้า ${x.customerName} ${duration(x.minutes)}`),
      ...(v.parkings ?? []).map((p) => `จอดนอกรัศมี ${p.place || latlng(p.lat, p.lng)} ${hhmm(p.startAt)}–${hhmm(p.endAt)} (${duration(p.minutes)})`),
    ];
    const body = V(
      [
        H([chip('กลับถึงโรงงานแล้ว', C.green, C.greenSoft), ...demoChip(v), filler(), T(thaiDate(v.returnAt), { size: 'xs', color: C.faint, flex: 0 })], {
          spacing: 'sm',
          alignItems: 'center',
        }),
        T('สรุปเที่ยวส่งของ', { size: 'lg', weight: 'bold', margin: 'lg' }),
        T(`${v.plantName} · ออก ${hhmm(v.departAt)} กลับ ${hhmm(v.returnAt)}`, { size: 'xs', color: C.muted }),
        cardTruck(v),
        H([tile(duration(v.minutes), 'เวลารวม'), tile(v.distanceKm != null ? `${v.distanceKm} กม.` : '-', 'ระยะทาง'), tile(pointCount(v), 'ลูกค้า')], {
          spacing: 'sm',
          margin: 'lg',
        }),
        T('ลูกค้าที่แวะ', { size: 'xs', color: C.muted, weight: 'bold', margin: 'xl' }),
        ...(v.visits.length ? v.visits.map(visitRow) : [T('ไม่พบการเข้ารัศมีลูกค้าในเที่ยวนี้', { size: 'xs', color: C.muted, margin: 'md' })]),
        ...missedBox(v),
        V(
          issues
            ? [
                T(`จอดเกินเวลา ${issues} ครั้ง`, { size: 'xs', weight: 'bold', color: C.red }),
                ...overLines.map((t) => T(`• ${t}`, { size: 'xs', color: C.sub, margin: 'xs' })),
              ]
            : [T('ไม่มีการจอดเกินเวลาในเที่ยวนี้', { size: 'xs', weight: 'bold', color: C.green })],
          { margin: 'xl', paddingAll: '12px', cornerRadius: '10px', backgroundColor: issues ? '#FEF2F2' : '#F0FDF4' },
        ),
      ],
      { paddingAll: '16px' },
    );
    return { type: 'bubble', size: 'mega', body };
  },
};

// ═════════════════════════════════════════════════════════════════════════
// B · timeline — ไทม์ไลน์
// ═════════════════════════════════════════════════════════════════════════

function tlHead(title, subtitle, color, v) {
  return V(
    [
      H([T(title, { color: '#FFFFFF', weight: 'bold', size: 'lg', flex: 1 }), ...(v.demo ? [chip('ข้อมูลจำลอง', '#FFFFFF', '#FFFFFF33')] : [])], {
        alignItems: 'center',
      }),
      T(subtitle, { color: '#FFFFFFD9', size: 'xs', margin: 'xs' }),
    ],
    { backgroundColor: color, paddingAll: '16px' },
  );
}

/** Plate badge + driver name and phone (same as design A). */
function tlTruck(v) {
  return { ...cardTruck(v), margin: 'none', paddingBottom: '16px' };
}

/** "5:20 ชม." — short enough for a stat tile; under an hour stays "42 นาที". */
function shortDuration(min) {
  if (min == null) return '-';
  const m = Math.max(0, Math.round(min));
  return m < 60 ? `${m} นาที` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} ชม.`;
}

export const km1 = (km) => (km == null ? '-' : `${Number(km).toFixed(1)} กม.`);

/** One step: time · dot (with the line down to the next step) · what happened. */
function step({ time, title, sub, color, filled = false, last = false, subColor }) {
  return H(
    [
      T(time ?? '', { size: 'xs', color: C.muted, flex: 0, align: 'end', wrap: false, gravity: 'top', offsetTop: '1px' }),
      V(
        [
          V([], { width: '12px', height: '12px', cornerRadius: '6px', borderWidth: '2px', borderColor: color, backgroundColor: filled ? color : '#FFFFFF', offsetTop: '3px' }),
          ...(last ? [] : [H([filler(), V([], { width: '2px', backgroundColor: C.line }), filler()], { flex: 1, margin: 'xs' })]),
        ],
        { width: '12px', flex: 0 },
      ),
      V(
        [
          T(title, { size: 'sm', weight: 'bold', color: filled ? color : C.ink }),
          ...(sub ? [T(sub, { size: 'xs', color: subColor ?? C.muted })] : []),
        ],
        { flex: 1, paddingBottom: last ? '0px' : '14px' },
      ),
    ],
    { spacing: 'md' },
  );
}

/** items: [value, label, flex] — wider columns for the longer values. */
function tlFootStats(items) {
  return H(
    items.map(([value, label, flex = 1]) =>
      V(
        [
          T(value, { size: 'sm', weight: 'bold', align: 'center', wrap: false, adjustMode: 'shrink-to-fit' }),
          T(label, { size: 'xxs', color: C.muted, align: 'center', wrap: false }),
        ],
        { flex },
      ),
    ),
    { paddingTop: '10px', paddingBottom: '10px', paddingStart: '6px', paddingEnd: '6px', spacing: 'xs', backgroundColor: C.soft, cornerRadius: '10px', margin: 'lg' },
  );
}

const timeline = {
  customerDwell(v) {
    const over = Math.max(0, v.minutes - v.thresholdMin);
    const steps = [
      ...(v.tripDepartAt ? [{ time: hhmm(v.tripDepartAt), title: 'ออกจากโรงงาน', color: C.faint }] : []),
      {
        time: hhmm(v.enterAt),
        title: `ถึง ${v.customerName}`,
        sub: `รหัส ${v.customerCode}${v.distanceKm != null ? ` · ${v.distanceKm} กม. จากโรงงาน` : ''}`,
        color: C.blue,
      },
      {
        time: hhmm(nowOf(v)),
        title: `ยังอยู่ที่ลูกค้า ${duration(v.minutes)}`,
        sub: `เกินเกณฑ์ ${v.thresholdMin} นาที มา ${duration(over)}`,
        subColor: C.orange,
        color: C.orange,
        filled: true,
        last: true,
      },
    ];
    const body = V([tlTruck(v), ...steps.map(step)], { paddingAll: '16px' });
    return withFooter(
      { type: 'bubble', size: 'mega', header: tlHead(`อยู่ที่ลูกค้าเกิน ${v.thresholdMin} นาที`, thaiDateTime(nowOf(v)), C.orange, v), body },
      buttons(v, C.orange),
    );
  },

  outsidePark(v) {
    const lv2 = v.level >= 2;
    const color = lv2 ? C.red : C.amber;
    const steps = [
      {
        time: hhmm(v.startAt),
        title: 'เริ่มจอด',
        sub: `${v.place || latlng(v.lat, v.lng)}${v.nearest ? `\nลูกค้าใกล้สุด ${v.nearest.name} ${v.nearest.km} กม.` : ''}`,
        color: C.faint,
      },
      ...(lv2
        ? [
            {
              time: v.level1Min ? hhmm(v.startAt + v.level1Min * 60_000) : '',
              title: 'แจ้งเตือนครั้งที่ 1',
              sub: v.level1Min ? `จอดครบ ${v.level1Min} นาที` : null,
              color: C.amber,
            },
          ]
        : []),
      {
        time: hhmm(nowOf(v)),
        title: `แจ้งเตือนครั้งที่ ${v.level} · จอดมาแล้ว ${duration(v.minutes)}`,
        sub: v.engine ? `ตอนนี้${v.engine}อยู่` : `เกิน ${v.thresholdMin} นาที`,
        subColor: v.engine === 'ติดเครื่อง' ? C.red : C.muted,
        color,
        filled: true,
        last: true,
      },
    ];
    const body = V([tlTruck(v), ...steps.map(step)], { paddingAll: '16px' });
    return withFooter(
      { type: 'bubble', size: 'mega', header: tlHead(`จอดนอกรัศมีลูกค้าเกิน ${v.thresholdMin} นาที`, `ครั้งที่ ${v.level} · ${thaiDateTime(nowOf(v))}`, color, v), body },
      buttons(v, color),
    );
  },

  tripSummary(v) {
    const ev = tripEvents(v).map(({ kind, x }) => {
      if (kind === 'park') {
        const red = x.minutes >= v.park2Min;
        return {
          time: hhmm(x.startAt),
          title: 'จอดนอกรัศมีลูกค้า',
          sub: `${x.place || latlng(x.lat, x.lng)} · ${x.minutes == null ? 'ไม่ทราบเวลาจบ' : duration(x.minutes)}`,
          subColor: red ? C.red : C.amber,
          color: red ? C.red : C.amber,
        };
      }
      const late = x.minutes > v.customerThresholdMin;
      return {
        time: hhmm(x.enterAt),
        title: x.customerName,
        sub:
          x.exitAt == null
            ? `ถึง ${hhmm(x.enterAt)} · ไม่ได้บันทึกเวลาออก`
            : `ถึง ${hhmm(x.enterAt)} ออก ${hhmm(x.exitAt)} · ${duration(x.minutes)}${late ? ' (เกินเวลา)' : ''}`,
        subColor: late ? C.orange : C.muted,
        color: late ? C.orange : C.green,
      };
    });
    const steps = [
      { time: hhmm(v.departAt), title: `ออกจาก${v.plantName}`, color: C.faint },
      ...ev,
      { time: hhmm(v.returnAt), title: 'กลับถึงโรงงาน', color: C.green, filled: true, last: true },
    ];
    const issues = overCount(v);
    const body = V(
      [
        tlTruck(v),
        ...steps.map(step),
        ...missedBox(v),
        tlFootStats([
          [shortDuration(v.minutes), 'เวลารวม', 3],
          [km1(v.distanceKm), 'ระยะทาง', 3],
          [pointCount(v), 'ลูกค้า', 2],
          [issues ? `${issues} ครั้ง` : 'ไม่มี', 'จอดเกินเวลา', 3],
        ]),
      ],
      { paddingAll: '16px' },
    );
    return { type: 'bubble', size: 'mega', header: tlHead('กลับถึงโรงงานแล้ว · สรุปเที่ยว', `${v.plantName} · ${thaiDate(v.returnAt)}`, C.green, v), body };
  },
};

// ═════════════════════════════════════════════════════════════════════════
// C · night — แดชบอร์ดมืด
// ═════════════════════════════════════════════════════════════════════════

const nT = (text, o = {}) => T(text, { color: N.ink, ...o });
const nLabel = (text, o = {}) => T(text, { size: 'xxs', color: N.muted, ...o });

function nTile(label, value, o = {}) {
  return V([nLabel(label), nT(value, { size: 'sm', weight: 'bold', color: o.color ?? N.ink, wrap: o.wrap ?? false })], {
    backgroundColor: N.card,
    cornerRadius: '8px',
    paddingAll: '10px',
    flex: 1,
  });
}

function nTop(label, color, v) {
  return H(
    [
      dot(color, 8),
      nT(label, { size: 'xs', weight: 'bold', color, flex: 1, wrap: false }),
      ...(v.demo ? [nLabel('ข้อมูลจำลอง', { flex: 0 })] : []),
      nLabel(hhmm(nowOf(v)), { flex: 0, size: 'xs' }),
    ],
    { spacing: 'sm', alignItems: 'center' },
  );
}

function nStyles(bubble) {
  bubble.styles = { body: { backgroundColor: N.bg }, footer: { backgroundColor: N.bg } };
  return bubble;
}

const night = {
  customerDwell(v) {
    const over = Math.max(0, v.minutes - v.thresholdMin);
    const body = V(
      [
        nTop('อยู่ที่ลูกค้าเกินเวลา', N.orange, v),
        bigDuration(v.minutes, N.orange, { size: '3xl', unit: 'md', unitColor: N.muted }),
        nT(v.customerName, { size: 'sm', weight: 'bold' }),
        nLabel(`รหัส ${v.customerCode}${v.distanceKm != null ? ` · ${v.distanceKm} กม. จากโรงงาน` : ''}`),
        V([overBar(v.minutes, v.thresholdMin, N.orange, N.line, { height: '6px' })], { margin: 'lg' }),
        B([nLabel(`เกณฑ์ ${v.thresholdMin} นาที`), nLabel(`+${duration(over)}`, { align: 'end', color: N.orange })], { margin: 'sm' }),
        H([nTile('ทะเบียน', v.plate), nTile('คนขับ', driverName(v.driver))], { spacing: 'sm', margin: 'lg' }),
        H([nTile('เข้ารัศมี', hhmm(v.enterAt)), nTile('ออกโรงงาน', v.tripDepartAt ? hhmm(v.tripDepartAt) : '-')], { spacing: 'sm', margin: 'sm' }),
      ],
      { paddingAll: '18px', spacing: 'xs' },
    );
    return nStyles(withFooter({ type: 'bubble', size: 'mega', body }, buttons(v, '#C2410C', { dark: true }), { paddingAll: '14px', paddingTop: '0px' }));
  },

  outsidePark(v) {
    const lv2 = v.level >= 2;
    const color = lv2 ? N.red : N.amber;
    const body = V(
      [
        nTop(`จอดนอกรัศมี · แจ้งครั้งที่ ${v.level}`, color, v),
        bigDuration(v.minutes, color, { size: '3xl', unit: 'md', unitColor: N.muted }),
        nT(v.place || latlng(v.lat, v.lng), { size: 'sm', weight: 'bold' }),
        ...(v.nearest ? [nLabel(`ลูกค้าใกล้สุด ${v.nearest.name} · ${v.nearest.km} กม.`)] : []),
        V([overBar(v.minutes, v.thresholdMin, color, N.line, { height: '6px' })], { margin: 'lg' }),
        B([nLabel(`เกณฑ์ ${v.thresholdMin} นาที`), nLabel(`เริ่มจอด ${hhmm(v.startAt)}`, { align: 'end' })], { margin: 'sm' }),
        H([nTile('ทะเบียน', v.plate), nTile('คนขับ', driverName(v.driver))], { spacing: 'sm', margin: 'lg' }),
        H(
          [nTile('เครื่องยนต์', v.engine ?? '-', { color: v.engine === 'ติดเครื่อง' ? N.red : N.ink }), nTile('พิกัด', latlng(v.lat, v.lng), { wrap: true })],
          { spacing: 'sm', margin: 'sm' },
        ),
      ],
      { paddingAll: '18px', spacing: 'xs' },
    );
    return nStyles(withFooter({ type: 'bubble', size: 'mega', body }, buttons(v, lv2 ? '#B91C1C' : '#B45309', { dark: true }), { paddingAll: '14px', paddingTop: '0px' }));
  },

  tripSummary(v) {
    const longest = Math.max(v.customerThresholdMin, ...v.visits.map((x) => x.minutes), 1);
    const visitBar = (x) => {
      const late = x.minutes > v.customerThresholdMin;
      const c = late ? N.orange : N.green;
      return V(
        [
          B([nT(x.customerName, { size: 'xs', weight: 'bold', flex: 1, maxLines: 2 }), nT(duration(x.minutes), { size: 'xs', color: c, flex: 0, wrap: false })], { spacing: 'md' }),
          H(
            [
              V([], { flex: Math.max(1, Math.round(x.minutes)), backgroundColor: c }),
              ...(longest - x.minutes >= 1 ? [V([], { flex: Math.round(longest - x.minutes), backgroundColor: N.line })] : []),
            ],
            { height: '5px', cornerRadius: '3px', margin: 'sm' },
          ),
          nLabel(`${hhmm(x.enterAt)} – ${hhmm(x.exitAt)}`, { margin: 'xs' }),
        ],
        { margin: 'lg' },
      );
    };
    const issues = overCount(v);
    const body = V(
      [
        nTop('กลับถึงโรงงานแล้ว', N.green, v),
        H(
          [
            V([nT(v.distanceKm != null ? String(v.distanceKm) : '-', { size: 'xxl', weight: 'bold', wrap: false }), nLabel('กิโลเมตร')], { flex: 1 }),
            V([bigDuration(v.minutes, N.ink, { size: 'xxl', unit: 'xs', unitColor: N.muted }), nLabel(`${hhmm(v.departAt)} → ${hhmm(v.returnAt)}`)], { flex: 1 }),
          ],
          { margin: 'md' },
        ),
        H([nTile('ทะเบียน', v.plate), nTile('คนขับ', driverName(v.driver))], { spacing: 'sm', margin: 'lg' }),
        nLabel(`เวลาที่ลูกค้า (เกณฑ์ ${v.customerThresholdMin} นาที)`, { margin: 'xl' }),
        ...(v.visits.length ? v.visits.map(visitBar) : [nLabel('ไม่พบการเข้ารัศมีลูกค้าในเที่ยวนี้', { margin: 'md' })]),
        ...missedBox(v, true),
        ...((v.parkings ?? []).length
          ? [
              nLabel('จอดนอกรัศมีลูกค้า', { margin: 'xl' }),
              ...v.parkings.map((p) =>
                B(
                  [
                    nT(`${hhmm(p.startAt)}–${hhmm(p.endAt)}`, { size: 'xs', flex: 0, wrap: false, color: N.muted }),
                    nT(p.place || latlng(p.lat, p.lng), { size: 'xs', flex: 1 }),
                    nT(duration(p.minutes), { size: 'xs', flex: 0, wrap: false, color: p.minutes >= v.park2Min ? N.red : N.amber }),
                  ],
                  { spacing: 'md', margin: 'sm' },
                ),
              ),
            ]
          : []),
        V([nT(issues ? `จอดเกินเวลา ${issues} ครั้งในเที่ยวนี้` : 'ไม่มีการจอดเกินเวลา', { size: 'xs', weight: 'bold', color: issues ? N.red : N.green, align: 'center' })], {
          margin: 'xl',
          paddingAll: '10px',
          cornerRadius: '8px',
          backgroundColor: N.card,
        }),
        nLabel(`${v.plantName} · ${thaiDate(v.returnAt)}`, { margin: 'md', align: 'center' }),
      ],
      { paddingAll: '18px' },
    );
    return nStyles({ type: 'bubble', size: 'mega', body });
  },
};

// ═════════════════════════════════════════════════════════════════════════
// D · compact — กะทัดรัด
// ═════════════════════════════════════════════════════════════════════════

function cTop(icon, title, color, v) {
  return B(
    [
      T(icon, { flex: 0, size: 'md' }),
      T(title, { weight: 'bold', size: 'sm', color, flex: 1 }),
      T(hhmm(nowOf(v)), { size: 'xxs', color: C.faint, flex: 0, align: 'end' }),
    ],
    { spacing: 'sm' },
  );
}

function cLink(v) {
  const list = [];
  if (v.lat != null) list.push({ type: 'button', style: 'link', height: 'sm', action: { type: 'uri', label: 'แผนที่', uri: mapUrl(v.lat, v.lng) } });
  const tel = telUri(v.driver?.phone);
  if (tel) list.push({ type: 'button', style: 'link', height: 'sm', action: { type: 'uri', label: 'โทร', uri: tel } });
  return list.length ? H(list, { spacing: 'none' }) : null;
}

function cBubble(color, contents, footer) {
  const b = {
    type: 'bubble',
    size: 'kilo',
    body: V([H([V([], { width: '4px', backgroundColor: color, cornerRadius: '2px', flex: 0 }), V(contents, { flex: 1, spacing: 'xs' })], { spacing: 'md' })], {
      paddingAll: '14px',
    }),
  };
  if (footer) {
    b.footer = V([footer], { paddingAll: '0px' });
    b.styles = { footer: { separator: true, separatorColor: C.line } };
  }
  return b;
}

const compact = {
  customerDwell(v) {
    return cBubble(
      C.orange,
      [
        cTop('⏱', `อยู่ที่ลูกค้าเกิน ${v.thresholdMin} นาที${v.demo ? ' (จำลอง)' : ''}`, C.orange, v),
        T(`${v.plate} · ${driverName(v.driver)}`, { size: 'sm', weight: 'bold', margin: 'sm' }),
        T(v.customerName, { size: 'xs', color: C.sub }),
        T(`เข้า ${hhmm(v.enterAt)} · อยู่มาแล้ว ${duration(v.minutes)}`, {
          size: 'xs',
          color: C.muted,
          contents: [S(`เข้า ${hhmm(v.enterAt)} · อยู่มาแล้ว `), S(duration(v.minutes), { weight: 'bold', color: C.orange })],
        }),
      ],
      cLink(v),
    );
  },

  outsidePark(v) {
    const color = v.level >= 2 ? C.red : C.amber;
    return cBubble(
      color,
      [
        cTop('🅿', `จอดนอกรัศมีเกิน ${v.thresholdMin} นาที (ครั้งที่ ${v.level})${v.demo ? ' (จำลอง)' : ''}`, color, v),
        T(`${v.plate} · ${driverName(v.driver)}`, { size: 'sm', weight: 'bold', margin: 'sm' }),
        T(v.place || latlng(v.lat, v.lng), { size: 'xs', color: C.sub }),
        T(`เริ่ม ${hhmm(v.startAt)} · จอดมาแล้ว ${duration(v.minutes)}`, {
          size: 'xs',
          color: C.muted,
          contents: [
            S(`เริ่ม ${hhmm(v.startAt)} · จอดมาแล้ว `),
            S(duration(v.minutes), { weight: 'bold', color }),
            ...(v.engine ? [S(` · ${v.engine}`)] : []),
          ],
        }),
      ],
      cLink(v),
    );
  },

  tripSummary(v) {
    const issues = overCount(v);
    const lines = v.visits.map((x) => {
      const late = x.minutes > v.customerThresholdMin;
      return B(
        [
          T(late ? '!' : '✓', { size: 'xs', weight: 'bold', color: late ? C.orange : C.green, flex: 0 }),
          T(x.customerName, { size: 'xs', color: C.sub, flex: 1, maxLines: 1, wrap: false }),
          T(duration(x.minutes), { size: 'xs', color: late ? C.orange : C.muted, flex: 0, wrap: false }),
        ],
        { spacing: 'sm' },
      );
    });
    return cBubble(C.green, [
      cTop('✅', `กลับถึงโรงงาน ${hhmm(v.returnAt)}${v.demo ? ' (จำลอง)' : ''}`, C.green, { ...v, at: v.returnAt }),
      T(`${v.plate} · ${driverName(v.driver)}`, { size: 'sm', weight: 'bold', margin: 'sm' }),
      T(`${duration(v.minutes)} · ${v.distanceKm ?? '-'} กม. · ${pointCount(v)}`, { size: 'xs', color: C.muted }),
      ...(lines.length ? [V(lines, { margin: 'sm', spacing: 'xs' })] : [T('ไม่พบการเข้ารัศมีลูกค้า', { size: 'xs', color: C.muted })]),
      ...(v.missed?.length
        ? [T(`✗ ไม่ได้เข้าส่ง: ${v.missed.map((x) => x.customerName).join(', ')}`, { size: 'xs', color: C.red, weight: 'bold' })]
        : []),
      T(issues ? `จอดเกินเวลา ${issues} ครั้ง` : 'ไม่มีจอดเกินเวลา', { size: 'xs', weight: 'bold', color: issues ? C.red : C.green, margin: 'sm' }),
    ]);
  },
};

export const DESIGNS = {
  card: { label: 'การ์ดสถานะ', render: card },
  timeline: { label: 'ไทม์ไลน์', render: timeline },
  night: { label: 'แดชบอร์ดมืด', render: night },
  compact: { label: 'กะทัดรัด', render: compact },
};
