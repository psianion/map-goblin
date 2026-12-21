import { describe, expect, it } from 'vitest';
import { flightShape, spiralArc, stairwayFlight, withShown, type Flight, type FlightExtras } from '../../shared/flights';
import type { Level, StairwayChild } from '../../shared/types';
import { blendReach, CURVE_STRIPS, layStairs, RAIL_SHADOW, stepColumns, stepCut, stepRows, stepShades, STEP_LINE, type RailArt, type StairMeshData, type StepArt } from './stairLayout';

/** A mesh's quads, in the order laid: corners, each vertex's shade, its ink alpha, and whether it is ink. */
function quads(m: StairMeshData): { at: Vec[]; raw: number[]; alpha: number[]; ink: boolean }[] {
  const out: { at: Vec[]; raw: number[]; alpha: number[]; ink: boolean }[] = [];
  for (let v = 0; v + 4 <= m.positions.length / 2; v += 4) {
    const at = [0, 1, 2, 3].map((k): Vec => [m.positions[(v + k) * 2], m.positions[(v + k) * 2 + 1]]);
    const raw = m.shades.slice(v * 4, v * 4 + 16);
    out.push({ at, raw, alpha: [0, 1, 2, 3].map((k) => raw[k * 4 + 2]), ink: raw[3] === 1 });
  }
  return out;
}
const sameCorners = (a: readonly Vec[], b: readonly Vec[]) => a.every((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) < 1e-9);

type Vec = [number, number];

/** FA's straight piece: one cell wide, a cell of run painted with five steps, two cells of tile. */
const ART: StepArt = { tile: [1, 2], painted: [0, 0, 1, 1], steps: 5, lip: 0.13, passes: 1 };

const flight = (line: Vec[], width: number, step: number, extra: Partial<Flight> = {}, curve = false): Flight => ({
  ...flightShape(line, width, step, curve)!,
  high: 1,
  low: 0,
  far: 'low',
  shade: 0.4,
  shadeLength: 1,
  toLevel: null,
  ...extra,
});

