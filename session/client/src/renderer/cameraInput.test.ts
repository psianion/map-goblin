// The camera input layer, pinned without a GPU. Everything here is arithmetic over a bare
// pixi Container plus DOM listeners, so a jsdom container and a fake engine cover the lot.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { Container } from 'pixi.js';
import type { PixiRenderEngine } from '@dnd/core/src/engine/PixiRenderEngine';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { useStore } from '@dnd/core/src/store/store';
import type { DungeonLayer } from '@dnd/core/src/store/types';
import { MAX_ZOOM } from './camera';
import { useDockSize } from '../shell/dock/dockSize';
import { attachCameraInput, fitMap, fitZoom, followClearArea, minZoom, onCameraInput, zoomAbout, zoomStep } from './cameraInput';
import { clearArea } from './clearArea';

const VIEWPORT = { x: 0, y: 0, width: 800, height: 600 };

function mount(zoom: number): { stage: Container; engine: RenderEngine } {
  const stage = new Container();
  stage.scale.set(zoom);
  const engine = {
    stage: () => stage,
    viewport: () => VIEWPORT,
  } as unknown as RenderEngine;
  return { stage, engine };
}

/** Where the world point currently under (sx, sy) lives. */
const worldUnder = (stage: Container, sx: number, sy: number) => ({
  x: (sx - stage.position.x) / stage.scale.x,
  y: (sy - stage.position.y) / stage.scale.y,
});

let detach: (() => void) | null = null;
beforeEach(() => {
  useStore.getState().resetToDefault();
});
afterEach(() => {
  detach?.();
  detach = null;
});

/**
 * Put one dungeon layer holding exactly this floor union in the store — the bounds the
 * camera measures against. Set rather than `updateLayer`d: the store re-runs the union on an
 * update and outsets it, and what is under test is what the camera does with a given map.
 */
function setFloor(x0: number, y0: number, x1: number, y1: number): void {
  const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon');
  if (!layer) throw new Error('default state has no dungeon layer');
  useStore.setState({
    layers: [
      {
        ...layer,
        mergedFloor: [
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
          ],
        ],
      },
    ],
  });
}

/**
 * Put one dungeon layer holding only placed sprites in the store — the shape of a player's
 * redacted document, whose map-wide floor ring never ships from the server.
 */
function setAssetsOnly(positions: [number, number][]): void {
  const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon');
  if (!layer) throw new Error('default state has no dungeon layer');
  useStore.setState({
    layers: [
      {
        ...layer,
        mergedFloor: null,
        children: positions.map(([x, y], i) => ({
          id: `asset-${i}`,
          name: `asset-${i}`,
          childType: 'asset' as const,
          objectType: 'asset' as const,
          assetId: 'test',
          position: { x, y },
          rotation: 0,
          scale: 1,
          width: 2,
          height: 2,
          tint: '#ffffff',
          flipX: false,
          flipY: false,
          visible: true,
        })),
      },
    ],
  });
}

