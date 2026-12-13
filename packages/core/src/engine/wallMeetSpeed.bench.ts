// What finding where drawn walls meet costs: a layer of about 200 drawn walls in two continuous
// sets and one hand-set stone set, many ending on one another or on a floor ring and some sharing
// ends, and a layer of as many walls with no two near each other. Medians, ms: the joint planning
// alone, and the whole `renderNodeWalls` call, cold (the first call in fresh modules) and warm
// (the same call again with nothing changed).
//
//   pnpm --filter @dnd/core exec vitest run --mode bench src/engine/wallMeetSpeed.bench.ts
//
// Never part of `pnpm -r check`: the count that guards it there is in wallJoints.test.ts.
import { it, vi } from 'vitest';

vi.mock('../assets/textureLoader', async (orig) => (await import('../testing/caveSpeed')).mockTextureLoader(await orig<object>()));

import type { ManifestEntry } from './packManifest';
import type { DungeonStyle, WallSegment } from '../store/types';
import type { Polygon } from '../types/geometry';

const WOOD = 'Speed_Wood';
const TAN = 'Speed_Tan';
const STONE = 'Speed_Stone';

function set(id: string, tags: string[], joints: boolean): Record<string, ManifestEntry> {
  const piece = (stem: string, pieceType: string, w: number, extra: Partial<ManifestEntry> = {}): [string, ManifestEntry] => [
    `${id}_${stem}`,
    { type: 'wall', material: `${id}_${stem}`, gridSize: `${Math.round(w / 200)}x1`, pieceType, variant: 'A', frame: { x: 0, y: 0, w, h: 200 }, set: id, tags: [], ...extra },
  ];
  return Object.fromEntries([
    piece('Straight_3x1', 'straight', 600, { contentRect: { x: 0, y: 66, w: 600, h: 68 }, tags }),
    piece('Straight_2x1', 'straight', 400, { contentRect: { x: 0, y: 66, w: 400, h: 68 }, tags }),
    piece('Straight_1x1', 'straight', 200, { contentRect: { x: 0, y: 66, w: 200, h: 68 }, tags }),
    piece('Corner_A_1x1', 'corner', 200),
    piece('Ending_A_1x1', 'ending', 200),
    ...(joints ? [piece('Joint_A_1x1', 'joint', 200, { tags: ['cross'] }), piece('Joint_B_1x1', 'joint', 200, { tags: ['tee'] })] : []),
  ]);
}

const wall = (id: string, points: [number, number][], textureSetId: string, width?: number): WallSegment =>
  ({ id, points, wallType: 'normal', direction: 'both', color: '#000', roughness: 0, textureSetId, ...(width !== undefined && { width }) }) as WallSegment;

const SETS = [WOOD, TAN, STONE];

/** About 200 walls: bars, stems ending on them, walls ending on the floor ring, L pairs sharing an end, and loners. */
function meetingLayer(): { walls: WallSegment[]; rings: Polygon[] } {
  const walls: WallSegment[] = [];
  const pick = (k: number) => SETS[k % SETS.length];
  for (let r = 0; r < 8; r++) {
    const y = 10 + r * 10;
    walls.push(wall(`bar${r}`, [[10, y], [190, y]], pick(r), r % 2 ? 0.8 : undefined));
    for (let k = 0; k < 10; k++) {
      const x = 15 + k * 17;
      // Stems ending on the bar, some square, some slanted.
      walls.push(wall(`stem${r}_${k}`, [[x + (k % 3 === 0 ? 3 : 0), y + 6], [x, y]], pick(r + k)));
    }
  }
  // Walls ending on the floor ring's left edge.
  for (let k = 0; k < 20; k++) walls.push(wall(`ring${k}`, [[6, 5 + k * 4.5], [0, 5 + k * 4.5]], pick(k)));
  // L pairs sharing an end, under the ring's bottom.
  for (let k = 0; k < 20; k++) {
    const x = 5 + k * 9;
    walls.push(wall(`la${k}`, [[x, 110], [x + 4, 110]], pick(k)), wall(`lb${k}`, [[x + 4, 110], [x + 4, 114]], pick(k + (k % 2))));
  }
  // Loners.
  for (let k = 0; k < 20; k++) walls.push(wall(`lone${k}`, [[5 + k * 9, 120], [9 + k * 9, 123]], pick(k)));
  return { walls, rings: [[[0, 0], [200, 0], [200, 100], [0, 100]]] };
}

