// Where two flights between floors lie over each other on one level: the middle floor of a
// stairwell, where the flight arriving from below (on this level it leads below, D) and the flight
// going on up (it leads above, U) share a footprint. Each then shows only its part
// (`Flight.shown`): D its top, U its foot, both the end that stands on this level, ending on one
// step edge with nothing drawn across it. A stairway with no such partner shows whole.
//
// U's shared stretch is its steps, counted from its top, whose middles lie inside D's whole
// footprint; D's, its steps counted from its foot inside U's. With none on either there is no cut.
// The cut is at the middle of D's shared stretch: D ends at its step edge nearest there, U starts
// at its own step edge nearest that one, so where their edges meet they meet exactly (no gap, no
// step drawn twice). A flight with several partners takes the one it shares the most with.
//
// The Shown dial (`StairwayChild.shown`) sets a flight's part by hand instead, partner or none.

import { inFlight, stepEdgesAlong, type Flight, type Tread } from './flights';

type Vec = [number, number];

/** A stretch of a flight's line, distances from its high end. */
export interface Span {
  from: number;
  to: number;
}

/** How many level cut searches were made. Tests read it. */
export const cutWork = { searches: 0 };

const middle = (t: Tread): Vec => [(t.corners[0][0] + t.corners[1][0] + t.corners[2][0] + t.corners[3][0]) / 4, (t.corners[0][1] + t.corners[1][1] + t.corners[2][1] + t.corners[3][1]) / 4];

/** The one of `items` scoring least; the first of equals. Null with none. */
function least<T>(items: readonly T[], score: (t: T) => number): T | null {
  let best: T | null = null;
  let at = Infinity;
  for (const t of items) {
    const v = score(t);
    if (v < at - 1e-9) {
      best = t;
      at = v;
    }
  }
  return best;
}

/**
 * Where the pair U (leading above) and D (leading below) on one level is cut: U's first shown
 * edge and D's last, each keeping a step and giving one up, and how long their shared stretches
 * are together. Null where they share no step.
 */
export function cutPair(u: Flight, d: Flight): { u: number; d: number; shared: number } | null {
  const nu = u.treads.length;
  const nd = d.treads.length;
  if (nu < 2 || nd < 2) return null;
  let ku = 0;
  while (ku < nu && inFlight(d, ...middle(u.treads[ku]))) ku++;
  let kd = 0;
  while (kd < nd && inFlight(u, ...middle(d.treads[nd - 1 - kd]))) kd++;
  if (ku === 0 || kd === 0) return null;
  const shared = { from: d.treads[nd - kd].from, to: d.treads[nd - 1].to };
  const half = (shared.from + shared.to) / 2;
  const de = least(
    stepEdgesAlong(d).filter((e) => e.s >= d.treads[0].to - 1e-6 && e.s <= d.treads[nd - 1].from + 1e-6),
    (e) => Math.abs(e.s - half),
  );
  if (!de) return null;
  const ue = least(
    stepEdgesAlong(u).filter((e) => e.s >= u.treads[0].to - 1e-6 && e.s <= Math.min(u.treads[nu - 1].from, u.treads[ku - 1].to) + 1e-6),
    (e) => Math.hypot(e.at[0] - de.at[0], e.at[1] - de.at[1]),
  );
  if (!ue) return null;
  return { u: ue.s, d: de.s, shared: shared.to - shared.from + (u.treads[ku - 1].to - u.treads[0].from) };
}

/** The cuts on one level, from its visible stairways leading to other levels: by id, the stretch each cut one shows. */
export function levelCuts(ways: readonly { id: string; flight: Flight }[]): Map<string, Span> {
  const out = new Map<string, Span>();
  const ups = ways.filter((w) => w.flight.toLevel === 'above');
  const downs = ways.filter((w) => w.flight.toLevel === 'below');
  if (ups.length === 0 || downs.length === 0) return out;
  cutWork.searches++;
  const pairs: { u: (typeof ways)[number]; d: (typeof ways)[number]; cut: NonNullable<ReturnType<typeof cutPair>> }[] = [];
  for (const u of ups) {
    for (const d of downs) {
      const cut = cutPair(u.flight, d.flight);
      if (cut) pairs.push({ u, d, cut });
    }
  }
  pairs.sort((a, b) => b.cut.shared - a.cut.shared);
  for (const { u, d, cut } of pairs) {
    if (out.has(u.id) || out.has(d.id)) continue;
    out.set(d.id, { from: 0, to: cut.d });
    out.set(u.id, { from: cut.u, to: u.flight.length });
  }
  return out;
}

/**
 * The stretch a flight leading to another level shows by its Shown dial: `share` of it measured
 * from the end on its level (the top of one leading below, the foot of one leading above), to the
 * step edge nearest, one step at the least. Null for a flight on its own level.
 */
export function dialSpan(f: Flight, share: number): Span | null {
  const n = f.treads.length;
  if (!f.toLevel || n === 0) return null;
  const s = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 1;
  const edges = stepEdgesAlong(f);
  if (f.toLevel === 'below') {
    const to = least(edges.filter((e) => e.s >= f.treads[0].to - 1e-6), (e) => Math.abs(e.s - s * f.length));
    return { from: 0, to: to ? to.s : f.length };
  }
  const from = least(edges.filter((e) => e.s <= f.treads[n - 1].from + 1e-6), (e) => Math.abs(e.s - (1 - s) * f.length));
  return { from: from ? from.s : 0, to: f.length };
}
