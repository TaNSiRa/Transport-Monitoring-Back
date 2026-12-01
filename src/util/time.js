// The database keeps Bangkok wall-clock time (like GETDATE() on the SOI8
// tables). The mssql driver works in UTC, so a Bangkok time travels as a Date
// whose UTC fields read the Bangkok clock.

export const TZ_MS = 7 * 3600_000;

/** epoch ms → Date to bind as DATETIME2 (Bangkok wall clock). */
export const toDb = (ms) => (ms == null ? null : new Date(ms + TZ_MS));

/** DATETIME2 read back → epoch ms. */
export const fromDb = (d) => (d == null ? null : new Date(d).getTime() - TZ_MS);

/** YYYY-MM-DD of [ms] in Bangkok. */
export const bkkDate = (ms = Date.now()) => new Date(ms + TZ_MS).toISOString().slice(0, 10);

/** epoch ms of the Bangkok midnight that starts [ms]'s day. */
export const bkkMidnight = (ms = Date.now()) =>
  Math.floor((ms + TZ_MS) / 86_400_000) * 86_400_000 - TZ_MS;

/** "HH:mm" Bangkok. */
export const hhmm = (ms) => (ms == null ? '-' : new Date(ms + TZ_MS).toISOString().slice(11, 16));

/** "DD/MM/YYYY HH:mm" Bangkok, Buddhist year (as the office writes dates). */
export function thaiDateTime(ms) {
  if (ms == null) return '-';
  const d = new Date(ms + TZ_MS);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear() + 543} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** "DD/MM/YYYY" Bangkok, Buddhist year. */
export const thaiDate = (ms) => thaiDateTime(ms).slice(0, 10);

/** "1 ชม. 25 นาที" */
export function duration(min) {
  if (min == null) return '-';
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} นาที`;
  return `${Math.floor(m / 60)} ชม. ${m % 60} นาที`;
}
