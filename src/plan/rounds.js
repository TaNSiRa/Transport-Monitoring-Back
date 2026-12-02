// Which round (รอบ 1, รอบ 2, …) each FO of a truck belongs to.
//
// SOI8 has no round number. What it has is fo_complete_time — the moment the
// gate guard presses "Release" for the FO (P03_release_FO_page). In a year of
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
//   1. gps      — the truck was at the FO's customer during plant trip N;
//   2. gps      — released while trip N was out, or before it left and after
//                 the trip before it came back (a late batch release lands
//                 on the trip already out);
//   3. release  — released, but the truck has not left the plant since:
//                 FOs released less than ROUND_GAP_MIN apart share a round;
//   4. plan     — not released yet: the round after everything above.
// Rounds are numbered over plant trips that carried an FO, so a run to the
// fuel station does not push รอบ 2 to รอบ 3.

const MIN = 60_000;

/** Releases closer than this, with the truck still at the plant, are one round. */
export const ROUND_GAP_MIN = 60;

/**
 * [fos]        the truck's FOs: { foId, … }
 * [releaseAt]  fo → epoch ms of its release, or null (not released yet)
 * [visitAt]    fo → epoch ms the truck entered that FO's customer, or null
 * [plantTrips] today's plant trips of this truck: { departAt, returnAt|null }
 * [dayStart]   epoch ms of the plan day's midnight; earlier releases (FOs
 *              released the day before) count as released at day start
 *
 * → { rounds: [{ fo, round, source, trip }] in running order, roundCount }
 *   (trip = the plant trip the FO went out on, when source is gps)
 */
export function assignRounds(fos, { releaseAt, visitAt, plantTrips = [], dayStart = -Infinity }) {
  const trips = [...plantTrips].sort((a, b) => a.departAt - b.departAt);
  const during = (t) =>
    trips.findIndex((p) => p.departAt <= t && (p.returnAt == null || p.returnAt >= t));
  const firstNotBackBy = (t) => trips.findIndex((p) => p.returnAt == null || p.returnAt > t);

  const items = fos.map((fo) => {
    const rel0 = releaseAt(fo);
    const rel = rel0 == null ? null : Math.max(rel0, dayStart);
    const visit = visitAt(fo);
    let trip = visit == null ? -1 : during(visit);
    if (trip < 0 && rel != null) trip = firstNotBackBy(rel);
    const source = trip >= 0 ? 'gps' : rel != null ? 'release' : 'plan';
    return { fo, rel, early: rel0 != null && rel0 < dayStart, visit, trip, source };
  });

  // Groups in running order: plant trips first (by departure), then releases
  // waiting at the plant (clustered by time), then the unreleased.
  const groups = [];
  const byTrip = new Map();
  for (const it of items.filter((x) => x.source === 'gps').sort((a, b) => a.trip - b.trip)) {
    if (!byTrip.has(it.trip)) groups.push(byTrip.set(it.trip, []).get(it.trip));
    byTrip.get(it.trip).push(it);
  }
  // An FO released on an earlier day rides with the first of today's releases.
  const waiting = items.filter((x) => x.source === 'release').sort((a, b) => a.rel - b.rel);
  let last = null;
  waiting.forEach((it, i) => {
    if (i === 0 || (last != null && it.rel - last >= ROUND_GAP_MIN * MIN)) groups.push([]);
    groups.at(-1).push(it);
    if (!it.early) last = it.rel;
  });
  const pending = items.filter((x) => x.source === 'plan');
  if (pending.length) groups.push(pending);

  // Inside a round: where the truck went first, then FO id. (Not release
  // order: a batch released seconds apart says nothing about the drop order.)
  const key = (x) => x.visit ?? Infinity;
  const rounds = groups.flatMap((g, i) =>
    g
      .sort((a, b) => key(a) - key(b) || (a.fo.stopId ?? a.fo.foId).localeCompare(b.fo.stopId ?? b.fo.foId))
      .map((x) => ({ fo: x.fo, round: i + 1, source: x.source, trip: trips[x.trip] ?? null })),
  );
  return { rounds, roundCount: groups.length };
}