describe('fitMap', () => {
  it('frames a player document that carries only placed sprites', () => {
    const { stage, engine } = mount(20);
    // Redaction strips the floor ring from a player's document; the sprites in explored
    // rooms are the only geometry left, and joining must still open on them, not on the
    // default camera over empty origin.
    setAssetsOnly([
      [100, 100],
      [140, 120],
    ]);

    expect(fitMap(engine)).toBe(true);
    const centre = worldUnder(stage, 400, 300);
    expect(centre.x).toBeCloseTo(120, 8);
    expect(centre.y).toBeCloseTo(110, 8);
  });

  it('ignores hidden sprites when measuring the map', () => {
    const { stage, engine } = mount(20);
    setAssetsOnly([
      [100, 100],
      [900, 900],
    ]);
    const layer = useStore.getState().layers[0] as DungeonLayer;
    useStore.setState({
      layers: [
        {
          ...layer,
          children: layer.children.map((c, i) => (i === 1 ? { ...c, visible: false } : c)),
        },
      ],
    });

    expect(fitMap(engine)).toBe(true);
    const centre = worldUnder(stage, 400, 300);
    expect(centre.x).toBeCloseTo(100, 8);
    expect(centre.y).toBeCloseTo(100, 8);
  });

  it('refuses to frame a document with no geometry in it yet', () => {
    const { stage, engine } = mount(20);
    useStore.setState({ layers: [] });
    // A player seat is handed a document stripped to what it has revealed, and the floor
    // union the bounds are measured from is rebuilt a beat after the document lands. Framing
    // on nothing is what parks a joining player at the default camera over empty space, with
    // a click on a door row as its only way back.
    expect(fitMap(engine)).toBe(false);
    expect(stage.scale.x).toBe(20);
  });

  it('centres a map drawn far from the origin and fits it on screen', () => {
    const { stage, engine } = mount(20);
    setFloor(100, 100, 140, 120);

    expect(fitMap(engine)).toBe(true);
    // The centre of the floor is what the middle of the viewport is looking at. Asserted as
    // a world point rather than a stage offset: the bounds carry a stroke/shadow pad, and
    // what matters is where the map sits, not what the pad measures.
    const centre = worldUnder(stage, 400, 300);
    expect(centre.x).toBeCloseTo(120, 8);
    expect(centre.y).toBeCloseTo(110, 8);
    // …and every corner of it is on screen.
    for (const [x, y] of [
      [100, 100],
      [140, 120],
    ]) {
      const sx = stage.position.x + x * stage.scale.x;
      const sy = stage.position.y + y * stage.scale.y;
      expect(sx).toBeGreaterThanOrEqual(0);
      expect(sx).toBeLessThanOrEqual(800);
      expect(sy).toBeGreaterThanOrEqual(0);
      expect(sy).toBeLessThanOrEqual(600);
    }
  });
});

describe('minZoom', () => {
  it('lets a big map be zoomed out until the whole of it fits', () => {
    const { engine } = mount(20);
    setFloor(0, 0, 400, 300);
    const min = minZoom(engine);
    expect(min).toBeLessThan(10);
    // Far enough out to hold the map, and no further than it takes.
    expect(400 * min).toBeLessThanOrEqual(800);
    expect(300 * min).toBeLessThanOrEqual(600);
    expect(min).toBeGreaterThan(1.5);
  });

  it('never locks the camera on a map small enough to fit at any zoom', () => {
    const { engine } = mount(20);
    setFloor(0, 0, 4, 3);
    // Fitting this means zooming past the ceiling; the editor's floor holds instead.
    expect(minZoom(engine)).toBe(10);
  });
});

describe('zoomAbout', () => {
  it('leaves the world point under the cursor exactly where it was', () => {
    const { stage } = mount(20);
    stage.position.set(-140, 60);
    const before = worldUnder(stage, 310, 220);

    zoomAbout(stage, 310, 220, 1.1, 10, MAX_ZOOM);

    expect(stage.scale.x).toBeCloseTo(22, 10);
    const after = worldUnder(stage, 310, 220);
    expect(after.x).toBeCloseTo(before.x, 10);
    expect(after.y).toBeCloseTo(before.y, 10);
  });

  it('clamps at both ends instead of running off', () => {
    const { stage } = mount(MAX_ZOOM);
    zoomAbout(stage, 0, 0, 4, 10, MAX_ZOOM);
    expect(stage.scale.x).toBe(MAX_ZOOM);

    stage.scale.set(10);
    zoomAbout(stage, 0, 0, 0.25, 10, MAX_ZOOM);
    expect(stage.scale.x).toBe(10);
  });
});

