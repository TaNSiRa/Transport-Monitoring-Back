// Which round (รอบ 1, รอบ 2, …) each FO of a truck belongs to.
//
// SOI8 has no round number. What it has is release_time — the moment the
// gate guard presses "Release" for the FO (P03_release_FO_page, which sets
// fo_status COMPLETED and writes the same moment into fo_complete_time too:
// equal for every FO of Nov – Dec 2026). Loading finished is earlier and
// separate: inspection_all_time (fo_status RECHECKED ALL, P02). P01, which
// the plan is read from, carries neither time — only fo_status. In a year of
// data (Dec 2025 – Nov 2026):
//   · FOs of one truck released within minutes of each other went out on the
//     same run (one round, two drops);
//   · a second round is released hours later, after the truck came back
//     (1 h 50 min at the least, 5 h 40 min typically);
//   · the guard sometimes releases a batch late, after the truck has left —
//     ten FOs within one minute at 07:53 on 2026-11-13.
//
// So the round comes from the plant trips the tracker records (leaving the
// plant radius → coming back, TRANSPORT_TRIP), with the release time telling
// which trip an FO went out on:
//   1. gps      — the truck was at one of the FO's customers during plant trip N;
//   2. gps      — released while trip N was out, or before it left and after
//                 the trip before it came back (a late batch release lands
//                 on the trip already out);
//   2b. gps     — released, the release time unknown (P01 has none), and the
//                 truck is out now: it rides the trip that is out;
//   3. release  — released, but the truck has not left the plant since:
//                 FOs released less than ROUND_GAP_MIN apart share a round
//                 (an unknown release time joins the first of them);
//   4. plan     — not released yet: the round after everything above.
// The round is decided per FO, never per customer: every stop (customer) of
// one FO is on the same truck load, so they all share its round — a customer
// the truck has not reached yet is still on the round that is out.
// Rounds are numbered over plant trips that carried an FO, so a run to the
// fuel station does not push รอบ 2 to รอบ 3.

const MIN = 60_000;

/** Releases closer than this, with the truck still at the plant, are one round. */
export const ROUND_GAP_MIN = 60;

/**
 * [fos]        the truck's stops: { foId, stopId?, … } (one per FO × customer,
 *              plan/day.js stopsOf); stops of one foId share a round
 * [releaseAt]  stop → epoch ms of its FO's release, or null (not released, or
 *              released at an unknown time)
 * [released]   stop → whether its FO was released (default: releaseAt known)
 * [visitAt]    stop → epoch ms the truck entered that customer, or null
 * [plantTrips] today's plant trips of this truck: { departAt, returnAt|null }
 * [dayStart]   epoch ms of the plan day's midnight; earlier releases (FOs
 *              released the day before) count as released at day start
 *
 * → { rounds: [{ fo, round, source, trip }] in running order, roundCount }
 *   (fo = the stop; trip = the plant trip its FO went out on, when source is gps)
 */
export function assignRounds(fos, { releaseAt, released = (fo) => releaseAt(fo) != null, visitAt, plantTrips = [], dayStart = -Infinity }) {
  const trips = [...plantTrips].sort((a, b) => a.departAt - b.departAt);
  const during = (t) =>
    trips.findIndex((p) => p.departAt <= t && (p.returnAt == null || p.returnAt >= t));
  const firstNotBackBy = (t) => trips.findIndex((p) => p.returnAt == null || p.returnAt > t);
  const outNow = trips.findIndex((p) => p.returnAt == null);

  // One item per FO, carrying all of its stops.
  const byFo = new Map();
  for (const stop of fos) {
    const id = stop.foId ?? stop;
    if (!byFo.has(id)) byFo.set(id, []);
    byFo.get(id).push(stop);
  }
  const items = [...byFo.values()].map((stops) => {
    const rels = stops.map(releaseAt).filter((x) => x != null);
    const rel0 = rels.length ? Math.min(...rels) : null;
    const rel = rel0 == null ? null : Math.max(rel0, dayStart);
    const isReleased = rel0 != null || stops.some(released);
    const visits = stops.map((st) => ({ st, visit: visitAt(st) }));
    // the earliest plant trip the truck was at any of this FO's customers
    const seen = visits.map((v) => (v.visit == null ? -1 : during(v.visit))).filter((i) => i >= 0);
    let trip = seen.length ? Math.min(...seen) : -1;
    if (trip < 0 && rel != null) trip = firstNotBackBy(rel);
    if (trip < 0 && rel == null && isReleased) trip = outNow;
    const source = trip >= 0 ? 'gps' : isReleased ? 'release' : 'plan';
    return { visits, rel, early: rel0 == null || rel0 < dayStart, trip, source };
  });

  // Groups in running order: plant trips first (by departure), then releases
  // waiting at the plant (clustered by time), then the unreleased.
  const groups = [];
  const byTrip = new Map();
  for (const it of items.filter((x) => x.source === 'gps').sort((a, b) => a.trip - b.trip)) {
    if (!byTrip.has(it.trip)) groups.push(byTrip.set(it.trip, []).get(it.trip));
    byTrip.get(it.trip).push(it);
  }
  // An FO released on an earlier day, or at an unknown time, rides with the
  // first of today's releases.
  const relKey = (x) => x.rel ?? -Infinity;
  const waiting = items
    .filter((x) => x.source === 'release')
    .sort((a, b) => (relKey(a) === relKey(b) ? 0 : relKey(a) < relKey(b) ? -1 : 1));
  let last = null;
  waiting.forEach((it, i) => {
    if (i === 0 || (last != null && it.rel - last >= ROUND_GAP_MIN * MIN)) groups.push([]);
    groups.at(-1).push(it);
    if (!it.early) last = it.rel;
  });
  const pending = items.filter((x) => x.source === 'plan');
  if (pending.length) groups.push(pending);

  // Inside a round: where the truck went first, then stop id. (Not release
  // order: a batch released seconds apart says nothing about the drop order.)
  const key = (v) => v.visit ?? Infinity;
  const id = (v) => String(v.st.stopId ?? v.st.foId ?? '');
  const rounds = groups.flatMap((g, i) =>
    g
      .flatMap((x) => x.visits.map((v) => ({ ...v, item: x })))
      .sort((a, b) => key(a) - key(b) || id(a).localeCompare(id(b)))
      .map((v) => ({ fo: v.st, round: i + 1, source: v.item.source, trip: trips[v.item.trip] ?? null })),
  );
  return { rounds, roundCount: groups.length };
}