describe('a step cut from its picture', () => {
  it('keeps its side lines and lip at their painted size and repeats the middle once a cell', () => {
    const cols = stepColumns(3, ART, false);
    // Left line, three middles, right line.
    expect(cols).toHaveLength(5);
    expect((cols[0].a[1] - cols[0].a[0]) * 3).toBeCloseTo(STEP_LINE);
    expect((cols[4].a[1] - cols[4].a[0]) * 3).toBeCloseTo(STEP_LINE);
    // Each middle takes the whole middle of the picture.
    for (const c of cols.slice(1, 4)) expect([c.u[0], c.u[1]]).toEqual([STEP_LINE, 1 - STEP_LINE]);
    // A curve cuts each middle into strips.
    expect(stepColumns(3, ART, true)).toHaveLength(2 + 3 * CURVE_STRIPS);
    const rows = stepRows(ART);
    expect(rows.lipDepth).toBeCloseTo(0.165);
    // One period of the painted steps, its lip (the front line, its shadow and the half of the tread before it) at its end.
    expect((rows.lip[1] - rows.top[0]) * 2).toBeCloseTo(0.2);
    expect((rows.lip[1] - rows.lip[0]) * 2).toBeCloseTo(0.165);
  });

  it('keeps every uv inside the piece’s tile', () => {
    for (const curve of [false, true]) {
      const arc: Vec[] = Array.from({ length: 13 }, (_, k) => [4 * Math.cos(k / 4), 4 * Math.sin(k / 4)]);
      const laid = layStairs(flight(curve ? arc : [[0, 0], [0, 3], [3, 3]], 2.4, 0.5, {}, curve), ART, { tile: [1, 1], painted: [0, 0, 1, 1] });
      for (const mesh of [laid.steps, laid.landings]) {
        if (!mesh) continue;
        for (const v of mesh.uvs) {
          expect(v).toBeGreaterThanOrEqual(-1e-9);
          expect(v).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
      expect(laid.steps!.indices.length % 3).toBe(0);
    }
  });

  it('lays the landing over the landing piece, cut to its outline', () => {
    const f = flight([[0, 0], [0, 3], [3, 3]], 2, 0.5);
    const laid = layStairs(f, ART, { tile: [1, 1], painted: [0, 0, 1, 1] });
    expect(laid.landings).not.toBeNull();
    // A two-cell landing tiled a cell at a time: four cells of two triangles at least.
    expect(laid.landings!.indices.length / 3).toBeGreaterThanOrEqual(8);
    const xs = laid.landings!.positions.filter((_, i) => i % 2 === 0);
    expect(Math.min(...xs)).toBeCloseTo(-1);
    expect(Math.max(...xs)).toBeCloseTo(1);
    // Without a landing piece the landing is ink.
    expect(layStairs(f, ART, null).ink).toHaveLength(1);
  });
});

describe('the shade', () => {
  it('darkens one value a step toward the low end, the first step none, the far step all of it, never inside a step', () => {
    const f = flight([[0, 0], [0, 2]], 1, 0.5, { shade: 0.6 });
    const shades = stepShades(f).map((s) => s.bright);
    expect(shades).toHaveLength(4);
    for (let i = 1; i < shades.length; i++) expect(shades[i]).toBeLessThan(shades[i - 1]);
    // Measured from the start: the first step stands at the floor's brightness, the last takes the whole shade.
    expect(shades[0]).toBe(1);
    expect(shades[3]).toBeCloseTo(0.4);
    // Each shaded step has one shade quad over it, black at that step's value.
    const laid = layStairs(f, null, null);
    const over = quads(laid.steps!).filter((q) => q.ink && f.treads.some((t) => sameCorners(q.at, t.corners)));
    expect(over.map((q) => +q.alpha[0].toFixed(6))).toEqual(shades.slice(1).map((b) => +(1 - b).toFixed(6)));
    for (const q of over) expect(new Set(q.alpha).size).toBe(1);
  });

  it('measures a rising flight from its foot: the foot step takes none, the top all of it', () => {
    const shades = stepShades(flight([[0, 0], [0, 2]], 1, 0.5, { far: 'high', shade: 0.5 }));
    expect(shades[3].lift).toBe(0);
    expect(shades[3].up).toBe(0);
    expect(shades[0].lift).toBeCloseTo(0.15);
    expect(shades[0].up).toBeCloseTo(0.19);
  });

  it('reaches only as far as its length from the far end', () => {
    const f = flight([[0, 0], [0, 4]], 1, 0.5, { shadeLength: 0.25 });
    const shades = stepShades(f).map((s) => s.bright);
    expect(shades.slice(0, 6).every((b) => b === 1)).toBe(true);
    expect(shades[7]).toBeLessThan(1);
  });

  it('lightens the top of a flight rising to the level above instead', () => {
    const f = flight([[0, 0], [0, 2]], 1, 0.5, { far: 'high', shade: 0.5 });
    const shades = stepShades(f);
    expect(shades.every((s) => s.bright === 1)).toBe(true);
    expect(shades[0].lift).toBeCloseTo(0.15);
    expect(shades[0].lift).toBeGreaterThan(shades[3].lift);
  });

  it('lays a ramp past the foot from the last step’s darkness to nothing', () => {
    const laid = layStairs(flight([[0, 0], [0, 2]], 1, 0.5, { shade: 0.6 }), null, null);
    // The ramp is the mesh's last quad: ink at the foot's edge, nothing a step out.
    const ramp = quads(laid.steps!).at(-1)!;
    expect(ramp.alpha.map((v) => +v.toFixed(6))).toEqual([0.6, 0.6, 0, 0]);
    expect(Math.max(...ramp.at.map((p) => p[1]))).toBeCloseTo(2.5);
  });

  it('with no kit, or one laid whole, draws each step as ink', () => {
    const laid = layStairs(flight([[0, 0], [0, 2]], 1, 0.5), null, null);
    expect(laid.ink).toHaveLength(4);
    expect(laid.landings).toBeNull();
  });

  it('lays the shade over every pass of a kit drawn twice, the art itself unshaded', () => {
    const f = flight([[0, 0], [0, 1]], 1, 0.5, { shade: 0.5 });
    const all = quads(layStairs(f, { ...ART, passes: 2 }, null).steps!);
    const art = all.filter((q) => !q.ink);
    const shaded = f.treads[f.treads.length - 1];
    const shadeAt = all.findIndex((q) => q.ink && sameCorners(q.at, shaded.corners));
    // Both passes of art first, every vertex of it as painted; the shade quads after all of it.
    expect(art.length).toBe(2 * art.length / 2);
    expect(shadeAt).toBeGreaterThan(0);
    expect(all.slice(0, shadeAt).some((q) => q.ink && !sameCorners(q.at, shaded.corners) && q.alpha[0] > 0.3)).toBe(false);
    expect(all.map((q) => q.ink).lastIndexOf(false)).toBeLessThan(shadeAt);
    for (const q of art) expect(q.raw.every((v, i) => v === [1, 0, 0, 0][i % 4])).toBe(true);
    // One pass or two, see-through or not, the shade is the same.
    const once = quads(layStairs(f, ART, null).steps!).filter((q) => q.ink && f.treads.some((t) => sameCorners(q.at, t.corners)));
    const twice = all.filter((q) => q.ink && f.treads.some((t) => sameCorners(q.at, t.corners)));
    expect(twice.map((q) => q.alpha[0])).toEqual(once.map((q) => q.alpha[0]));
    const ink = quads(layStairs(f, null, null).steps!).filter((q) => q.ink && f.treads.some((t) => sameCorners(q.at, t.corners)));
    expect(ink.map((q) => q.alpha[0])).toEqual(once.map((q) => q.alpha[0]));
  });
});

describe('a flight between two floors, and the fixes after the first look', () => {
  const levels: Level[] = [{ id: 'up', name: 'First floor', height: 2 }, { id: 'down', name: 'Ground' }];
  const way = (toLevelId: string): StairwayChild => ({ id: 'w', name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 2]]], width: 1, curve: false, step: 0.5, toLevelId });

  it('lightens the rising twin toward the level above and sinks the other into black, step by step', () => {
    const rising = stairwayFlight(way('up'), { levels, levelId: 'down' })!;
    const sinking = stairwayFlight(way('down'), { levels, levelId: 'up' })!;
    expect([rising.far, rising.shade, sinking.far, sinking.shade]).toEqual(['high', 0.88, 'low', 0.88]);
    // High end first: the rising twin's top mixes toward white by 0.3 of the shade, the sinking
    // twin's foot is darkened to 1 − 0.88; each twin's first step takes none.
    const lifts = stepShades(rising).map((s) => s.lift);
    const brights = stepShades(sinking).map((s) => s.bright);
    [0.264, 0.18704, 0.10376, 0].forEach((v, i) => expect(lifts[i]).toBeCloseTo(v, 4));
    [1, 0.65412, 0.37655, 0.12].forEach((v, i) => expect(brights[i]).toBeCloseTo(v, 4));
    expect(stepShades(rising).every((s) => s.bright === 1)).toBe(true);
    expect(stepShades(sinking).every((s) => s.lift === 0)).toBe(true);
  });

  it('lays no ramp past the foot of a twin that goes on down to the level below', () => {
    const sinking = stairwayFlight(way('down'), { levels, levelId: 'up' })!;
    const reach = (m: StairMeshData) => Math.max(...m.positions.filter((_, i) => i % 2 === 1));
    expect(reach(layStairs(sinking, null, null).steps!)).toBeCloseTo(2);
    const own = flight([[0, 0], [0, 2]], 1, 0.5, { shade: 0.6 });
    expect(reach(layStairs(own, null, null).steps!)).toBeCloseTo(2.5);
  });

  it('shades one step at the least when the shade length is at its lowest', () => {
    const shades = stepShades(flight([[0, 0], [0, 2]], 1, 0.5, { shade: 0.6, shadeLength: 0 })).map((s) => s.bright);
    expect(shades.slice(0, 3)).toEqual([1, 1, 1]);
    expect(shades[3]).toBeCloseTo(0.4);
  });

  describe('cut on the middle floor of a stairwell', () => {
    const levels3: Level[] = [{ id: 'up', name: 'Second floor', height: 4 }, { id: 'mid', name: 'First floor', height: 2 }, { id: 'down', name: 'Ground' }];
    const four = (toLevelId: string): StairwayChild => ({ ...way(toLevelId), contours: [[[0, 0], [0, 4]]] });
    const inkAlphas = (m: StairMeshData, f: Flight) => quads(m).filter((q) => q.ink && f.treads.some((t) => sameCorners(q.at, t.corners))).map((q) => q.alpha[0]);

    it('shades the arriving flight to its full dark at the cut, its first step none', () => {
      const whole = stairwayFlight(four('down'), { levels: levels3, levelId: 'mid' })!;
      const cut = withShown(whole, 0, 2);
      const laid = layStairs(cut, null, null);
      // Its top four steps only, as ink; the shade quads over them: none on the first, all of it on the last.
      expect(laid.ink).toHaveLength(4);
      expect(laid.ink.every((s) => s.outline.every((p) => p[1] <= 2 + 1e-9))).toBe(true);
      const alphas = inkAlphas(laid.steps!, cut);
      expect(alphas).toHaveLength(3);
      expect(alphas.at(-1)).toBeCloseTo(0.88);
      expect(stepShades({ ...cut, treads: cut.treads.slice(0, 4) })[0].bright).toBe(1);
    });

    it('lifts the flight going up to its full light at the cut, its foot none', () => {
      const whole = stairwayFlight(four('up'), { levels: levels3, levelId: 'mid' })!;
      const cut = withShown(whole, 2, 4);
      const shades = stepShades({ ...cut, treads: cut.treads.slice(4) });
      expect(shades[0].lift).toBeCloseTo(0.264);
      expect(shades.at(-1)!.lift).toBe(0);
      // Its foot stands on this level: the ramp past it is laid, and nothing past the cut.
      const laid = layStairs(cut, null, null);
      expect(laid.ink.every((s) => s.outline.every((p) => p[1] >= 2 - 1e-9))).toBe(true);
    });

    it('lays a flight that shows all exactly as before, and a cut one fewer quads', () => {
      const whole = stairwayFlight(four('down'), { levels: levels3, levelId: 'mid' })!;
      expect(withShown(whole, 0, 4)).toBe(whole);
      const all = layStairs(whole, ART, null);
      const part = layStairs(withShown(whole, 0, 2), ART, null);
      expect(part.steps!.indices.length).toBeLessThan(all.steps!.indices.length);
    });

    it('ends its railings at the cut, with a post there', () => {
      const whole = { ...stairwayFlight(four('down'), { levels: levels3, levelId: 'mid' })!, rails: { left: true, right: false } };
      const laid = layStairs(withShown(whole, 0, 2), ART, null, RAIL);
      const ys = laid.rails!.positions.filter((_, i) => i % 2 === 1);
      expect(Math.max(...ys)).toBeCloseTo(2);
      const posts = laid.posts!.positions.filter((_, i) => i % 2 === 1);
      // Two posts, one each end: at the top and at the cut.
      expect(posts.length).toBe(8);
      expect(Math.max(...posts)).toBeGreaterThan(1.9);
    });
  });

  it('gives a landing the kit’s side line along its outer edges, shaded as the landing is', () => {
    const f = flight([[0, 0], [0, 3], [3, 3]], 2, 0.5, { shade: 0.6 });
    // The art's vertices (not ink), with their u.
    const artU = (m: StairMeshData) => m.uvs.filter((_, i) => i % 2 === 0).filter((_, v) => m.shades[v * 4 + 3] === 0);
    const without = artU(layStairs(f, ART, null).steps!);
    const laid = artU(layStairs(f, ART, { tile: [1, 1], painted: [0, 0, 1, 1] }).steps!);
    // Every edge of the square landing but the two the runs meet: two side lines (quads).
    expect((laid.length - without.length) / 4).toBe(2);
    // Their u lies in the step picture's side column.
    for (const v of laid.slice(without.length)) expect(v).toBeLessThanOrEqual(STEP_LINE + 1e-9);
  });

  it('keeps the tread before the front line at its painted depth on a deep step, stretching only the plain top', () => {
    const laid = layStairs(flight([[0, 0], [0, 1]], 1, 1), ART, null);
    const rows = stepRows(ART);
    // The quad holding the rows just before the line is as deep as painted, not a cell deep.
    const ys = laid.steps!.positions.filter((_, i) => i % 2 === 1);
    const vs = laid.steps!.uvs.filter((_, i) => i % 2 === 1);
    const lipStart = ys[vs.findIndex((v) => Math.abs(v - rows.lip[0]) < 1e-9)];
    expect(1 - lipStart).toBeCloseTo(rows.lipDepth, 6);
  });
});