describe('attachCameraInput', () => {
  it('zooms towards the cursor on a wheel and keeps the page from scrolling', () => {
    const { stage, engine } = mount(20);
    const container = document.createElement('div');
    detach = attachCameraInput(engine, container);

    const before = worldUnder(stage, 200, 150);
    const wheel = new WheelEvent('wheel', {
      deltaY: -100,
      clientX: 200,
      clientY: 150,
      bubbles: true,
      cancelable: true,
    });
    container.dispatchEvent(wheel);

    expect(wheel.defaultPrevented).toBe(true);
    expect(stage.scale.x).toBeGreaterThan(20);
    const after = worldUnder(stage, 200, 150);
    expect(after.x).toBeCloseTo(before.x, 10);
    expect(after.y).toBeCloseTo(before.y, 10);
  });

  it('zooms out on a wheel the other way', () => {
    const { stage, engine } = mount(40);
    const container = document.createElement('div');
    detach = attachCameraInput(engine, container);

    container.dispatchEvent(
      new WheelEvent('wheel', { deltaY: 100, clientX: 0, clientY: 0, cancelable: true }),
    );
    expect(stage.scale.x).toBeLessThan(40);
  });

  it('zooms about the viewport centre on + and -', () => {
    const { stage, engine } = mount(20);
    const container = document.createElement('div');
    detach = attachCameraInput(engine, container);

    const before = worldUnder(stage, 400, 300);
    const plus = new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true });
    window.dispatchEvent(plus);

    expect(plus.defaultPrevented).toBe(true);
    expect(stage.scale.x).toBeCloseTo(25, 10);
    const after = worldUnder(stage, 400, 300);
    expect(after.x).toBeCloseTo(before.x, 10);
    expect(after.y).toBeCloseTo(before.y, 10);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', cancelable: true }));
    expect(stage.scale.x).toBeCloseTo(20, 10);
  });

  it('leaves the keys to whoever is typing', () => {
    const { stage, engine } = mount(20);
    const container = document.createElement('div');
    detach = attachCameraInput(engine, container);

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
    expect(stage.scale.x).toBe(20);
    input.remove();
  });

  it('pans on a drag and stops on release', () => {
    const { stage, engine } = mount(20);
    const container = document.createElement('div');
    // jsdom has no pointer capture; the pan must not depend on it working.
    container.setPointerCapture = () => {};
    container.hasPointerCapture = () => false;
    detach = attachCameraInput(engine, container);

    const down = (type: string, init: PointerEventInit) =>
      container.dispatchEvent(new MouseEvent(type, init) as unknown as PointerEvent);

    down('pointerdown', { button: 0, clientX: 100, clientY: 100 });
    down('pointermove', { clientX: 130, clientY: 90 });
    expect(stage.position.x).toBe(30);
    expect(stage.position.y).toBe(-10);

    down('pointerup', { clientX: 130, clientY: 90 });
    down('pointermove', { clientX: 500, clientY: 500 });
    expect(stage.position.x).toBe(30);
  });

  it('says once per drag that the camera was taken by hand, and nothing for a click', () => {
    const { engine } = mount(1);
    const container = document.createElement('div');
    container.setPointerCapture = () => undefined;
    let told = 0;
    const stop = onCameraInput(() => told++);
    detach = attachCameraInput(engine, container);
    const send = (type: string, clientX: number) => container.dispatchEvent(new MouseEvent(type, { button: 0, clientX, clientY: 0 }));

    send('pointerdown', 0);
    send('pointermove', 3);
    expect(told).toBe(0);
    send('pointermove', 5);
    send('pointermove', 50);
    expect(told).toBe(1);
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, cancelable: true }));
    expect(told).toBe(2);
    stop();
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, cancelable: true }));
    expect(told).toBe(2);
  });

  it('ignores a right-click drag — that gesture belongs to the browser', () => {
    const { stage, engine } = mount(20);
    const container = document.createElement('div');
    container.setPointerCapture = () => {};
    container.hasPointerCapture = () => false;
    detach = attachCameraInput(engine, container);

    container.dispatchEvent(
      new MouseEvent('pointerdown', { button: 2, clientX: 100, clientY: 100 }),
    );
    container.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, clientY: 200 }));
    expect(stage.position.x).toBe(0);
  });

  it('detaches every listener it added', () => {
    const { stage, engine } = mount(20);
    const container = document.createElement('div');
    attachCameraInput(engine, container)();

    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '=' }));
    expect(stage.scale.x).toBe(20);
  });
});

