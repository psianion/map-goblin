import { act } from '@testing-library/react';
import { Container, type Graphics, type Point, type Ticker } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { clearEngineSingleton, setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import type { Token } from '@dnd/mechanics/tokens';
import { useDragPoint, useTokenInteraction } from './drag';
import { mountReachLayerWhenReady, shownReach, zoneOutline } from './ReachLayer';
import { BRAM, SCENE, seat, token, tokensState } from './playTestSeat';
import { fieldReach } from './reachTestField';
import { TOKEN_RIM } from './TokenRenderer';

// jsdom has no 2D canvas: the labels are plain containers, and the glow's ramp is painted on nothing.
vi.mock('pixi.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pixi.js')>();
  class StandInText extends actual.Container {
    anchor = { set: () => {} };
  }
  return { ...actual, Text: StandInText };
});

/** Twice the area a closed line holds, signed: a hole runs the other way round. */
const area2 = (p: number[]): number => {
  let sum = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    sum += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return sum;
};

describe('the reach highlight', () => {
  it('draws one line round a block, with its corners only', () => {
    const [line, ...rest] = zoneOutline([0, 0, 1, 0, 2, 0, 0, 1, 1, 1, 2, 1]);
    expect(rest).toEqual([]);
    expect(line).toHaveLength(8);
    expect(area2(line)).toBe(12);
  });

  it('draws a line round a hole, and closes where two cells meet at a corner', () => {
    const ring = [0, 0, 1, 0, 2, 0, 0, 1, 2, 1, 0, 2, 1, 2, 2, 2];
    expect(zoneOutline(ring).map(area2).sort((a, b) => a - b)).toEqual([-2, 18]);
    const corner = zoneOutline([0, 0, 1, 1]);
    expect(corner.map(area2).reduce((a, b) => a + b, 0)).toBe(4);
    expect(zoneOutline([])).toEqual([]);
  });

  it('shows the selected token’s reach only, and only on the scene on screen', () => {
    const reach = { bram: { tokenId: 'bram', near: [1, 1], far: [], speed: 5, cellFeet: 5, feet: [0], from: [0] } };
    const tokens = { ...tokensState([token({ id: 'bram' }), token({ id: 'ogre' })]), reach };
    expect(shownReach(tokens, SCENE, 'bram')).toBe(reach.bram);
    expect(shownReach(tokens, SCENE, 'ogre')).toBeNull();
    expect(shownReach(tokens, SCENE, null)).toBeNull();
    expect(shownReach(tokens, 'scene-2', 'bram')).toBeNull();
    expect(shownReach(tokensState([token({ id: 'bram' })]), SCENE, 'bram')).toBeNull();
  });

  it('shows a player’s own token on its turn by itself, and a selected one of theirs over it', () => {
    const own = (id: string) => ({ tokenId: id, near: [1, 1], far: [], speed: 5, cellFeet: 5, feet: [0], from: [0] });
    const reach = { bram: own('bram'), owl: own('owl') };
    const tokens = { ...tokensState([token({ id: 'bram' }), token({ id: 'owl' }), token({ id: 'ogre' })]), reach };
    expect(shownReach(tokens, SCENE, null, 'bram')).toBe(reach.bram);
    expect(shownReach(tokens, SCENE, 'owl', 'bram')).toBe(reach.owl);
    expect(shownReach(tokens, SCENE, 'ogre', 'bram')).toBe(reach.bram);
  });

  it('shows none for a token at 0 hit points, selected or on its turn', () => {
    const reach = { bram: { tokenId: 'bram', near: [1, 1], far: [], speed: 5, cellFeet: 5, feet: [0], from: [0] } };
    const at = (current: number) => ({ ...tokensState([token({ id: 'bram', hp: { current, max: 12 } })]), reach });
    expect(shownReach(at(0), SCENE, 'bram', 'bram')).toBeNull();
    expect(shownReach(at(1), SCENE, 'bram')).toBe(reach.bram);
  });
});

