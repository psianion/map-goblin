import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DoorChild, DoorStyle } from '../shared/types';
import type { ResolvedDoor } from '../shared/wallResolve';
import type { DungeonStyle } from '../store/types';

// Graphics stub: every draw call is chainable. Geometry goes unrecorded — the
// tests care about *which* display object lands in the container — but the
// paints are kept, because a badge struck into the same Graphics as the art it
// sits on is not otherwise tellable from the art.
interface Paint { op: 'stroke' | 'fill'; color?: number }

class FakeGraphics {
  destroyed = false;
  paints: Paint[] = [];
  moveTo() { return this; }
  lineTo() { return this; }
  arc() { return this; }
  circle() { return this; }
  closePath() { return this; }
  stroke(o?: { color?: number }) { this.paints.push({ op: 'stroke', color: o?.color }); return this; }
  fill(o?: { color?: number }) { this.paints.push({ op: 'fill', color: o?.color }); return this; }
  destroy() { this.destroyed = true; }
}

class FakeSprite {
  anchor = { set: vi.fn() };
  position = { set: vi.fn() };
  scale = { set: vi.fn<(x: number, y?: number) => void>() };
  rotation = 0;
  tint = 0xffffff;
  alpha = 1;
  constructor(public texture: unknown) {}
}

class FakeRectangle {
  constructor(
    public x: number, public y: number,
    public width: number, public height: number,
  ) {}
}

/** Enough of a Texture for the trim path: a source plus the frame onto it. */
class FakeTexture {
  source: unknown;
  frame: FakeRectangle;
  constructor(opts: { source: unknown; frame: FakeRectangle }) {
    this.source = opts.source;
    this.frame = opts.frame;
  }
  get width(): number { return this.frame.width; }
  get height(): number { return this.frame.height; }
}

/** A kit leaf: its slices are sprites inside it. */
class FakeContainer {
  children: unknown[] = [];
  position = { set: vi.fn() };
  scale = { x: 1, y: 1 };
  rotation = 0;
  alpha = 1;
  addChild(c: unknown) { this.children.push(c); return c; }
}

/** A NineSliceSprite: `width` x `height` in its texture's pixels, its four border slices kept at their size. */
class FakeNineSlice extends FakeSprite {
  width = 0;
  height = 0;
  leftWidth: number;
  rightWidth: number;
  topHeight: number;
  bottomHeight: number;
  constructor(o: { texture: unknown; leftWidth: number; rightWidth: number; topHeight: number; bottomHeight: number }) {
    super(o.texture);
    this.leftWidth = o.leftWidth;
    this.rightWidth = o.rightWidth;
    this.topHeight = o.topHeight;
    this.bottomHeight = o.bottomHeight;
  }
  /** Its size as drawn, cells: its pixels by the scale last set. */
  cells(): [number, number] {
    const [sx, sy = sx] = this.scale.set.mock.lastCall ?? [1];
    return [this.width * sx, this.height * sy];
  }
}

vi.mock('pixi.js', () => ({
  Container: FakeContainer,
  Graphics: FakeGraphics,
  Sprite: FakeSprite,
  NineSliceSprite: FakeNineSlice,
  Rectangle: FakeRectangle,
  Texture: FakeTexture,
}));

/** A pack texture as `getTextureOrNull` hands one back: whole file, no atlas. */
function packTexture(w: number, h: number) {
  return { width: w, height: h, source: 'src', frame: new FakeRectangle(0, 0, w, h) };
}

vi.mock('../assets/textureLoader', () => ({
  resolveTexture: vi.fn(() => ({ width: 0 })),
}));

const getTextureOrNull = vi.fn<(id: string) => unknown>(() => null);
vi.mock('./assetPackInstance', () => ({
  getAssetPackManager: () => ({
    getTextureOrNull,
    getInstalledPacks: () => [{ packId: 'gg-demo' }],
    getPackManifests: () => manifests,
  }),
}));
/** The packs' manifests the catalog is read from: none, unless a row seeds a door kit. */
let manifests: unknown[] = [];