// Table fix pass F16: Fit framed the drawn content, so ground art left past a sized map's edge
// pulled the view off-centre, and the open dock covered the bottom of what it framed.
describe('fitMap on a sized map', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('frames the 30 by 20 locked map, not the art drawn off it, above the dock', () => {
    const { stage, engine } = mount(20);
    setAssetsOnly([
      [5, 5],
      [80, 60],
    ]);
    useStore.setState({ mapSettings: { ...useStore.getState().mapSettings, fixedSize: { width: 30, height: 20, locked: true } } });
    const dock = document.createElement('div');
    dock.setAttribute('data-testid', 'dock');
    dock.getBoundingClientRect = () => ({ height: 200 }) as DOMRect;
    document.body.appendChild(dock);

    expect(fitMap(engine)).toBe(true);
    // The map's centre sits in the middle of the 800 by 400 left above the dock.
    const centre = worldUnder(stage, 400, 200);
    expect(centre.x).toBeCloseTo(15, 8);
    expect(centre.y).toBeCloseTo(10, 8);
    // Every corner is on screen and clear of the dock.
    for (const [x, y] of [
      [0, 0],
      [30, 20],
    ]) {
      expect(stage.position.x + x * stage.scale.x).toBeGreaterThanOrEqual(0);
      expect(stage.position.y + y * stage.scale.y).toBeLessThanOrEqual(400);
    }
  });
});