describe('the step shadow, cut three ways', () => {
  /** A kit that says where its line ends and ships its shadow, a sample a row: its line 0.015 deep, its painted shadow 0.115. */
  const KIT: StepArt = { ...ART, lip: 0.13, line: 0.21, shadow: [0.6, 0.45, 0.3, 0.18, 0.08, 0.02, 0], shadowStep: 0.115 / 6 };
  const f = (stepShadow?: number) => flight([[0, 0], [0, 1]], 1, 0.5, { shade: 0, ...(stepShadow !== undefined && { stepShadow }) });
  /** How deep the shadow quads reach from a step's high edge, for the first step. */
  const shadowReach = (stepShadow?: number) => {
    const fl = f(stepShadow);
    const qs = quads(layStairs(fl, KIT, null).steps!).filter((q) => q.ink && q.alpha.some((a) => a > 0) && q.at.every((p) => p[1] <= 0.5 + 1e-9));
    return qs.length === 0 ? 0 : Math.max(...qs.flatMap((q) => q.at.map((p) => p[1])));
  };

  it('cuts the step into tread, front line and shadow, the line always its painted depth', () => {
    const cut = stepCut(KIT)!;
    expect(cut.lineDepth).toBeCloseTo(0.015);
    expect(cut.shadowDepth).toBeCloseTo(0.115);
    for (const depth of [0.2, 0.5, 1]) {
      const laid = layStairs(flight([[0, 0], [0, 1]], 1, depth, { shade: 0 }), KIT, null);
      const ys = laid.steps!.positions.filter((_, i) => i % 2 === 1);
      const vs = laid.steps!.uvs.filter((_, i) => i % 2 === 1);
      // The line's quads: their top edge is the line's depth from the step's front.
      const lineTop = ys[vs.findIndex((v) => Math.abs(v - cut.line[0]) < 1e-9)];
      expect(depth - (lineTop % depth || depth)).toBeCloseTo(0.015, 6);
    }
    expect(stepCut(ART)).toBeNull();
  });

  it('draws the shadow its painted depth undialled, none at 0, and as deep as it may go at 1', () => {
    expect(shadowReach()).toBeCloseTo(0.115, 6);
    expect(shadowReach(0)).toBe(0);
    // The whole step but its line and a little tread.
    expect(shadowReach(1)).toBeCloseTo(0.5 - 0.015 - 0.025, 6);
    expect(shadowReach(0.5)).toBeCloseTo(0.25, 6);
  });

  it('draws the shadow as one smooth ramp: the strip’s samples in order, monotonic, no jumps between quads', () => {
    const fl = f(0.6);
    const qs = quads(layStairs(fl, KIT, null).steps!).filter((q) => q.ink && q.at.every((p) => p[1] <= 0.5 + 1e-9) && !sameCorners(q.at, fl.treads[0].corners));
    // Each quad runs from one sample to the next; the next quad starts where the last ended.
    for (let i = 0; i + 1 < qs.length; i++) {
      expect(qs[i].alpha[2]).toBeCloseTo(qs[i + 1].alpha[0], 9);
      expect(qs[i].alpha[0]).toBeGreaterThanOrEqual(qs[i].alpha[2]);
    }
  });

  it('gives an ink flight the same shadow in code, a ramp to nothing', () => {
    const qs = quads(layStairs(f(0.3), null, null).steps!).filter((q) => q.ink && q.alpha[0] > 0 && q.alpha[2] === 0 && q.at.every((p) => p[1] <= 0.5 + 1e-9));
    expect(qs.length).toBe(1);
    expect(Math.max(...qs[0].at.map((p) => p[1]))).toBeCloseTo(0.15, 6);
  });
});