const { renderDoors, doorSpriteFit, doorWallLook } = await import('./doorRenderer');

const STYLE = { wallColor: '#333333', wallWidth: 0.4 } as DungeonStyle;

function resolved(style: DoorStyle, patch: Partial<DoorChild> = {}): ResolvedDoor {
  const door = {
    id: 'd1', childType: 'door', visible: true,
    wallId: 'w1', position: [0, 0], angle: 0,
    width: 1, style, state: 'closed', isSecret: false,
    ...patch,
  } as DoorChild;
  return { door, wall: null, t: 0.5, position: [0, 0], angle: 0, detached: false };
}

function render(doors: ResolvedDoor[]) {
  const children: unknown[] = [];
  renderDoors({ addChild: (c: unknown) => children.push(c) } as never, doors, STYLE, 1);
  return children;
}

const STYLES: DoorStyle[] = ['single', 'double', 'portcullis', 'archway'];

/** The badge colour, mirrored from the table's DM seat. */
const SECRET_AMBER = 0xe0b252;

describe('doorWallLook on a painted cave', () => {
  const onCave = (bandWidth?: number) =>
    ({ ...resolved('single'), wall: { id: 'w1', kind: 'cave', points: [[-1, 0], [1, 0]], textureSetId: 'GG_Cave_Ink', bandWidth } }) as unknown as ResolvedDoor;

  it('takes the cave’s own rock width when its floors pin one, else the layer’s', () => {
    expect(doorWallLook(onCave(), STYLE)).toMatchObject({ setId: 'GG_Cave_Ink', width: 0.4 });
    expect(doorWallLook(onCave(0.25), STYLE)).toMatchObject({ setId: 'GG_Cave_Ink', width: 0.25 });
  });
});

