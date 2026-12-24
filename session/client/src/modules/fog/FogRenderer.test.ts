// The fog layer on each seat: what `fogScene` reads, and what the mounted layer does with it —
// solid for a player, the exact cells for the DM, solid again under "As players see it" — and
// the stencils the token chips wear, which must never let a token show through fog.
//
// Pixi's display objects need no GPU, so the layer is inspectable in jsdom; what lands in a
// texture is the GPU's business.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container, Graphics, Mesh, Sprite, Ticker, updateRenderGroupTransforms } from 'pixi.js';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { clearEngineSingleton, setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useStore } from '@dnd/core/src/store/store';
import { regionOf, setCells, type RegionMask } from '@dnd/mechanics/fog';
import type { Token } from '@dnd/mechanics/tokens';
import { SHOWN_MASK, SIGHT_MASK, shownMaskOf, sightMaskOf } from '../../renderer/overlayLayer';
import { useSessionStore } from '../../session/store';
import { useAsPlayers } from './asPlayers';
import { GRADE_STRENGTH, cellView, fogScene, glowPools, mountPlayerFogWhenReady } from './FogRenderer';
import { tierPlan } from './tierPlan';

// The real plan, counted: the fog runs it once each time it redoes its mask.
vi.mock('./tierPlan', async (orig) => {
  const real = await orig<typeof import('./tierPlan')>();
  return { ...real, tierPlan: vi.fn(real.tierPlan) };
});

const FRAME = { minX: 0, minY: 0, maxX: 20, maxY: 10 };
const LEVELS = [
  { id: 'upper', name: 'Upper' },
  { id: 'lower', name: 'Lower' },
];

const dm: PlayerInfo = { identityId: 'dm-1', name: 'Dana', role: 'dm', connected: true };
const player: PlayerInfo = { identityId: 'p1', name: 'Ayla', role: 'player', connected: true };

const token = (over: Partial<Token> = {}): Token => ({
  id: 't1',
  name: 'Ayla',
  imageAssetId: null,
  size: 'medium',
  disposition: 'friendly',
  sight: null,
  light: null,
  defId: null,
  x: 2.5,
  y: 2.5,
  elevation: 0,
  z: 0,
  hidden: false,
  ownerId: 'p1',
  levelId: 'upper',
  ...over,
});

const cleared = (cells: [number, number][]): RegionMask => setCells(regionOf(FRAME)!, cells);

const session = (fog: object, tokens: Token[] = []): SessionState => ({
  protocolVersion: PROTOCOL_VERSION,
  sessionId: 's1',
  campaignId: 'c1',
  activeSceneId: 'scene-1',
  scenes: [{ id: 'scene-1', name: 'Cave', mapId: 'scene-1' }],
  players: [dm, player],
  modules: {
    fog: { byScene: { 'scene-1': { ...fog } } },
    tokens: { byScene: { 'scene-1': Object.fromEntries(tokens.map((t) => [t.id, t])) } },
  },
});

function seat(you: PlayerInfo, fog: object, tokens: Token[] = [], level = 'upper'): void {
  useSessionStore.setState({ you, session: session(fog, tokens), mapData: { version: '3.0', frame: FRAME, layers: [] } });
  useStore.setState({ layers: [], levels: LEVELS, ui: { ...useStore.getState().ui, activeLevelId: level } } as never);
}

beforeEach(() => {
  useAsPlayers.getState().set(false);
});