/** A mesh's vertices: where, their uv, and their four shade values. */
const verts = (m: StairMeshData) =>
  Array.from({ length: m.positions.length / 2 }, (_, v) => ({ p: [m.positions[v * 2], m.positions[v * 2 + 1]] as Vec, uv: [m.uvs[v * 2], m.uvs[v * 2 + 1]] as Vec, sh: m.shades.slice(v * 4, v * 4 + 4) }));

/** FA's railing as measured: a bar two cells long and 0.09 thick down the middle of its tile, and a post 0.18 square. */
const BAR: RailArt = { tile: [1, 2], painted: [0.455, 0, 0.545, 2] };
const POST: RailArt = { tile: [1, 1], painted: [0.41, 0.41, 0.59, 0.59] };
const RAIL = { bar: BAR, post: POST };

const shaped = (line: Vec[], width: number, step: number, curve: boolean, extras: FlightExtras, extra: Partial<Flight> = {}): Flight => ({
  ...flightShape(line, width, step, curve, extras)!,
  high: 1,
  low: 0,
  far: 'low',
  shade: 0.6,
  shadeLength: 1,
  toLevel: null,
  ...extra,
});

describe('railings', () => {
  it('lays a straight flight’s rail along its side as thick as painted, a post at each end, its shadow inside it', () => {
    const f = flight([[0, 0], [0, 2]], 1, 0.5, { rails: { left: true, right: false } });
    const laid = layStairs(f, ART, null, RAIL);
    // Left of travel down the flight (y down) is +x: the bar from x 0.5 in by its 0.09.
    const bar = verts(laid.rails!).filter((v) => v.sh[3] === 0);
    expect(Math.max(...bar.map((v) => v.p[0]))).toBeCloseTo(0.5, 9);
    expect(Math.min(...bar.map((v) => v.p[0]))).toBeCloseTo(0.41, 9);
    expect(Math.min(...bar.map((v) => v.p[1]))).toBeCloseTo(0, 9);
    expect(Math.max(...bar.map((v) => v.p[1]))).toBeCloseTo(2, 9);
    // The shadow: inside the bar, a ramp from dark to nothing RAIL_SHADOW deep.
    const shadow = verts(laid.rails!).filter((v) => v.sh[3] === 1);
    expect(Math.min(...shadow.map((v) => v.p[0]))).toBeCloseTo(0.41 - RAIL_SHADOW, 9);
    for (const v of shadow) expect(v.sh[2] > 0).toBe(Math.abs(v.p[0] - 0.41) < 1e-9);
    // Two posts, centred on the bar's middle line at its two ends.
    const posts = verts(laid.posts!);
    expect(posts).toHaveLength(8);
    const centres = [0, 1].map((k) => posts.slice(k * 4, k * 4 + 4).reduce((s, v) => [s[0] + v.p[0] / 4, s[1] + v.p[1] / 4], [0, 0]));
    expect(centres[0][0]).toBeCloseTo(0.455, 9);
    expect(centres.map((c) => +c[1].toFixed(9)).sort()).toEqual([0, 2]);
    // No rail on the right, and none at all without the switch.
    expect(bar.every((v) => v.p[0] > 0)).toBe(true);
    const bare = layStairs(flight([[0, 0], [0, 2]], 1, 0.5), ART, null, RAIL);
    expect([bare.rails, bare.posts]).toEqual([null, null]);
  });

  it('lays a rail set to a width that thick, its outer edge still on the side, its posts scaled with it and its art not stretched along it', () => {
    const painted = layStairs(flight([[0, 0], [0, 2]], 1, 0.5, { rails: { left: true, right: false } }), ART, null, RAIL);
    const laid = layStairs(flight([[0, 0], [0, 2]], 1, 0.5, { rails: { left: true, right: false, width: 0.27 } }), ART, null, RAIL);
    const bar = verts(laid.rails!).filter((v) => v.sh[3] === 0);
    expect(Math.max(...bar.map((v) => v.p[0]))).toBeCloseTo(0.5, 9);
    expect(Math.min(...bar.map((v) => v.p[0]))).toBeCloseTo(0.23, 9);
    // The art runs along the rail as at its painted thickness: the same pieces, the same uvs.
    const paintedBar = verts(painted.rails!).filter((v) => v.sh[3] === 0);
    expect(bar.map((v) => v.uv)).toEqual(paintedBar.map((v) => v.uv));
    expect(bar.map((v) => +v.p[1].toFixed(9))).toEqual(paintedBar.map((v) => +v.p[1].toFixed(9)));
    // The shadow starts inside the wider bar.
    const shadow = verts(laid.rails!).filter((v) => v.sh[3] === 1);
    expect(Math.min(...shadow.map((v) => v.p[0]))).toBeCloseTo(0.23 - RAIL_SHADOW, 9);
    // The posts three times their painted 0.18, on the wider bar's middle line.
    const posts = verts(laid.posts!);
    expect(posts).toHaveLength(8);
    const first = posts.slice(0, 4);
    expect(Math.max(...first.map((v) => v.p[0])) - Math.min(...first.map((v) => v.p[0]))).toBeCloseTo(0.54, 9);
    expect(first.reduce((s, v) => s + v.p[0] / 4, 0)).toBeCloseTo(0.365, 9);
  });

  it('repeats the bar’s middle a whole number of times within a few percent of its painted size, its ends only at the rail’s ends', () => {
    const f = flight([[0, 0], [0, 3]], 1, 0.5, { rails: { left: true, right: true } });
    const all = verts(layStairs(f, ART, null, RAIL).rails!);
    const art = Array.from({ length: all.length / 4 }, (_, k) => all.slice(k * 4, k * 4 + 4)).filter((q) => q[0].sh[3] === 0);
    expect(art.length).toBeGreaterThan(0);
    for (const q of art) {
      // Along the bar: its painted cells (v over a two-cell tile) against the world's.
      const [v0, v1] = [q[0].uv[1] * 2, q[1].uv[1] * 2];
      const world = Math.abs(q[1].p[1] - q[0].p[1]);
      expect(Math.abs(world / Math.abs(v1 - v0) - 1)).toBeLessThan(0.05);
      // The art's ends (its first and last 0.05) lie only at the rail's two ends.
      const ys = q.map((x) => x.p[1]);
      if (Math.min(v0, v1) < 0.05 - 1e-9) expect(Math.min(...ys)).toBeCloseTo(0, 9);
      if (Math.max(v0, v1) > 1.95 + 1e-9) expect(Math.max(...ys)).toBeCloseTo(3, 9);
    }
  });

  it('runs a spiral’s rails round its true curve, the outer and the inner, either way it turns', () => {
    for (const sweep of [300, -300]) {
      const spiral = { cx: 0, cy: 0, inner: 1, start: 0, sweep };
      const arc = spiralArc(spiral, 2);
      // Left of travel is outward on a clockwise turn, inward on the other.
      const outer = sweep > 0 ? { left: true, right: false } : { left: false, right: true };
      const inner = sweep > 0 ? { left: false, right: true } : { left: true, right: false };
      for (const [rails, r] of [[outer, 3], [inner, 1]] as const) {
        const f = shaped([], 2, 0.4, true, { arc }, { rails });
        const laid = layStairs(f, ART, null, RAIL);
        const bar = verts(laid.rails!).filter((v) => v.sh[3] === 0);
        const radii = bar.map((v) => Math.hypot(v.p[0], v.p[1]));
        // The bar's edge on the side, round to well under a pixel; its other edge 0.09 toward the steps.
        const edge = radii.filter((x) => Math.abs(x - r) < 0.01);
        const inside = radii.filter((x) => Math.abs(x - (r === 3 ? 2.91 : 1.09)) < 0.01);
        expect(edge.length + inside.length).toBe(radii.length);
        expect(Math.min(...edge.map((x) => Math.abs(x - r)))).toBeLessThan(1e-6);
        // Posts at its two ends only: a curve has no sharp bend.
        expect(verts(laid.posts!)).toHaveLength(8);
      }
    }
  });

  it('cuts a curved step along its depth so its rim is round, and lays a straight flight as before', () => {
    const arc = spiralArc({ cx: 0, cy: 0, inner: 1, start: 0, sweep: 180 }, 2);
    const f = shaped([], 2, 1, true, { arc });
    const art = quads(layStairs(f, ART, null).steps!).filter((q) => !q.ink);
    // Each quad's edge along the rim: a one-cell step at a three-cell radius sags 0.09 between its
    // corners; cut along its depth, no edge of it sags a hundredth.
    let sag = 0;
    for (const q of art) {
      const onRim = q.at.filter((p) => Math.hypot(p[0], p[1]) > 2.99);
      if (onRim.length !== 2) continue;
      sag = Math.max(sag, 3 - Math.hypot((onRim[0][0] + onRim[1][0]) / 2, (onRim[0][1] + onRim[1][1]) / 2));
    }
    expect(sag).toBeGreaterThan(0);
    expect(sag).toBeLessThan(0.01);
    const straight = flight([[0, 0], [0, 2]], 1, 0.5);
    expect(quads(layStairs({ ...straight, blend: 0 }, ART, null).steps!).length).toBe(quads(layStairs(straight, ART, null).steps!).length);
  });

  it('follows a hand-widened step’s own edge, with a cross piece and a post at each corner where the width jumps', () => {
    const f = shaped([[0, 0], [0, 2]], 1, 1, false, { widths: [0, 2] }, { rails: { left: true, right: false } });
    const laid = layStairs(f, ART, null, RAIL);
    const bar = verts(laid.rails!).filter((v) => v.sh[3] === 0);
    // The first step's side at x 0.5, the second's at x 1, the cross piece between at y 1.
    expect(bar.some((v) => Math.abs(v.p[0] - 0.5) < 1e-9 && v.p[1] < 1)).toBe(true);
    expect(bar.some((v) => Math.abs(v.p[0] - 1) < 1e-9 && v.p[1] > 1)).toBe(true);
    expect(verts(laid.posts!)).toHaveLength(16);
  });

  it('darkens the rail and its posts step by step with the flight, and fades neither', () => {
    const f = flight([[0, 0], [0, 2]], 1, 0.5, { rails: { left: true, right: false }, blend: 3 });
    const laid = layStairs(f, ART, null, RAIL);
    const shades = stepShades(f);
    for (const v of verts(laid.rails!).filter((x) => x.sh[3] === 0)) expect(v.sh[0]).toBe(1);
    for (const q of quads(laid.rails!).filter((x) => !x.ink)) {
      const y = (q.at[0][1] + q.at[2][1]) / 2;
      const i = Math.min(3, Math.floor(y / 0.5));
      expect(q.raw[1]).toBeCloseTo(shades[i].bright - 1, 9);
    }
    const foot = verts(laid.posts!).filter((v) => v.p[1] > 1.5);
    for (const v of foot) expect(v.sh[1]).toBeCloseTo(-0.4, 9);
  });
});