describe('renderDoors sprite dispatch', () => {
  beforeEach(() => {
    getTextureOrNull.mockReset();
    getTextureOrNull.mockReturnValue(null);
  });

  it.each(STYLES)('%s falls back to the vector glyph when the pack has no art', (style) => {
    const children = render([resolved(style)]);
    expect(getTextureOrNull).toHaveBeenCalled();
    expect(children.some((c) => c instanceof FakeGraphics)).toBe(true);
    expect(children.some((c) => c instanceof FakeSprite)).toBe(false);
  });

  it.each(STYLES)('%s renders the sprite when the pack has art', (style) => {
    getTextureOrNull.mockReturnValue(packTexture(200, 200));
    const children = render([resolved(style)]);
    expect(children.some((c) => c instanceof FakeSprite)).toBe(true);
  });

  it("builds a pack's whole-leaf door in cave rock at its painted size: a post on each edge of the opening, then the leaf on its shadow, post to post", () => {
    const e = (material: string, gridSize: string, door: object) => ({ type: 'object', material, gridSize, pieceType: 'object', variant: 'A', tags: [], set: 'Doors', door });
    // Rock_Cave is cave rock (a band set), where the door keeps its painted size.
    const rock = (material: string) => ({ type: 'object', material, gridSize: '1x1', pieceType: 'object', variant: 'A', tags: ['cave'], set: 'Rock_Cave' });
    manifests = [{ packId: 'fa', manifest: { entries: {
      leaf_1x1_A: e('leaf', '1x1', { kit: 'rock', label: 'Rock', part: 'leaf', walls: ['Rock_Cave'] }),
      frame_2x1_A: e('frame', '2x1', { kit: 'rock', label: 'Rock', part: 'frame', post: [0.49, 0.7] }),
      wall_short_1x1_A: rock('wall_short'),
      inside_bend_1x1_A: rock('inside_bend'),
      outside_bend_1x1_A: rock('outside_bend'),
    } } }];
    getTextureOrNull.mockImplementation((id) => (id === 'fa:frame_2x1_A' ? packTexture(400, 200) : id === 'fa:leaf_1x1_A' ? packTexture(200, 200) : null));
    const door = { ...resolved('single'), position: [3, 0] as [number, number], wall: { id: 'w1', kind: 'cave', points: [[0, 0], [6, 0]], textureSetId: 'Rock_Cave' } } as unknown as ResolvedDoor;
    const out = render([door]) as FakeNineSlice[];
    manifests = [];
    // Two posts and the leaf on its drop shadow: no dark rim under anything.
    expect(out).toHaveLength(4);
    const [left, right, shadow, leaf] = out;
    expect(left).toBeInstanceOf(FakeNineSlice);
    expect(right).toBeInstanceOf(FakeNineSlice);
    // Each post cut from its own side of the frame at its painted depth (0.35, unmeasured), its inner face on an edge of the opening.
    for (const [post, x] of [[left, 60], [right, 298]] as const) {
      const { frame } = post.texture as FakeTexture;
      expect(frame.x).toBeCloseTo(x, 6);
      expect(frame.width).toBeCloseTo(42, 6);
      expect(frame.y).toBeCloseTo(65, 6);
      expect(frame.height).toBeCloseTo(70, 6);
      expect(post.cells()).toEqual([expect.closeTo(0.21, 6), expect.closeTo(0.35, 6)]);
      expect(post.tint).toBe(0xffffff);
    }
    expect(left.anchor.set).toHaveBeenCalledWith(1, 0.5);
    expect(left.position.set).toHaveBeenCalledWith(2.5, 0);
    expect(right.anchor.set).toHaveBeenCalledWith(0, 0.5);
    expect(right.position.set).toHaveBeenCalledWith(3.5, 0);
    // The leaf, hinge end on the start edge, as long as the opening, its whole tile at its painted
    // size: the body (0.25 thick, unmeasured) has nothing to stretch.
    expect(leaf).toBeInstanceOf(FakeNineSlice);
    expect(leaf.texture).toMatchObject({ width: 200 });
    expect(leaf.height).toBeCloseTo(200, 6);
    expect(leaf.topHeight).toBeCloseTo(75 + 5, 6);
    expect(leaf.scale.set).toHaveBeenCalledWith(-1 / 200, 1 / 200);
    expect(leaf.position.set).toHaveBeenCalledWith(2.5, 0);
    expect(leaf.tint).toBe(0xffffff);
    // Its shadow the built-in kits' leaf shadow: the same leaf, black, offset down and right.
    expect(shadow.texture).toBe(leaf.texture);
    expect(shadow.tint).toBe(0);
    expect(shadow.alpha).toBeCloseTo(0.32, 6);
    expect(shadow.scale.set).toHaveBeenCalledWith(-1 / 200, 1 / 200);
    expect(shadow.position.set).toHaveBeenCalledWith(2.55, 0.06);
  });

  describe("a pack's whole-leaf door in a composed wall", () => {
    const e = (material: string, gridSize: string, door: object) => ({ type: 'object', material, gridSize, pieceType: 'object', variant: 'A', tags: [], set: 'Doors', door });
    /** A frame painted 0.4 deep, its posts 0.21 wide, and a leaf painted 0.15 thick, in a stone wall `width` wide. */
    const inWall = (width: number, patch: Partial<DoorChild> = {}) => {
      manifests = [{ packId: 'fa', manifest: { entries: {
        leaf_1x1_A: e('leaf', '1x1', { kit: 'slab', label: 'Slab', part: 'leaf', depth: 0.15 }),
        frame_2x1_A: e('frame', '2x1', { kit: 'slab', label: 'Slab', part: 'frame', post: [0.49, 0.7], depth: 0.4 }),
      } } }];
      getTextureOrNull.mockImplementation((id) => (id === 'fa:frame_2x1_A' ? packTexture(400, 200) : id === 'fa:leaf_1x1_A' ? packTexture(200, 200) : null));
      const door = {
        ...resolved('single', { kit: 'slab', ...patch }),
        position: [3, 0] as [number, number],
        wall: { id: 'w1', kind: 'standalone', points: [[0, 0], [6, 0]], textureSetId: 'Stone_Wall', width },
      } as unknown as ResolvedDoor;
      const out = render([door]) as FakeNineSlice[];
      manifests = [];
      return out;
    };

    it.each([0.5, 1, 1.5])('keeps each post its painted width and reaches it exactly across a wall %s wide, its painted ends kept', (width) => {
      const [left, right] = inWall(width);
      for (const post of [left, right]) {
        expect(post.cells()).toEqual([expect.closeTo(0.21, 6), expect.closeTo(width, 6)]);
        // The ink and bevel at each face at their painted size; only the middle stretches.
        expect(post.topHeight).toBeCloseTo(8, 6);
        expect(post.bottomHeight).toBeCloseTo(8, 6);
        expect(post.leftWidth).toBe(0);
        expect(post.rightWidth).toBe(0);
      }
      expect(left.position.set).toHaveBeenCalledWith(2.5, 0);
      expect(right.position.set).toHaveBeenCalledWith(3.5, 0);
    });

    /** How thick a leaf's painted body is drawn, cells: its stretched middle plus its two kept 5 px edges. */
    const body = (s: FakeNineSlice) => ((s.height - s.topHeight - s.bottomHeight + 2 * 5) * Math.abs(s.cells()[1])) / s.height;

    it.each([0.5, 1, 1.5, 3])('thickens the leaf with a wall %s wide as the posts deepen, its outline and all round it kept', (width) => {
      const k = width / 0.4;
      const [, , shadow, leaf] = inWall(width);
      for (const s of [leaf, shadow]) {
        expect(s).toBeInstanceOf(FakeNineSlice);
        expect(body(s)).toBeCloseTo(0.15 * k, 6);
        // Everything outside the body's middle at its painted size: the tile's 85 px either side, and 5 px of ink.
        expect(s.topHeight).toBeCloseTo(85 + 5, 6);
        expect(s.bottomHeight).toBeCloseTo(85 + 5, 6);
        expect(s.leftWidth).toBe(0);
        expect(s.rightWidth).toBe(0);
        expect(s.scale.set).toHaveBeenCalledWith(-1 / 200, 1 / 200);
      }
      // Shut, centred on the wall's line.
      expect(leaf.position.set).toHaveBeenCalledWith(2.5, expect.closeTo(0, 9));
    });

    it('hangs a double door as two leaves meeting in the middle, each from its own post', () => {
      const out = inWall(1, { style: 'double', width: 2 });
      expect(out).toHaveLength(6);
      const [, , , a, , b] = out;
      expect(a.scale.set).toHaveBeenCalledWith(-1 / 200, 1 / 200);
      expect(b.scale.set).toHaveBeenCalledWith(-1 / 200, -1 / 200);
      expect(a.position.set).toHaveBeenCalledWith(expect.closeTo(2, 9), expect.closeTo(0, 9));
      expect(b.position.set).toHaveBeenCalledWith(expect.closeTo(4, 9), expect.closeTo(0, 9));
    });
  });

  it('draws a plain opening as nothing, in cave rock too: the rock ends round it as at a carved mouth', () => {
    getTextureOrNull.mockReturnValue(packTexture(200, 200));
    const onCave = (over: Partial<DoorChild> = {}) => ({
      ...resolved('archway', { bare: true, ...over }),
      wall: { id: 'w1', kind: 'cave', points: [[-1, 0], [1, 0]], textureSetId: 'GG_Cave_Ink' },
    }) as unknown as ResolvedDoor;
    expect(render([resolved('archway', { bare: true })])).toEqual([]);
    expect(render([onCave()])).toEqual([]);
    expect(render([onCave({ jamb: 'one' })])).toEqual([]);
    getTextureOrNull.mockReturnValue(null);
    expect(render([resolved('archway', { bare: true })])).toEqual([]);
  });

  it.each(['single', 'double', 'portcullis'] as const)('draws a %s saved flagged bare as the door it is: bare counts only on an archway', (style) => {
    expect(render([resolved(style, { bare: true })]).length).toBeGreaterThan(0);
  });

  it('builds a cave portcullis from its pieces: the iron gate down, the slot and sockets raised', () => {
    getTextureOrNull.mockReturnValue(packTexture(200, 200));
    const onCave = (state: DoorChild['state']) => ({
      ...resolved('portcullis', { state }),
      wall: { id: 'w1', kind: 'cave', points: [[-1, 0], [1, 0]], textureSetId: 'GG_Cave_Ink' },
    }) as unknown as ResolvedDoor;
    const asked = () => new Set(getTextureOrNull.mock.calls.map((c) => c[0]));
    getTextureOrNull.mockClear();
    const down = render([onCave('closed')]);
    // The gate's shadow and the gate, then the two jambs.
    expect(down.filter((c) => c instanceof FakeContainer)).toHaveLength(2);
    expect(down.filter((c) => c instanceof FakeSprite)).toHaveLength(2);
    expect(asked()).toEqual(new Set([
      'gg-demo:doorkit-cave-port-beam', 'gg-demo:doorkit-cave-port-bar-a', 'gg-demo:doorkit-cave-port-bar-b', 'gg-demo:doorkit-cave-jamb',
    ]));
    getTextureOrNull.mockClear();
    const up = render([onCave('open')]);
    expect(up.filter((c) => c instanceof FakeContainer)).toHaveLength(1);
    expect(asked()).toEqual(new Set(['gg-demo:doorkit-cave-port-slot', 'gg-demo:doorkit-cave-port-socket', 'gg-demo:doorkit-cave-jamb']));
  });

  it('asks for the documented manifest keys', () => {
    render([
      resolved('single'), resolved('double', { state: 'open' }),
      resolved('portcullis'), resolved('portcullis', { state: 'open' }),
      resolved('archway'), resolved('archway', { state: 'open' }),
      resolved('single', { state: 'locked' }),
    ]);
    expect(new Set(getTextureOrNull.mock.calls.map((c) => c[0]))).toEqual(new Set([
      'gg-demo:door-single-closed',
      'gg-demo:door-double-open',
      'gg-demo:door-portcullis-closed',
      'gg-demo:door-portcullis-open',
      // Locked asks for the closed art; a closed archway still asks for the open
      // art, so there is no `door-archway-closed` key to ship.
      'gg-demo:door-archway-open',
    ]));
  });

  it('leaves locked art untinted and secret art unfaded', () => {
    getTextureOrNull.mockReturnValue(packTexture(200, 200));
    const [locked] = render([resolved('portcullis', { state: 'locked' })]) as FakeSprite[];
    // Locked is panel information now, not a red wash over the art.
    expect(locked.tint).toBe(0xffffff);
    // Secret art used to be faded to 0.35 — fog semantics on a view that is not
    // a fog view. The DM's own map never hides what the DM has to see.
    const [secret] = render([resolved('archway', { isSecret: true })]) as FakeSprite[];
    expect(secret.alpha).toBe(1);
  });

  it('badges a secret door, whatever the style and whatever drew the art', () => {
    for (const style of STYLES) {
      // Glyph fallback: the badge is struck into the same Graphics as the art.
      getTextureOrNull.mockReturnValue(null);
      const [glyph] = render([resolved(style, { isSecret: true })]) as FakeGraphics[];
      expect(glyph.paints.some((p) => p.color === SECRET_AMBER)).toBe(true);

      // Sprite path: the art sprite, then the badge over it.
      getTextureOrNull.mockReturnValue(packTexture(200, 200));
      const out = render([resolved(style, { isSecret: true })]);
      expect(out).toHaveLength(2);
      expect((out[0] as FakeSprite).alpha).toBe(1);
      expect((out[1] as FakeGraphics).paints.some((p) => p.color === SECRET_AMBER)).toBe(true);
    }
  });

  it('badges nothing that is not secret', () => {
    for (const style of STYLES) {
      getTextureOrNull.mockReturnValue(null);
      const [glyph] = render([resolved(style)]) as FakeGraphics[];
      expect(glyph.paints.some((p) => p.color === SECRET_AMBER)).toBe(false);
    }
  });

  it('gives a secret door the same art as a plain one', () => {
    // A secret closed single door used to throw its art away for a faint dashed
    // line, so it could not be told from a plain one — or found at all.
    getTextureOrNull.mockReturnValue(null);
    const [plain] = render([resolved('single', { state: 'closed' })]) as FakeGraphics[];
    const [secret] = render([
      resolved('single', { state: 'closed', isSecret: true }),
    ]) as FakeGraphics[];
    expect(secret.paints.filter((p) => p.color !== SECRET_AMBER)).toEqual(plain.paints);
    expect(plain.paints.length).toBeGreaterThan(0);
  });

  it('draws no status marker over the art', () => {
    // The state dot was a second display object stacked on the door. One door,
    // one display object — on the sprite path and on the glyph fallback alike.
    for (const style of STYLES) {
      for (const state of ['closed', 'open', 'locked'] as const) {
        getTextureOrNull.mockReturnValue(null);
        expect(render([resolved(style, { state })])).toHaveLength(1);
        getTextureOrNull.mockReturnValue(packTexture(200, 200));
        expect(render([resolved(style, { state })])).toHaveLength(1);
      }
    }
  });

  it('leaves portals on their authored texture, never the door pack', () => {
    render([resolved('portal', { portalTextureId: 'pack:portal-a' })]);
    expect(getTextureOrNull).not.toHaveBeenCalled();
  });
});