// The table on a desktop: the map keeps clear of the top bars and of the dock, and follows the
// dock as it opens and folds.
describe('the clear area', () => {
  let WINDOW = { x: 0, y: 0, width: 1366, height: 768 };
  let resized: (() => void)[] = [];
  const OPEN = 210;
  const FOLDED = 46;
  let height = OPEN;
  let measured: (() => void) | null = null;
  const realObserver = globalThis.ResizeObserver;

  /** The table's page with a dock on it, as the DM has it. */
  type TableEngine = RenderEngine & Pick<PixiRenderEngine, 'onResize'>;
  function table(): { stage: Container; engine: TableEngine } {
    const { stage } = mount(20);
    document.body.innerHTML = '<div data-page="table"><div data-testid="dock"></div></div>';
    const ref = { current: document.querySelector<HTMLElement>('[data-testid="dock"]') };
    renderHook(() => useDockSize(ref));
    const onResize = (told: () => void) => {
      resized.push(told);
      return () => (resized = resized.filter((r) => r !== told));
    };
    return { stage, engine: { stage: () => stage, viewport: () => WINDOW, onResize } as unknown as TableEngine };
  }
  const windowTo = (width: number, tall: number) => {
    WINDOW = { ...WINDOW, width, height: tall };
    for (const told of resized) told();
  };
  const dockTo = (to: number) => {
    height = to;
    act(() => measured?.());
  };
  const realRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    height = OPEN;
    WINDOW = { x: 0, y: 0, width: 1366, height: 768 };
    globalThis.ResizeObserver = class {
      constructor(run: () => void) {
        measured = run;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return (this.getAttribute('data-testid') === 'dock' ? { height } : { height: 0 }) as DOMRect;
    };
    useStore.setState({ mapSettings: { ...useStore.getState().mapSettings, fixedSize: { width: 30, height: 30, locked: true } } });
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    globalThis.ResizeObserver = realObserver;
    Element.prototype.getBoundingClientRect = realRect;
  });

  it('starts 68 from the top and ends 12 above the dock, open, folded and with the chip row', () => {
    const { engine } = table();
    for (const [dock, mapHeight] of [[OPEN, 768 - 302], [FOLDED, 768 - 138], [FOLDED + 32, 768 - 170]] as const) {
      height = dock;
      expect(clearArea(engine)).toMatchObject({ top: 68, width: 1366, height: mapHeight });
    }
  });

  it('is the whole window but the dock on a phone, and off the table', () => {
    const { engine } = table();
    const phone = { ...engine, viewport: () => ({ ...WINDOW, width: 390 }) } as unknown as RenderEngine;
    expect(clearArea(phone)).toMatchObject({ top: 0, height: 768 - OPEN });
    document.body.innerHTML = '';
    expect(clearArea(engine)).toMatchObject({ top: 0, height: 768 });
  });

  it('fits the map to the full height of it, centred in the window', () => {
    const { stage, engine } = table();
    fitMap(engine);
    expect(stage.scale.x * 30).toBeCloseTo(466, 5);
    expect(stage.position.y).toBeCloseTo(68, 5);
    expect(stage.position.x + 15 * stage.scale.x).toBeCloseTo(683, 5);
  });

  it('fits again when the dock opens or folds under a fitted map, once each, and 100% stays 100%', () => {
    const { stage, engine } = table();
    const stop = followClearArea(engine);
    fitMap(engine);
    dockTo(FOLDED);
    expect(stage.scale.x * 30).toBeCloseTo(630, 5);
    expect(stage.scale.x).toBeCloseTo(fitZoom(engine)!, 8);
    dockTo(OPEN);
    expect(stage.scale.x * 30).toBeCloseTo(466, 5);
    expect(stage.position.y).toBeCloseTo(68, 5);
    // The same height again is no change.
    stage.position.set(1, 1);
    dockTo(OPEN);
    expect(stage.position.y).toBe(1);
    stop();
  });

  it('keeps the zoom the DM chose, and what was in the middle in the middle', () => {
    const { stage, engine } = table();
    const stop = followClearArea(engine);
    fitMap(engine);
    zoomStep(engine, 1);
    stage.position.x += 40;
    const zoom = stage.scale.x;
    const middle = worldUnder(stage, 683, 68 + 233);
    dockTo(FOLDED);
    expect(stage.scale.x).toBe(zoom);
    const after = worldUnder(stage, 683, 68 + 315);
    expect(after.x).toBeCloseTo(middle.x, 8);
    expect(after.y).toBeCloseTo(middle.y, 8);
    dockTo(OPEN);
    expect(worldUnder(stage, 683, 68 + 233).y).toBeCloseTo(middle.y, 8);
    stop();
  });

  it('follows the window too, once per burst: a fitted map is fitted again, a zoomed one keeps its zoom and its middle', () => {
    vi.useFakeTimers();
    const { stage, engine } = table();
    const stop = followClearArea(engine);
    fitMap(engine);
    const moves = vi.spyOn(stage.position, 'set');
    for (let w = 1400; w <= 1920; w += 40) {
      windowTo(w, 1080);
      vi.advanceTimersByTime(16);
    }
    expect(moves).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(moves).toHaveBeenCalledTimes(1);
    expect(stage.scale.x * 30).toBeCloseTo(1080 - 302, 5);
    expect(stage.position.x + 15 * stage.scale.x).toBeCloseTo(WINDOW.width / 2, 5);
    // Zoomed since: the zoom stays, and so does what was in the middle.
    zoomStep(engine, 1);
    const zoom = stage.scale.x;
    const middle = worldUnder(stage, WINDOW.width / 2, 68 + (1080 - 302) / 2);
    windowTo(1280, 720);
    vi.advanceTimersByTime(200);
    expect(stage.scale.x).toBe(zoom);
    const after = worldUnder(stage, 640, 68 + (720 - 302) / 2);
    expect(after.x).toBeCloseTo(middle.x, 8);
    expect(after.y).toBeCloseTo(middle.y, 8);
    // Nothing moves once it is let go.
    stop();
    moves.mockClear();
    windowTo(1920, 1080);
    vi.advanceTimersByTime(200);
    expect(moves).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