describe('fogScene', () => {
  it('draws nothing on any seat while fog is off', () => {
    seat(player, {});
    expect(fogScene()).toMatchObject({ on: false, bounds: null });
    seat(dm, { on: false });
    expect(fogScene()).toMatchObject({ on: false, bounds: null });
  });

  it('covers the frame with fog on, solid for a player and exact cells for the DM, with no token needed', () => {
    seat(player, { on: true });
    expect(fogScene()).toMatchObject({ on: true, solid: true, bounds: FRAME });
    seat(dm, { on: true });
    expect(fogScene()).toMatchObject({ on: true, solid: false, bounds: FRAME, own: [] });
  });

  it('draws the DM solid while "As players see it" is on, and only the DM changes', () => {
    seat(dm, { on: true });
    useAsPlayers.getState().set(true);
    expect(fogScene().solid).toBe(true);
    useAsPlayers.getState().set(false);
    expect(fogScene().solid).toBe(false);
  });

  it('takes the cleared record of the level shown, and nothing of another', () => {
    const fog = { on: true, cleared: { upper: cleared([[1, 1]]), lower: cleared([[9, 9]]) } };
    seat(dm, fog, [], 'upper');
    const upper = tierPlan({ frame: fogScene().bounds, cleared: fogScene().cleared });
    expect(upper.cells).toBe(1);
    seat(dm, fog, [], 'lower');
    expect(fogScene().cleared?.bits).toBe(cleared([[9, 9]]).bits);
  });

  it("keeps a player's own token clear, and only on the player's seat", () => {
    const own = token();
    const goblin = token({ id: 'g1', ownerId: null, x: 8.5 });
    seat(player, { on: true }, [own, goblin]);
    expect(fogScene().own).toHaveLength(1);
    seat(dm, { on: true }, [own, goblin]);
    expect(fogScene().own).toEqual([]);
  });

  it('lets a solid seat see only the glow of lights on cleared ground or carried by its own token', () => {
    const pools = [
      { x: 1.5, y: 1.5, inner: 1, outer: 2, warm: true },
      { x: 12.5, y: 5.5, inner: 1, outer: 2, warm: true },
      { x: 18.5, y: 8.5, inner: 1, outer: 2, warm: true },
    ];
    const own = [
      [
        [18, 8],
        [19, 8],
        [19, 9],
        [18, 9],
      ] as [number, number][],
    ];
    expect(glowPools(pools, cleared([[1, 1]]), own).map((p) => p.x)).toEqual([1.5, 18.5]);
    expect(glowPools(pools, undefined, [])).toEqual([]);
  });
});

describe("the DM's exact cells", () => {
  /** Every cell a list of rects covers, as "col,row", on FRAME's grid. */
  const cellsOf = (rects: { minX: number; minY: number; maxX: number; maxY: number }[]): string[] =>
    rects.flatMap((r) => {
      const out: string[] = [];
      for (let y = r.minY; y < r.maxY; y++) for (let x = r.minX; x < r.maxX; x++) out.push(`${x},${y}`);
      return out;
    });

  it('7: veils exactly the fogged cells of the level shown, and nothing past the frame', () => {
    seat(dm, { on: true, cleared: { upper: cleared([[3, 3], [4, 3]]), lower: cleared([[9, 5]]) } }, [], 'upper');
    const { veil } = cellView(fogScene());
    const covered = cellsOf(veil);
    expect(new Set(covered).size).toBe(covered.length);
    const fogged: string[] = [];
    for (let row = 0; row < 10; row++) for (let col = 0; col < 20; col++) if (!['3,3', '4,3'].includes(`${col},${row}`)) fogged.push(`${col},${row}`);
    expect(covered.sort()).toEqual(fogged.sort());
    for (const r of veil) {
      expect(r.minX).toBeGreaterThanOrEqual(FRAME.minX);
      expect(r.minY).toBeGreaterThanOrEqual(FRAME.minY);
      expect(r.maxX).toBeLessThanOrEqual(FRAME.maxX);
      expect(r.maxY).toBeLessThanOrEqual(FRAME.maxY);
    }
  });

  it('8: runs the line on cell edges, with the six corners of an L', () => {
    seat(dm, { on: true, cleared: { upper: cleared([[5, 3], [5, 4], [6, 4]]) } });
    const { outline } = cellView(fogScene());
    expect(outline).toHaveLength(1);
    expect(outline[0]!.closed).toBe(true);
    expect(outline[0]!.points.map((p) => p.join()).sort()).toEqual(['5,3', '6,3', '6,4', '7,4', '7,5', '5,5'].sort());
  });

  it('draws no line along the frame itself', () => {
    seat(dm, { on: true, cleared: { upper: cleared([[0, 0]]) } });
    const { outline } = cellView(fogScene());
    expect(outline).toEqual([{ closed: false, points: [[0, 1], [1, 1], [1, 0]] }]);
  });

  it('draws nothing of it on a solid seat', () => {
    seat(player, { on: true, cleared: { upper: cleared([[5, 3]]) } });
    expect(cellView(fogScene())).toEqual({ veil: [], outline: [] });
  });
});

