// Faced wall sets as drawn: the decorated side, painted on the tile's bottom edge, lands away
// from the floor whichever way the ring was clicked, corners pick in or out by the turn, and caps
// keep the face by mirroring instead of turning.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('pixi.js', () => {
  class MockContainer {
    label = '';
    destroyed = false;
    alpha = 1;
    visible = true;
    children: MockContainer[] = [];
    addChild(...cs: MockContainer[]): MockContainer {
      this.children.push(...cs);
      return cs[0];
    }
    addChildAt(c: MockContainer, i: number): MockContainer {
      this.children.splice(i, 0, c);
      return c;
    }
    removeChildAt(i: number): MockContainer {
      return this.children.splice(i, 1)[0];
    }
    removeChildren(): MockContainer[] {
      const out = this.children;
      this.children = [];
      return out;
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  class MockSprite extends MockContainer {
    texture: unknown;
    rotation = 0;
    tint = 0;
    anchor = { x: 0.5, y: 0.5, set(x: number, y = x): void { this.x = x; this.y = y; } };
    position = { x: 0, y: 0, set(x: number, y: number): void { this.x = x; this.y = y; } };
    scale = { x: 1, y: 1, set(x: number, y: number): void { this.x = x; this.y = y; } };
    constructor(texture?: unknown) {
      super();
      this.texture = texture;
    }
  }
  class MockGraphics extends MockContainer {
    clear(): this {
      return this;
    }
    poly(): this {
      return this;
    }
    fill(): this {
      return this;
    }
  }
  class MockRectangle {
    constructor(public x: number, public y: number, public width: number, public height: number) {}
  }
  /** A view onto a source: the id it was cut from, and where. */
  class MockTexture {
    id: string;
    source: string;
    frame: MockRectangle;
    width: number;
    constructor(o: { source: string; frame: MockRectangle }) {
      this.id = o.source;
      this.source = o.source;
      this.frame = o.frame;
      this.width = o.frame.width;
    }
  }
  return { Container: MockContainer, Sprite: MockSprite, Graphics: MockGraphics, Rectangle: MockRectangle, Texture: MockTexture };
});

// A pack texture as resolveTexture hands one back: an entry with a content rect comes trimmed to it.
vi.mock('../assets/textureLoader', async () => {
  const { getCatalogEntry } = await import('../assets/packCatalog');
  return {
    resolveTexture: (id: string) => {
      const r = getCatalogEntry(id)?.contentRect ?? { x: 0, y: 0, w: 200, h: 200 };
      return { id, source: id, width: r.w, height: r.h, frame: { x: 1000 + r.x, y: 2000 + r.y, width: r.w, height: r.h } };
    },
    load: vi.fn(() => Promise.resolve(null)),
  };
});

import { Container } from 'pixi.js';
import { buildPieceSpecs, facedRings, isFacedSet, renderNodeWalls, seedForPoints, type DoorGap } from './wallNodeRenderer';
import { orientRings } from './caveBandRenderer';
import { layoutWall, wallWork } from './wallLayout';
import { flipWall, mergeWalls } from '../shared/wallJoin';
import { resetAssetPackManager, seedPack, seedTestWallSets } from '../testing/seedCatalog';
import type { ManifestEntry } from './packManifest';
import type { DungeonStyle, WallSegment } from '../store/types';
import type { Polygon } from '../types/geometry';

/** A small wall set; its straights' body (content rect) `body.h` tall from `body.y` down their 200 px tile. */
function set(id: string, tags: string[], body = { y: 66, h: 68 }): Record<string, ManifestEntry> {
  const piece = (stem: string, pieceType: string, w: number, extra: Partial<ManifestEntry> = {}): [string, ManifestEntry] => [
    `${id}_${stem}`,
    {
      type: 'wall',
      material: `${id}_${stem}`,
      gridSize: `${Math.round(w / 200)}x1`,
      pieceType,
      variant: 'A',
      frame: { x: 0, y: 0, w, h: 200 },
      set: id,
      tags,
      ...extra,
    },
  ];
  return Object.fromEntries([
    piece('Straight_2x1', 'straight', 400, { contentRect: { x: 0, y: body.y, w: 400, h: body.h } }),
    piece('Straight_1x1', 'straight', 200, { contentRect: { x: 0, y: body.y, w: 200, h: body.h } }),
    piece('Corner_In_1x1', 'corner', 200, { tags: [...tags, 'corner-in'] }),
    piece('Corner_Out_1x1', 'corner', 200, { tags: [...tags, 'corner-out'] }),
    piece('Ending_A_1x1', 'ending', 200),
  ]);
}