describe('the reach layer on a player’s turn', () => {
  const reach = fieldReach();
  const table = (at: Partial<Token>, turn = 0) =>
    seat(
      {
        table: { ...TABLE_INITIAL, speedLimit: true },
        initiative: { status: 'running', sceneId: SCENE, round: 1, turn, entries: [{ key: 'a', tokenId: 'nettle' }, { key: 'b', tokenId: 'ogre' }], log: [] },
        tokens: { ...tokensState([token({ id: 'nettle', ownerId: BRAM.identityId, x: 20.5, y: 20.5, ...at }), token({ id: 'ogre' })]), reach: { nettle: reach } },
      },
      BRAM,
    );

  function mounted() {
    const context = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    const overlay = new Container();
    const tokens = new Container({ label: 'tokenLayer' });
    tokens.addChild(new Container({ label: 'token-nettle' }));
    overlay.addChild(tokens);
    const stage = new Container({ scale: 50 });
    let tick: ((t: Ticker) => void) | null = null;
    const engine = { stage: () => stage, ticker: () => ({ add: (fn: (t: Ticker) => void) => void (tick = fn), remove: () => {} }) } as unknown as RenderEngine;
    setEngineSingleton(engine, { worldContainer: stage, overlayContainer: overlay, layerContainer: new Container() } as never);
    const unmount = mountReachLayerWhenReady();
    const layer = overlay.getChildByLabel('reachOverlay') as Container;
    const [area, way, ghosts, walk] = layer.children as Container[];
    const frame = () => tick!({ deltaMS: 16 } as Ticker);
    const inked = (part: Container) => part.visible && part.getLocalBounds().width > 0;
    return { unmount, layer, area, way, ghosts, walk, frame, inked };
  }

  const hold = (x: number, y: number) =>
    act(() => useDragPoint.setState({ drag: { id: 'nettle', x, y, from: { x: 20.5, y: 20.5 }, pointer: { x: 0, y: 0 }, touch: false, held: null } }));

  afterEach(() => {
    clearEngineSingleton();
    useDragPoint.setState({ drag: null });
    vi.restoreAllMocks();
  });

  it('draws the ground unasked, the walk and the copy under a drag, and the trail after the drop', () => {
    useTokenInteraction.setState({ selectedId: null });
    table({});
    const m = mounted();
    m.frame();
    expect([m.inked(m.area), m.inked(m.way), m.inked(m.walk), m.ghosts.children.length]).toEqual([true, false, false, 0]);
    // 30 ft each way is 13 squares, the Dash 25: the dashed line is the widest thing.
    expect(m.area.getLocalBounds().width).toBeCloseTo(25, 0);

    hold(24.5, 20.5);
    m.frame();
    expect([m.inked(m.walk), m.ghosts.visible, m.ghosts.children.length]).toEqual([true, true, 1]);
    expect([m.ghosts.x, m.ghosts.y]).toEqual([20.5, 20.5]);
    // The arrowhead is clear of the token, its tip on the rim, and the lit square shows all round it.
    const drawn = m.walk as unknown as Graphics;
    const rim = 0.5 * TOKEN_RIM;
    expect(drawn.containsPoint({ x: 24.5 - rim - 0.22, y: 20.5 + 0.08 } as Point)).toBe(true);
    for (const [dx, dy] of [[1, 0], [0, 1], [0, -1]]) expect(drawn.containsPoint({ x: 24.5 + dx * (rim + 0.03), y: 20.5 + dy * (rim + 0.03) } as Point)).toBe(true);
    // Past the Dash the red line runs on toward the token.
    hold(36.5, 20.5);
    m.frame();
    expect(m.walk.getLocalBounds().maxX).toBeGreaterThan(35);

    act(() => useDragPoint.setState({ drag: null }));
    act(() => void table({ x: 24.5 }));
    m.frame();
    expect([m.inked(m.walk), m.ghosts.children.length, m.inked(m.way)]).toEqual([false, 0, true]);

    // The turn passes: the trail goes.
    act(() => void table({ x: 24.5 }, 1));
    m.frame();
    expect(m.inked(m.way)).toBe(false);
    m.unmount();
  });
});