/** As many walls, no two near each other. */
function apartLayer(): { walls: WallSegment[]; rings: Polygon[] } {
  const walls: WallSegment[] = [];
  for (let k = 0; k < 200; k++) {
    const x = (k % 20) * 10;
    const y = Math.floor(k / 20) * 10 + 200;
    walls.push(wall(`apart${k}`, [[x, y], [x + 5, y + 2]], SETS[k % SETS.length]));
  }
  return { walls, rings: [] };
}

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function fresh() {
  vi.resetModules();
  const seed = await import('../testing/seedCatalog');
  const renderer = await import('./wallNodeRenderer');
  const joints = await import('./wallJoints');
  const look = await import('../shared/wallLook');
  const layout = await import('./wallLayout');
  const pixi = await import('pixi.js');
  seed.seedPack('speed-walls', { ...set(WOOD, ['continuous'], true), ...set(TAN, ['continuous', 'colored'], false), ...set(STONE, [], false) });
  return { renderer, joints, look, layout, pixi };
}

type Mods = Awaited<ReturnType<typeof fresh>>;

const style = { wallTextureSetId: WOOD, wallTextureTint: '#884422', wallWidth: 0.5 } as DungeonStyle;
const ringStyle = { ...style, wallTextureSetId: TAN, wallWidth: 0.8 } as DungeonStyle;

/**
 * The joint planning as the renderer runs it: the spines it searches, then the searches. The
 * tees and crosses among the continuous set that ships joint pieces, then where every wall's
 * ends meet another wall (findWallMeetings).
 */
function plan(m: Mods, layer: { walls: WallSegment[]; rings: Polygon[] }): void {
  const all = layer.walls.map((w) => {
    const l = m.look.standaloneWallLook(w, style);
    return { points: w.points, setId: l.setId!, width: l.width, closed: m.layout.isClosedSpine(w.points) };
  });
  const rings = layer.rings.map((r) => ({ points: r, setId: TAN, width: 0.8, closed: true, ring: true }));
  m.joints.findWallJoints([...all.filter((s) => m.renderer.isContinuousSet(s.setId)), ...rings], []);
  m.joints.findWallMeetings([...all, ...rings], []);
}

function draw(m: Mods, c: InstanceType<Mods['pixi']['Container']>, layer: { walls: WallSegment[]; rings: Polygon[] }): void {
  m.renderer.renderNodeWalls(c, layer.rings, layer.walls, style, [], {}, { ringStyles: layer.rings.map(() => ringStyle) });
}

it('wall meeting speed', async () => {
  const COLD = Number(process.env.WALL_MEET_COLD ?? 10);
  const WARM = Number(process.env.WALL_MEET_WARM ?? 20);
  const lines = [`Wall meetings (median ms; cold of ${COLD}, warm of ${WARM})`, `${'layer'.padEnd(22)} ${'plan cold'.padStart(10)} ${'plan warm'.padStart(10)} ${'draw cold'.padStart(10)} ${'draw warm'.padStart(10)}`];
  for (const [name, make] of [['200 walls meeting', meetingLayer], ['200 walls apart', apartLayer]] as const) {
    const layer = make();
    const planCold: number[] = [];
    const drawCold: number[] = [];
    let planWarm: number[] = [];
    let drawWarm: number[] = [];
    let drawn = 0;
    for (let i = 0; i < COLD; i++) {
      const m = await fresh();
      let t = performance.now();
      plan(m, layer);
      planCold.push(performance.now() - t);
      const c = new m.pixi.Container();
      t = performance.now();
      draw(m, c, layer);
      drawCold.push(performance.now() - t);
      if (i === COLD - 1) {
        planWarm = [];
        drawWarm = [];
        for (let k = 0; k < WARM; k++) {
          t = performance.now();
          plan(m, layer);
          planWarm.push(performance.now() - t);
          t = performance.now();
          draw(m, c, layer);
          drawWarm.push(performance.now() - t);
        }
        drawn = c.children.length;
      }
    }
    const f = (xs: number[]) => median(xs).toFixed(2).padStart(10);
    lines.push(`${name.padEnd(22)} ${f(planCold)} ${f(planWarm)} ${f(drawCold)} ${f(drawWarm)}   ${drawn} drawn`);
  }
  process.stdout.write(`\n${lines.join('\n')}\n`);
}, 600_000);
