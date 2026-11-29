// Node handles on a faced set's room sit on the stones the renderer draws: the ring is laid
// with the floor on its left in both. A room of any other set keeps its handles as they were.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('pixi.js', () => {
  class MockContainer {
    label = '';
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
    destroy(): void {}
  }
  class MockSprite extends MockContainer {
    texture: unknown;
    rotation = 0;
    tint = 0;
    anchor = { set: (): void => {} };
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
  class MockText extends MockContainer {}
  class MockTextStyle {}
  class MockRectangle {
    constructor(public x: number, public y: number, public width: number, public height: number) {}
  }
  class MockTexture {
    id: string;
    frame: MockRectangle;
    width: number;
    constructor(o: { source: string; frame: MockRectangle }) {
      this.id = o.source;
      this.frame = o.frame;
      this.width = o.frame.width;
    }
  }
  return { Container: MockContainer, Sprite: MockSprite, Graphics: MockGraphics, Text: MockText, TextStyle: MockTextStyle, Rectangle: MockRectangle, Texture: MockTexture };
});

vi.mock('../assets/textureLoader', () => ({
  resolveTexture: (id: string) => ({ id, source: id, width: 200, height: 200, frame: { x: 0, y: 0, width: 200, height: 200 } }),
  load: vi.fn(() => Promise.resolve(null)),
}));

import { Container } from 'pixi.js';
import { useStore } from '../store/store';
import { resetAssetPackManager, seedPack } from '../testing/seedCatalog';
import { currentWallNodes, FLOOR_WALL_PREFIX } from './wallNodeOverlay';
import { buildPieceSpecs, renderNodeWalls, seedForPoints } from './wallNodeRenderer';
import { layoutWall } from './wallLayout';
import type { ManifestEntry } from './packManifest';
import type { DungeonLayer } from '../store/types';
import type { Polygon } from '../types/geometry';

function set(id: string, tags: string[]): Record<string, ManifestEntry> {
  const piece = (stem: string, pieceType: string, w: number, extra: Partial<ManifestEntry> = {}): [string, ManifestEntry] => [
    `${id}_${stem}`,
    { type: 'wall', material: `${id}_${stem}`, gridSize: `${Math.round(w / 200)}x1`, pieceType, variant: 'A', frame: { x: 0, y: 0, w, h: 200 }, set: id, tags, ...extra },
  ];
  return Object.fromEntries([
    piece('Straight_2x1', 'straight', 400, { contentRect: { x: 0, y: 66, w: 400, h: 68 } }),
    piece('Straight_1x1', 'straight', 200, { contentRect: { x: 0, y: 66, w: 200, h: 68 } }),
    piece('Corner_In_1x1', 'corner', 200, { tags: [...tags, 'corner-in'] }),
    piece('Corner_Out_1x1', 'corner', 200, { tags: [...tags, 'corner-out'] }),
  ]);
}

const FACED = 'Test_Faced';
const PLAIN = 'Test_Plain';
/** An L, clicked clockwise (floor on the right): a faced set lays it the other way round. */
const L: Polygon = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]];

beforeEach(() => {
  useStore.getState().resetToDefault();
  seedPack('test-faced', { ...set(FACED, ['faced']), ...set(PLAIN, []) });
});
afterEach(() => resetAssetPackManager());

function room(setId: string): DungeonLayer {
  const l = useStore.getState().layers.find((x): x is DungeonLayer => x.type === 'dungeon')!;
  useStore.getState().updateLayer(l.id, { mergedFloor: [L], style: { ...l.style, wallTextureSetId: setId, wallWidth: 0.5 } } as Partial<DungeonLayer>);
  useStore.getState().setNodeEditWall(`${FLOOR_WALL_PREFIX}0`);
  return useStore.getState().layers.find((x): x is DungeonLayer => x.id === l.id)!;
}

/** Each drawn stone as its piece and where it sits. */
function drawn(layer: DungeonLayer): string[] {
  const c = new Container();
  renderNodeWalls(c, layer.mergedFloor!, [], layer.style);
  const sprites = c.children as unknown as { texture: { id: string }; position: { x: number; y: number }; rotation: number }[];
  return sprites.map((s) => key(s.texture.id, s.position.x, s.position.y, s.rotation)).sort();
}

const key = (id: string, x: number, y: number, a: number) => `${id}@${x.toFixed(4)},${y.toFixed(4)}/${Math.cos(a).toFixed(3)},${Math.sin(a).toFixed(3)}`;
const handles = () => currentWallNodes().map((n) => key(n.pieceId, n.x, n.y, n.angle)).sort();

describe('node handles on a ring', () => {
  it('sit on the very stones a faced room draws, each on the stone it edits', () => {
    const layer = room(FACED);
    const nodes = handles();
    expect(nodes.length).toBeGreaterThan(6);
    expect(nodes).toEqual(drawn(layer));
    // Laid the other way round from the stored ring: the reflex corner takes a corner-out.
    expect(currentWallNodes().filter((n) => n.pieceId.includes('Corner_Out'))).toHaveLength(1);
  });

  it('stay as they were on a room of a set that is not faced', () => {
    const layer = room(PLAIN);
    const specs = buildPieceSpecs(PLAIN);
    const asStored = layoutWall(L, true, specs, { wallWidth: 0.5, seed: seedForPoints(L), cornerStyle: undefined, continuous: false });
    expect(handles()).toEqual(asStored.map((n) => key(n.pieceId, n.x, n.y, n.angle)).sort());
    expect(handles()).toEqual(drawn(layer));
  });
});