const FACED = 'Test_Faced';
const FACED_LINE = 'Test_FacedLine';
const LINE = 'Test_Line';
const PLAIN = 'Test_Plain';
/** Two-faced, its body 30 px tall from y 85, the decorated strip painted below it, outside its content rect. */
const STRIPED = 'Test_Striped';
/** The same body, not faced. */
const BODY = 'Test_Body';
const PACK = 'test-faced';

beforeEach(() =>
  seedPack(PACK, {
    ...set(FACED, ['faced']),
    ...set(FACED_LINE, ['faced', 'continuous']),
    ...set(LINE, ['continuous']),
    ...set(PLAIN, []),
    ...set(STRIPED, ['faced', 'continuous'], { y: 80, h: 30 }),
    ...set(BODY, ['continuous'], { y: 80, h: 30 }),
  }),
);
afterEach(() => resetAssetPackManager());

interface Spr {
  texture: { id: string };
  rotation: number;
  position: { x: number; y: number };
  scale: { x: number; y: number };
}
/** Every stone drawn, a stone cut at a door or a mitre read from the holder its mask cuts it in. */
const sprites = (c: Container) =>
  (c.children as unknown as (Spr & { label: string; children: Spr[] })[]).map((s) => (s.label === 'clipped-stone' ? s.children[0] : s));
const style = (setId: string) => ({ wallTextureSetId: setId, wallTextureTint: '#ffffff', wallWidth: 0.5 }) as DungeonStyle;
const wall = (id: string, points: [number, number][]): WallSegment =>
  ({ id, points, wallType: 'normal', direction: 'both', color: '#000000', roughness: 0 }) as WallSegment;
const piece = (s: Spr) => s.texture.id.replace(/^.*?_(Straight|Corner_In|Corner_Out|Ending)_.*$/, '$1');

/**
 * Where the middle of a sprite's bottom edge lands, `d` off its centre: Pixi maps local (0, d) to
 * (-sin r, cos r) * d * scale.y. A mirror (negative scale.x) leaves it where it is.
 */
function bottom(s: Spr, d = 0.4): [number, number] {
  const k = d * Math.sign(s.scale.y);
  return [s.position.x - Math.sin(s.rotation) * k, s.position.y + Math.cos(s.rotation) * k];
}

/** Even-odd over every ring: a hole is not floor. */
function inFloor([x, y]: [number, number], rings: readonly Polygon[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function drawRings(rings: Polygon[], setId = FACED, gaps: DoorGap[] = []): Spr[] {
  const c = new Container();
  renderNodeWalls(c, rings, [], style(setId), gaps);
  return sprites(c);
}

const CW: Polygon = [[0, 0], [6, 0], [6, 4], [0, 4]];
const ACW: Polygon = [[0, 0], [0, 4], [6, 4], [6, 0]];

describe('the engine’s handedness', () => {
  it('winds a ring with the floor on the right of travel, y down, and a faced ring the other way', () => {
    for (const ring of [CW, ACW]) {
      const [band] = orientRings([ring]);
      const [faced] = facedRings([ring]);
      const right = ([a, b]: Polygon): [number, number] => {
        const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        return [mx - ((b[1] - a[1]) / l) * 0.5, my + ((b[0] - a[0]) / l) * 0.5];
      };
      expect(inFloor(right(band), [ring])).toBe(true);
      expect(inFloor(right(faced), [ring])).toBe(false);
    }
  });

  it('reads a set as faced off its straights’ tag', () => {
    expect(isFacedSet(FACED)).toBe(true);
    expect(isFacedSet(PLAIN)).toBe(false);
    expect(isFacedSet(undefined)).toBe(false);
  });
});

describe('faced sets: the decorated side faces away from the floor', () => {
  it('lays the same faces round a rectangle clicked clockwise and anticlockwise', () => {
    for (const ring of [CW, ACW]) {
      const laid = drawRings([ring]);
      const straights = laid.filter((s) => piece(s) === 'Straight');
      expect(straights.length).toBeGreaterThan(4);
      for (const s of straights) expect(inFloor(bottom(s), [ring])).toBe(false);
      // Every corner of a room turns toward its floor.
      expect(laid.filter((s) => piece(s) === 'Corner_In')).toHaveLength(4);
      expect(laid.some((s) => piece(s) === 'Corner_Out')).toBe(false);
    }
  });

  it('turns an L-shaped room’s five outer corners in and its one inner corner out', () => {
    const L: Polygon = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]];
    for (const ring of [L, [...L].reverse()]) {
      const laid = drawRings([ring]);
      expect(laid.filter((s) => piece(s) === 'Corner_In')).toHaveLength(5);
      const out = laid.filter((s) => piece(s) === 'Corner_Out');
      expect(out).toHaveLength(1);
      expect([out[0].position.x, out[0].position.y]).toEqual([3, 3]);
    }
  });

  it('faces a hole’s decorated side into the hole', () => {
    const outer: Polygon = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const hole: Polygon = [[3, 3], [7, 3], [7, 7], [3, 7]];
    const inHole = (s: Spr) => s.position.x > 2.5 && s.position.x < 7.5 && s.position.y > 2.5 && s.position.y < 7.5;
    for (const h of [hole, [...hole].reverse()]) {
      const laid = drawRings([outer, h]);
      const holeStraights = laid.filter((s) => piece(s) === 'Straight' && inHole(s));
      expect(holeStraights.length).toBeGreaterThan(4);
      for (const s of laid.filter((x) => piece(x) === 'Straight')) expect(inFloor(bottom(s), [outer, h])).toBe(false);
      for (const s of holeStraights) expect(inFloor(bottom(s), [h])).toBe(true);
    }
  });

  it('keeps the face at a door gap: the far cap is mirrored, not turned', () => {
    for (const ring of [CW, ACW]) {
      const gap: DoorGap = { wallId: 'floor:0:0', position: [3, 0], width: 1, ring: 0 };
      const caps = drawRings([ring], FACED_LINE, [gap]).filter((s) => piece(s) === 'Ending' && Math.abs(s.position.y) < 1e-9);
      expect(caps).toHaveLength(2);
      for (const s of caps) expect(inFloor(bottom(s), [ring])).toBe(false);
      // Both run the way the wall does there; one is drawn mirrored.
      expect(new Set(caps.map((s) => Math.round(Math.cos(s.rotation))))).toEqual(new Set([Math.round(Math.cos(caps[0].rotation))]));
      expect(caps.filter((s) => s.scale.x < 0)).toHaveLength(1);
    }
  });
});