describe('the start blends into the floor', () => {
  it('fades every vertex in from nothing at the start to full at the blend’s end, and leaves it full past it', () => {
    const f = flight([[0, 0], [0, 2]], 1, 0.5, { blend: 1 });
    expect(blendReach(f)).toBeCloseTo(0.5);
    const all = verts(layStairs(f, ART, null).steps!);
    for (const v of all) expect(v.sh[0]).toBeCloseTo(Math.min(1, v.p[1] / 0.5), 9);
    expect(all.some((v) => v.p[1] === 0 && v.sh[0] === 0)).toBe(true);
    expect(all.some((v) => Math.abs(v.p[1] - 0.5) < 1e-9 && v.sh[0] === 1)).toBe(true);
    // Part of a step: the ramp ends inside it, and a vertex stands there.
    const half = verts(layStairs({ ...f, blend: 1.5 }, ART, null).steps!);
    expect(half.some((v) => Math.abs(v.p[1] - 0.75) < 1e-9 && Math.abs(v.sh[0] - 1) < 1e-9)).toBe(true);
    // None: today's hard edge.
    for (const v of verts(layStairs({ ...f, blend: 0 }, ART, null).steps!)) expect(v.sh[0]).toBe(1);
  });

  it('blends a rising flight at its foot, and brightens an opaque kit’s art toward the top with no white over it', () => {
    const f = flight([[0, 0], [0, 2]], 1, 0.5, { far: 'high', shade: 0.88, blend: 1 });
    const steps = verts(layStairs(f, ART, null).steps!);
    for (const v of steps) expect(v.sh[0]).toBeCloseTo(Math.min(1, (2 - v.p[1]) / 0.5), 9);
    const art = steps.filter((v) => v.sh[3] === 0);
    const top = art.filter((v) => v.p[1] < 0.5);
    expect(Math.min(...top.map((v) => v.sh[1]))).toBeCloseTo(0.38 * 0.88, 9);
    expect(steps.some((v) => v.sh[3] === 1 && v.sh[1] === 1)).toBe(false);
    // A see-through kit keeps the white.
    const overlay = verts(layStairs(f, { ...ART, passes: 2 }, null).steps!);
    expect(overlay.some((v) => v.sh[3] === 1 && v.sh[1] === 1 && v.sh[2] > 0)).toBe(true);
    expect(overlay.filter((v) => v.sh[3] === 0).every((v) => v.sh[1] === 0)).toBe(true);
  });
});