/**
 * The measurements the sprite path lives or dies on. Door art is painted into a
 * padded cell, so a sprite scaled by its texture is scaled by mostly nothing —
 * that is the whole reason a default-width door used to draw as a hairline.
 *
 * World units are grid cells: a fit is right when `alongPx * scale` is the
 * door's width and `acrossPx * scale` is at least the wall's.
 */
describe('doorSpriteFit', () => {
  const WALL = 0.4;

  it('spans the door width on tight art and never thins below the wall', () => {
    // gg-demo's closed-door art ships alpha-trimmed, so the whole canvas is paint.
    const fit = doorSpriteFit('door-single-closed', 157, 51, 1, WALL);
    expect(fit.frame).toEqual({ x: 0, y: 0, w: 157, h: 51 });
    expect(fit.rotate).toBe(0);
    expect(fit.frame.w * fit.scaleX).toBeCloseTo(1);
    expect(fit.frame.h * fit.scaleY).toBeCloseTo(WALL);
  });

  it('measures padded art by its paint, not by its canvas', () => {
    // 400x200 canvas, 281x81 of paint at (60,59) — over a third of it is padding.
    const fit = doorSpriteFit('door-single-open', 400, 200, 1, WALL);
    expect(fit.frame).toEqual({ x: 60, y: 59, w: 281, h: 81 });
    expect(fit.frame.w * fit.scaleX).toBeCloseTo(1);
    expect(fit.frame.h * fit.scaleY).toBeCloseTo(WALL);
    // The bug this replaces: canvas-scaling put 400px of texture across one cell,
    // so the 281px of paint covered well under the door's own footprint.
    expect(fit.scaleX).toBeGreaterThan(1 / 400);
  });

  it('quarter-turns the archway so its long side runs along the wall', () => {
    // 200x400 canvas, a 27x212 upright sliver at (87,94).
    const fit = doorSpriteFit('door-archway-open', 200, 400, 1, WALL);
    expect(fit.frame).toEqual({ x: 87, y: 94, w: 27, h: 212 });
    expect(fit.rotate).toBeCloseTo(Math.PI / 2);
    // Turned, so the frame's HEIGHT is the along-wall axis and scaleY drives it.
    expect(fit.frame.h * fit.scaleY).toBeCloseTo(1);
    expect(fit.frame.w * fit.scaleX).toBeCloseTo(WALL);
  });

  it('keeps thickness independent of width, with the wall as its floor', () => {
    // A measured padded row: 400x200 canvas, 400x54 of paint at (0,73).
    const narrow = doorSpriteFit('door-portcullis-closed', 400, 200, 0.5, WALL);
    const wide = doorSpriteFit('door-portcullis-closed', 400, 200, 4, WALL);
    // Halving the door does not halve its thickness — the old uniform scale did.
    expect(narrow.frame.h * narrow.scaleY).toBeCloseTo(WALL);
    expect(narrow.frame.w * narrow.scaleX).toBeCloseTo(0.5);
    // A wide door is allowed to be thicker than the wall: the art's own
    // proportions take over once they exceed the floor.
    expect(wide.frame.h * wide.scaleY).toBeCloseTo(54 * (4 / 400));
    expect(wide.frame.w * wide.scaleX).toBeCloseTo(4);
  });

  it('uses the whole canvas for an entry with no measured paint', () => {
    const fit = doorSpriteFit('door-portcullis-open', 400, 200, 2, WALL);
    expect(fit.frame).toEqual({ x: 0, y: 0, w: 400, h: 200 });
  });
});