describe('faced sets: free-standing walls', () => {
  const draw = (walls: WallSegment[], setId = FACED) => {
    const c = new Container();
    renderNodeWalls(c, [], walls, style(setId));
    return sprites(c);
  };
  /** Which side of a wall drawn along x its straights' decorated side is on: +1 below (y down), -1 above. */
  const sideOf = (laid: Spr[]) => new Set(laid.filter((s) => piece(s) === 'Straight').map((s) => Math.sign(bottom(s)[1] - s.position.y)));

  it('carries the face on the right of the way it was drawn, both free ends included', () => {
    const laid = draw([wall('w1', [[0, 0], [6, 0]])]);
    expect(sideOf(laid)).toEqual(new Set([1]));
    const caps = laid.filter((s) => piece(s) === 'Ending');
    expect(caps).toHaveLength(2);
    for (const s of caps) {
      expect(s.rotation).toBe(0);
      expect(bottom(s)[1]).toBeGreaterThan(0);
    }
    // The opening cap faces back along the wall: mirrored.
    expect(caps.find((s) => s.position.x === 0)!.scale.x).toBeLessThan(0);
    expect(caps.find((s) => s.position.x === 6)!.scale.x).toBeGreaterThan(0);
  });

  it('turns the opening cap half round for a set that is not faced, as before', () => {
    const caps = draw([wall('w1', [[0, 0], [6, 0]])], PLAIN).filter((s) => piece(s) === 'Ending');
    expect(caps.find((s) => s.position.x === 0)!.rotation).toBeCloseTo(Math.PI);
    for (const s of caps) expect(s.scale.x).toBeGreaterThan(0);
  });

  it('Flip faces moves the face to the other side', () => {
    const w = wall('w1', [[0, 0], [6, 0]]);
    expect(sideOf(draw([{ ...w, ...flipWall(w) }]))).toEqual(new Set([-1]));
  });

  it('a join that reverses the second wall gives it the first wall’s facing', () => {
    const a = wall('a', [[0, 0], [6, 0]]);
    const b = wall('b', [[12, 0], [6, 0]]);
    const merged = mergeWalls(a, b, style(FACED))!;
    expect(merged.points).toEqual([[0, 0], [6, 0], [12, 0]]);
    expect(sideOf(draw([merged]))).toEqual(new Set([1]));
  });
});