describe('the mounted fog layer', () => {
  let ticker: Ticker;
  let sceneGraph: SceneGraph;
  let lighting: Container;
  let stop: (() => void) | null = null;

  const mount = (): void => {
    const worldContainer = new Container();
    const layerContainer = new Container();
    worldContainer.addChild(layerContainer);
    const overlayContainer = new Container();
    // As the table's engine has it: the screen layers are their own render group.
    overlayContainer.enableRenderGroup();
    lighting = new Container();
    lighting.label = 'lightingComposite';
    overlayContainer.addChild(lighting);
    sceneGraph = { worldContainer, layerContainer, overlayContainer } as unknown as SceneGraph;
    ticker = new Ticker();
    setEngineSingleton(
      {
        ticker: () => ticker,
        canvas: () => document.createElement('canvas'),
        viewport: () => ({ width: 800, height: 600, dpr: 1 }),
        screenToWorld: (x: number, y: number) => ({ x: x / 20, y: y / 20 }),
        renderToTexture: () => {},
        requestRender: () => {},
      } as unknown as RenderEngine,
      sceneGraph,
    );
    stop = mountPlayerFogWhenReady();
  };

  afterEach(() => {
    stop?.();
    stop = null;
    clearEngineSingleton();
    ticker.destroy();
  });

  const fogLayer = (): Container => sceneGraph.overlayContainer.children.find((c) => c.label === 'playerFog') as Container;
  const mesh = (): Mesh => fogLayer().children.find((c) => c instanceof Mesh) as Mesh;
  /** The veil and the line, the two Graphics drawn straight after the cloud. */
  const cellLayers = (): Graphics[] => {
    const at = fogLayer().children.indexOf(mesh());
    return [fogLayer().children[at + 1], fogLayer().children[at + 2]] as Graphics[];
  };
  const scrimSprite = (): Sprite => fogLayer().children.find((c) => c instanceof Sprite) as Sprite;
  const probe = () =>
    (window as Window & { __fogProbe?: { cloud(): boolean; solid(): boolean; clearedCells(): number } }).__fogProbe!;
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

  it('6: shows the DM the cell veil and no cloud whenever fog is on, with no token selected', () => {
    seat(dm, { on: true, cleared: { upper: cleared([[3, 3]]) } });
    mount();
    expect(fogLayer().visible).toBe(true);
    expect(mesh().visible).toBe(false);
    expect(probe().cloud()).toBe(false);
    const [veil, line] = cellLayers();
    expect(veil!.visible).toBe(true);
    expect(line!.visible).toBe(true);
    expect(veil!.bounds.width).toBe(FRAME.maxX - FRAME.minX);
    // No scrim and no stencil: every token and door mark stays drawn for the DM.
    expect(scrimSprite().visible).toBe(false);
    expect(sightMaskOf(sceneGraph)).toBeNull();
    expect(shownMaskOf(sceneGraph)).toBeNull();
    expect(lighting.alpha).toBe(GRADE_STRENGTH);
  });

  it('6: draws the cloud and no veil under "As players see it" on the DM seat, and back again', async () => {
    seat(dm, { on: true });
    mount();
    useAsPlayers.getState().set(true);
    await flush();
    expect(probe().solid()).toBe(true);
    expect(mesh().visible).toBe(true);
    expect(cellLayers().map((g) => g.visible)).toEqual([false, false]);
    expect(scrimSprite().visible).toBe(true);
    expect(sightMaskOf(sceneGraph)?.label).toBe(SIGHT_MASK);
    useAsPlayers.getState().set(false);
    await flush();
    expect(mesh().visible).toBe(false);
    expect(cellLayers().map((g) => g.visible)).toEqual([true, true]);
    expect(sightMaskOf(sceneGraph)).toBeNull();
  });

  it('draws a player solid behind the scrim, with no veil and no line', () => {
    seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } });
    mount();
    expect(probe().cloud()).toBe(true);
    expect(cellLayers().map((g) => g.visible)).toEqual([false, false]);
    expect(scrimSprite().visible).toBe(true);
    expect(probe().clearedCells()).toBe(1);
  });

  // A wearer that finds no stencil draws unmasked, so a monster could show through fog: on a
  // player's seat both labels are always carried, by the one mask.
  it('feeds both stencils from the one mask on a player seat, so a token under fog is not drawn', () => {
    seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } }, [token({ id: 'g1', ownerId: null, x: 12.5, y: 5.5 })]);
    mount();
    const sight = sightMaskOf(sceneGraph) as Sprite;
    const shown = shownMaskOf(sceneGraph) as Sprite;
    expect(sight).toBeInstanceOf(Sprite);
    expect(shown.label).toBe(SHOWN_MASK);
    // The same texture, which is the mask the cloud samples: clear only over cleared ground.
    expect(sight.texture).toBe(shown.texture);
    // The goblin's cell is fogged: the mask the stencil carries leaves it out.
    const plan = tierPlan({ frame: FRAME, cleared: fogScene().cleared });
    const cells = plan.ops.find((o) => o.kind === 'cells');
    expect(cells && cells.kind === 'cells' ? cells.cells.data[(5 * 20 + 12) * 4 + 3] : -1).toBe(0);
  });

  it('draws nothing, and labels no stencil, while fog is off', () => {
    seat(player, {});
    mount();
    expect(fogLayer().visible).toBe(false);
    expect(sightMaskOf(sceneGraph)).toBeNull();
    expect(shownMaskOf(sceneGraph)).toBeNull();
  });

  describe('rebuilds only when what this seat draws changes', () => {
    const rebuilds = (): number => (window as Window & { __fogProbe?: { rebuilds: number } }).__fogProbe!.rebuilds;
    const own = token();
    const other = token({ id: 't2', name: 'Bram', ownerId: 'p2', x: 8.5 });
    const place = (tokens: Token[]): void => {
      const s = useSessionStore.getState().session!;
      const byScene = { 'scene-1': Object.fromEntries(tokens.map((t) => [t.id, t])) };
      useSessionStore.setState({ session: { ...s, modules: { ...s.modules, tokens: { byScene } } } });
    };

    it("does not rebuild when another seat's token moves", async () => {
      seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } }, [own, other]);
      mount();
      await flush();
      const before = rebuilds();
      place([own, { ...other, x: 9.5 }]);
      await flush();
      place([own, { ...other, x: 10.5, y: 4.5 }]);
      await flush();
      expect(rebuilds()).toBe(before);
    });

    it("rebuilds exactly once when this seat's own token moves", async () => {
      seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } }, [own, other]);
      mount();
      await flush();
      const before = rebuilds();
      place([{ ...own, x: 3.5 }, other]);
      await flush();
      expect(rebuilds()).toBe(before + 1);
    });

    it('holds a reveal until the engine has folded it in, then rebuilds at once', async () => {
      seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } }, [own, other]);
      mount();
      await flush();
      const before = rebuilds();
      const grown = { ...(useSessionStore.getState().mapData as object) };
      useSessionStore.setState({
        mapData: grown,
        session: { ...useSessionStore.getState().session!, modules: { ...useSessionStore.getState().session!.modules, fog: { byScene: { 'scene-1': { on: true, cleared: { upper: cleared([[3, 3], [4, 3]]) } } } } } },
      });
      await flush();
      expect(rebuilds()).toBe(before);
      useSessionStore.setState({ docShown: grown });
      expect(rebuilds()).toBe(before + 1);
    });

    it('runs the mask again for a folded reveal only when it changes a wall', async () => {
      const walled = (x: number) =>
        ({
          id: 'walled',
          type: 'dungeon',
          levelId: 'upper',
          visible: true,
          locked: false,
          rooms: [],
          children: [],
          mergedFloor: [],
          standaloneWalls: [{ id: 'w1', points: [[x, 0], [x, 5]], wallType: 'normal', direction: 'both', color: '#000000', roughness: 0 }],
          style: { wallTextureSetId: 'GG_Fieldstone', wallWidth: 0.5 },
        }) as never;
      const foldIn = (x: number): void => {
        const grown = { ...(useSessionStore.getState().mapData as object) };
        useSessionStore.setState({ mapData: grown });
        useStore.setState({ layers: [walled(x)] });
        useSessionStore.setState({ docShown: grown });
      };
      seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } }, [own, other]);
      useStore.setState({ layers: [walled(4)] });
      mount();
      await flush();
      expect(fogScene().walls.bands).toHaveLength(1);
      const before = rebuilds();
      const masks = vi.mocked(tierPlan).mock.calls.length;
      foldIn(4);
      expect(rebuilds()).toBe(before + 1);
      expect(vi.mocked(tierPlan).mock.calls.length).toBe(masks);
      foldIn(5);
      expect(rebuilds()).toBe(before + 2);
      expect(vi.mocked(tierPlan).mock.calls.length).toBe(masks + 1);
    });

    it('does not rebuild when the map changes in a way the fog does not read', async () => {
      seat(player, { on: true, cleared: { upper: cleared([[3, 3]]) } }, [own, other]);
      mount();
      await flush();
      const before = rebuilds();
      useStore.setState({ layers: [{ id: 'L', type: 'dungeon', visible: true, locked: false, rooms: [], children: [] }] as never });
      await flush();
      expect(rebuilds()).toBe(before);
    });
  });

  // Pixi's transform pass hands every visible, renderable view of a group whose structure did not
  // change this frame to its pipe's `updateRenderable`, whether or not the group's last build
  // drew it. A sprite kept out of the build has no batch to update, and the throw escapes the
  // ticker, which stops for good: a pan or a fast zoom blanked the DM's table. The two stencil
  // sprites are kept out of the build, and nothing wears them on a DM's seat.
  it('hands Pixi no sprite it never drew to update when the camera moves', () => {
    for (const you of [dm, player]) {
      seat(you, { on: true, cleared: { upper: cleared([[3, 3]]) } });
      mount();
      const group = sceneGraph.overlayContainer.renderGroup!;
      group.instructionSet.renderPipes = {
        // What Pixi's own sprite pipe does with a sprite no build ever batched.
        sprite: {
          updateRenderable: (s: Sprite) => {
            if (!s.includeInBuild) throw new TypeError("Cannot read properties of null (reading 'updateElement')");
          },
        },
        graphics: { updateRenderable: () => {} },
        mesh: { updateRenderable: () => {} },
      } as never;
      // The frame that built the group settles every display status…
      updateRenderGroupTransforms(group);
      group.structureDidChange = false;
      // …and the next one only moves the camera the fog mirrors.
      fogLayer().scale.set(2.5);
      fogLayer().position.set(30, -40);
      expect(() => updateRenderGroupTransforms(group)).not.toThrow();
      stop!();
      stop = null;
      clearEngineSingleton();
    }
  });

  it('hands the composite back at full strength when the table goes away', () => {
    seat(dm, { on: true });
    mount();
    stop!();
    stop = null;
    expect(lighting.alpha).toBe(0.95);
  });
});