describe("renderDoors with a door's own kit", () => {
  beforeEach(() => {
    getTextureOrNull.mockReset();
    getTextureOrNull.mockReturnValue(null);
  });

  const asked = () => new Set(getTextureOrNull.mock.calls.map((c) => c[0]));

  it('builds the picked kit even on a wall whose set has none', () => {
    getTextureOrNull.mockReturnValue(packTexture(160, 160));
    const children = render([resolved('double', { kit: 'cave', width: 2 })]);
    expect(asked().has('gg-demo:doorkit-cave-hinge')).toBe(true);
    // Two leaves, each drawn twice (shadow, then the leaf), and no glyph.
    expect(children.filter((c) => c instanceof FakeContainer)).toHaveLength(4);
    expect(children.some((c) => c instanceof FakeGraphics)).toBe(false);
  });

  it('asks for no kit at all when neither the door nor its wall names one', () => {
    render([resolved('single'), resolved('double')]);
    expect([...asked()].some((k) => String(k).includes('doorkit'))).toBe(false);
  });

  it("swaps the wall's kit for the door's pick", () => {
    const onCave = (patch: Partial<DoorChild>) => {
      const r = resolved('single', patch);
      return { ...r, wall: { id: 'w1', kind: 'standalone', points: [[-1, 0], [1, 0]], textureSetId: 'GG_Cave_Ink' } } as unknown as ResolvedDoor;
    };
    render([onCave({})]);
    expect(asked().has('gg-demo:doorkit-cave-hinge')).toBe(true);
    getTextureOrNull.mockClear();
    render([onCave({ kit: 'wood' })]);
    expect(asked().has('gg-demo:doorkit-wood-hinge')).toBe(true);
    expect(asked().has('gg-demo:doorkit-cave-hinge')).toBe(false);
  });

  it.each(['cave', 'standalone'] as const)(
    "leaves the jamb rocks of a door on a %s wall of cave rock untinted, whatever the layer's wall tint",
    (kind) => {
      getTextureOrNull.mockReturnValue(packTexture(160, 160));
      const r = resolved('single');
      const onCave = {
        ...r,
        wall: { id: 'w1', kind, points: [[-1, 0], [1, 0]], textureSetId: 'GG_Cave_Ink' },
      } as unknown as ResolvedDoor;
      const children: unknown[] = [];
      renderDoors(
        { addChild: (c: unknown) => children.push(c) } as never,
        [onCave],
        { ...STYLE, wallTextureTint: '#aa0000' } as DungeonStyle,
        1,
      );
      const jambs = children.filter((c): c is FakeSprite => c instanceof FakeSprite);
      expect(jambs).toHaveLength(2);
      for (const jamb of jambs) expect(jamb.tint).toBe(0xffffff);
    },
  );

  it('falls back to the glyph when the picked kit is not installed', () => {
    const children = render([resolved('single', { kit: 'stone' })]);
    expect(asked().has('gg-demo:doorkit-stone-hinge')).toBe(true);
    expect(children.some((c) => c instanceof FakeGraphics)).toBe(true);
  });
});