describe('a faced straight’s decorated strip', () => {
  type Drawn = Spr & { anchor: { x: number; y: number }; texture: { frame: { x: number; y: number; width: number; height: number } } };
  const straights = (setId: string) => {
    const c = new Container();
    renderNodeWalls(c, [], [wall('w1', [[0, 0], [6, 0]])], style(setId));
    return (c.children as unknown as Drawn[]).filter((s) => piece(s) === 'Straight');
  };

  it('is drawn: the straight takes its tile’s whole height, its body’s middle on the spine', () => {
    const laid = straights(STRIPED);
    expect(laid.length).toBeGreaterThan(0);
    for (const s of laid) {
      // The tile from its top (the content rect's frame moved up by its 80 px) and all 200 px of it.
      expect(s.texture.frame.y).toBe(2000);
      expect(s.texture.frame.height).toBe(200);
      // The body, 80 to 110 down the tile, has its middle at 95: that is where the sprite hangs.
      expect(s.anchor.y).toBeCloseTo(95 / 200);
      expect(s.anchor.x).toBe(0.5);
      // Scaled by the body, so the body is the wall's width whatever else the tile holds.
      expect(s.scale.y).toBeCloseTo(0.5 / 30);
    }
  });

  it('leaves a set that is not faced trimmed to its body, hung by its middle, as before', () => {
    for (const s of straights(BODY)) {
      expect([s.texture.frame.y, s.texture.frame.height]).toEqual([2080, 30]);
      expect([s.anchor.x, s.anchor.y]).toEqual([0.5, 0.5]);
    }
  });
});

describe('end pieces', () => {
  /** Which way an end piece's stone runs from its finished face (the sprite's centre): its art's +x in the world. */
  const run = (s: Spr): [number, number] => [Math.cos(s.rotation) * Math.sign(s.scale.x), Math.sin(s.rotation) * Math.sign(s.scale.x)];
  const draw = (walls: WallSegment[], setId: string, gaps: DoorGap[] = []) => {
    const c = new Container();
    renderNodeWalls(c, [], walls, style(setId), gaps);
    return sprites(c).filter((s) => piece(s) === 'Ending');
  };

  it('keep a set that is not continuous exactly as they were: out past both ends', () => {
    seedTestWallSets(['GG_Test']);
    const specs = buildPieceSpecs('GG_Test');
    const pts: [number, number][] = [[1, 2], [7, 2], [7, 6]];
    const caps = layoutWall(pts, false, specs, { wallWidth: 0.5, seed: seedForPoints(pts), continuous: false }).filter((n) => n.kind === 'ending');
    expect(caps.map((n) => [n.x, n.y, n.angle, n.mirror ?? false])).toEqual([
      [1, 2, Math.PI, false],
      [7, 6, Math.PI / 2, false],
    ]);
  });

  it('lay a continuous set’s finished face on each free end, the stone running back under the wall', () => {
    for (const setId of [LINE, FACED_LINE]) {
      const caps = draw([wall('w1', [[0, 0], [6, 0]])], setId);
      expect(caps).toHaveLength(2);
      const start = caps.find((s) => s.position.x === 0)!;
      const end = caps.find((s) => s.position.x === 6)!;
      expect([start.position.y, end.position.y]).toEqual([0, 0]);
      expect(run(start)[0]).toBeCloseTo(1);
      expect(run(end)[0]).toBeCloseTo(-1);
      // A faced set's decorated side stays on the right of the way the wall was drawn.
      if (setId === FACED_LINE) for (const s of caps) expect(bottom(s)[1]).toBeGreaterThan(0);
    }
  });

  it('lay a continuous set’s finished faces on the edges of a door gap, each stone running back into its side', () => {
    for (const setId of [LINE, FACED_LINE]) {
      const gap: DoorGap = { wallId: 'w1', position: [3, 0], width: 1 };
      const caps = draw([wall('w1', [[0, 0], [6, 0]])], setId, [gap]).filter((s) => s.position.x > 1 && s.position.x < 5);
      expect(caps.map((s) => s.position.x).sort()).toEqual([2.5, 3.5]);
      expect(run(caps.find((s) => s.position.x === 2.5)!)[0]).toBeCloseTo(-1);
      expect(run(caps.find((s) => s.position.x === 3.5)!)[0]).toBeCloseTo(1);
      if (setId === FACED_LINE) for (const s of caps) expect(bottom(s)[1]).toBeGreaterThan(0);
    }
  });
});

describe('sets that are not faced', () => {
  it('lay a ring in the order it was given, and only once', () => {
    const before = wallWork.layouts;
    const cw = drawRings([CW], PLAIN).map((s) => [s.texture.id, s.position.x, s.position.y, s.rotation]);
    const acw = drawRings([ACW], PLAIN).map((s) => [s.texture.id, s.position.x, s.position.y, s.rotation]);
    expect(wallWork.layouts - before).toBe(2);
    // Laid as given: anticlockwise runs the other way round, so its stones point the other way.
    expect(acw).not.toEqual(cw);
    // A plain set's corners come from one pool for both turns.
    expect(drawRings([CW], PLAIN).filter((s) => piece(s).startsWith('Corner'))).toHaveLength(4);
  });
});
