// The replay's camera: what each moment is looked at from, and who has the camera when.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEngineSingleton, setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useStore } from '@dnd/core/src/store/store';
import type { DungeonLayer } from '@dnd/core/src/store/types';
import type { BeatKind } from '@dnd/mechanics/record/beats';
import { MAX_ZOOM } from '../renderer/camera';
import { cameraMoved } from '../renderer/cameraInput';
import { useCurtain } from '../renderer/curtain/controller';
import { useSessionStore } from '../session/store';
import { beatAt } from './beatFixtures';
import { startDirector, useDirector } from './director';
import { usePlayer } from './player';
import { replaySound, setReplaySound, setReplaying } from './replaying';
import { exploredRect, shotFor, travels, type ShotMap } from './shot';
import { buildTimeline, type RecordRow } from './timeline';

const orla = { id: 'orla', x: 10, y: 10 };
const kit = { id: 'kit', x: 14, y: 10 };
const ogre = { id: 'ogre', x: 40, y: 10 };
const map: ShotMap = { explored: { x: 0, y: 0, w: 50, h: 40 }, fighting: new Set(['orla', 'kit', 'ogre']) };
const shot = (kind: BeatKind, tokens: string[], more = {}) => shotFor(beatAt(kind, 0, 2, { tokens, ...more }), [orla, kit, ogre], map);

describe('shotFor', () => {
  it('shows everything explored at the start, at a new scene and after a fight', () => {
    for (const kind of ['sitting', 'scene', 'fight-end'] as const) expect(shot(kind, [])).toEqual(map.explored);
  });

  it('keeps the cells it should around whoever and whatever it is of', () => {
    expect(shot('walk', ['orla'])).toEqual({ x: 5, y: 5, w: 10, h: 10 });
    expect(shot('down', ['orla'])).toEqual({ x: 5, y: 5, w: 10, h: 10 });
    expect(shot('door', ['orla'], { focus: { x: 12, y: 9, w: 1, h: 1 } })).toEqual({ x: 4, y: 3, w: 15, h: 13 });
    expect(shot('reveal', [], { focus: { x: 20, y: 20, w: 6, h: 4 } })).toEqual({ x: 18, y: 18, w: 10, h: 8 });
    expect(shot('fight-start', ['orla', 'kit', 'ogre'])).toEqual({ x: 7, y: 7, w: 36, h: 6 });
  });

  it('a turn takes in the combatants within 8 cells, and nobody else', () => {
    expect(shot('turn', ['orla'])).toEqual({ x: 7, y: 7, w: 10, h: 6 });
    expect(shotFor(beatAt('turn', 0, 1, { tokens: ['orla'] }), [orla, kit], { ...map, fighting: new Set(['orla']) })).toEqual({ x: 7, y: 7, w: 6, h: 6 });
  });

  it('holds still for a card, and for someone who is not on this floor', () => {
    for (const kind of ['handout', 'title', 'read-aloud', 'ping'] as const) expect(shot(kind, ['orla'])).toBeNull();
    expect(shot('walk', ['nobody'])).toBeNull();
  });

  it('frames whoever rolled, everyone who answered a call, and nobody for the DM', () => {
    expect(shot('roll', ['orla'])).toEqual({ x: 5, y: 5, w: 10, h: 10 });
    expect(shot('roll-call', ['orla', 'kit'])).toEqual({ x: 5, y: 5, w: 14, h: 10 });
    expect(shot('roll', [])).toBeNull();
  });
});

describe('travels', () => {
  /** Each seq's table: where Orla and Kit stand after it. */
  const table = (places: [number, number][]) => (seq: number) => {
    const at = places[seq];
    return at && { activeSceneId: 's1', modules: { tokens: { library: {}, byScene: { s1: { orla: { ...orla, x: at[0] }, kit: { ...kit, x: at[1] } } } } } };
  };

  it('is a walk or a roll by someone outside what the moment before was of', () => {
    const door = beatAt('door', 0, 3, { tokens: ['orla'], focus: { x: 10, y: 10, w: 1, h: 1 } });
    const near = beatAt('walk', 1, 1, { tokens: ['orla'] });
    const far = beatAt('walk', 2, 1, { tokens: ['kit'] });
    const same = beatAt('roll', 3, 2, { tokens: ['kit'] });
    const back = beatAt('roll', 4, 2, { tokens: ['orla'] });
    const dm = beatAt('roll', 5, 2, { tokens: [] });
    const led = travels([door, near, far, same, back, dm], table([[10, 40], [11, 40], [11, 41], [11, 41], [11, 41], [11, 41]]));
    expect([...led]).toEqual([far, back]);
  });

  it('counts from where a walk starts, not where it ends', () => {
    const door = beatAt('door', 0, 3, { tokens: ['orla'] });
    const arriving = beatAt('walk', 1, 1, { tokens: ['kit'] });
    expect(travels([door, arriving], table([[10, 40], [10, 12]])).has(arriving)).toBe(true);
    const leaving = beatAt('walk', 1, 1, { tokens: ['kit'] });
    expect(travels([door, leaving], table([[10, 12], [10, 40]])).has(leaving)).toBe(false);
  });

  it('is nothing after a shot of the whole map', () => {
    expect(travels([beatAt('sitting', 0, 3), beatAt('walk', 1, 1, { tokens: ['kit'] })], table([[10, 40], [10, 41]])).size).toBe(0);
  });
});

it('finds the ground cleared on a level, and none where there is no fog', () => {
  // Cells 5 and 10 of a 4 by 3 grid: (1, 1) and (2, 2).
  const region = { minX: 100, minY: 50, cols: 4, rows: 3, bits: btoa(String.fromCharCode(1 << 5, 1 << 2)) };
  expect(exploredRect({ on: true, cleared: { up: region } }, 'up')).toEqual({ x: 101, y: 51, w: 2, h: 2 });
  expect(exploredRect({ on: true, cleared: { up: region } }, 'down')).toBeNull();
  expect(exploredRect({ cleared: { up: region } }, 'up')).toBeNull();
});

describe('the runner', () => {
  const view = { position: { x: 0, y: 0, set: (x: number, y: number) => Object.assign(view.position, { x, y }) }, scale: { x: 1, set: (v: number) => (view.scale.x = v) } };
  const engine = { stage: () => view, viewport: () => ({ width: 800, height: 600 }) };
  /** The world point in the middle of the view. */
  const centre = () => [Math.round(((400 - view.position.x) / view.scale.x) * 10) / 10, Math.round(((300 - view.position.y) / view.scale.x) * 10) / 10];
  let stop: () => void;

  const stand = (x: number) =>
    useSessionStore.setState({
      session: { activeSceneId: 's1', scenes: [], players: [], modules: { tokens: { library: {}, byScene: { s1: { orla: { id: 'orla', x, y: 10, ownerId: 'p1' } } } } } },
    } as never);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    useStore.getState().resetToDefault();
    // One floor, 60 by 40 cells.
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    useStore.setState({
      layers: [
        {
          ...layer,
          mergedFloor: [
            [
              [0, 0],
              [60, 0],
              [60, 40],
              [0, 40],
            ],
          ],
        },
      ],
    });
    view.position.set(0, 0);
    view.scale.set(1);
    setEngineSingleton(engine as never, {} as never);
    stand(10);
    const rows: RecordRow[] = [0, 1, 2, 3].map((seq) => ({ seq, at: seq * 1000, kind: 'write', seat: null, sceneId: 's1', body: { module: 'x', action: 'x', role: 'dm', changes: {} } }));
    const beats = [beatAt('walk', [0, 2], 1, { tokens: ['orla'], at: [0, 2000] }), beatAt('roll', 3, 2)];
    setReplaying(true);
    usePlayer.setState({ timeline: buildTimeline('sess', 'c1', rows, beats), t: 0, index: 0, ended: false });
    stop = startDirector();
  });
  afterEach(() => {
    stop();
    clearEngineSingleton();
    setReplaying(false);
    useCurtain.setState({ phase: 'idle' });
    usePlayer.setState({ timeline: null, t: 0, index: 0 });
    useSessionStore.setState({ session: null });
    vi.useRealTimers();
  });

  it('opens on the moment, then moves only when the walker leaves the middle of the frame', () => {
    expect(centre()).toEqual([10, 10]);
    expect(view.scale.x).toBe(60);
    expect(view.scale.x).toBeLessThanOrEqual(MAX_ZOOM);
    stand(12);
    usePlayer.setState({ t: 100, index: 1 });
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([10, 10]);
    stand(16);
    usePlayer.setState({ t: 200, index: 2 });
    vi.advanceTimersByTime(400);
    expect(centre()[0]).toBeGreaterThan(10);
    expect(centre()[0]).toBeLessThan(16);
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([16, 10]);
  });

  it('is on the walker before the first step, and on whoever rolls', () => {
    const rows = usePlayer.getState().timeline!.rows;
    const put = (x: number) => ({ tokens: { library: {}, byScene: { s1: { orla: { id: 'orla', x: 10, y: 10 }, kit: { id: 'kit', x, y: 10 } } } } });
    const opening = { ...rows[0]!, kind: 'open', body: { modules: put(40), scenes: [], activeSceneId: 's1', players: [] } };
    const beats = [beatAt('door', 0, 3, { tokens: ['orla'] }), beatAt('walk', 1, 1, { tokens: ['kit'] }), beatAt('roll', 2, 2, { tokens: ['orla'] })];
    const timeline = buildTimeline('sess', 'c1', [opening, ...rows.slice(1)], beats);
    const [, walk, roll] = timeline.spans;
    expect([walk!.lead, roll!.lead]).toEqual([500, 500]);
    useSessionStore.setState({ session: { activeSceneId: 's1', scenes: [], players: [], modules: put(40) } } as never);
    usePlayer.setState({ timeline, t: walk!.from - 501, index: 0 });
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([10, 10]);
    usePlayer.setState({ t: walk!.from - 500 });
    vi.advanceTimersByTime(520);
    // Not a step taken yet.
    expect(usePlayer.getState().index).toBe(0);
    expect(centre()).toEqual([40, 10]);
    usePlayer.setState({ t: roll!.from - 500, index: 1 });
    vi.advanceTimersByTime(520);
    expect(centre()).toEqual([10, 10]);
  });

  it('goes up to one and a half times closer than the table lets a watcher', () => {
    usePlayer.setState({ t: 0, index: 0 });
    const small = beatAt('reveal', 0, 3, { focus: { x: 20, y: 20, w: 0, h: 0 } });
    usePlayer.setState({ timeline: buildTimeline('sess', 'c1', usePlayer.getState().timeline!.rows, [small]) });
    vi.advanceTimersByTime(1300);
    // Four cells in 600 px would be 150 a cell.
    expect(view.scale.x).toBeCloseTo(MAX_ZOOM * 1.5, 5);
  });

  it('lets go at once when the watcher takes the camera, and Follow flies back', () => {
    stand(20);
    usePlayer.setState({ t: 200, index: 2 });
    vi.advanceTimersByTime(200);
    cameraMoved();
    const left = centre();
    vi.advanceTimersByTime(2000);
    expect(centre()).toEqual(left);
    expect(useDirector.getState().following).toBe(false);
    useDirector.setState({ following: true });
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([20, 10]);
  });

  it('holds still behind the clouds, takes its shot as they part, and flies after a jump', () => {
    useCurtain.setState({ phase: 'shut' });
    stand(30);
    usePlayer.setState({ t: 200, index: 2 });
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([10, 10]);
    useCurtain.setState({ phase: 'opening' });
    expect(centre()).toEqual([30, 10]);
    stand(31);
    setReplaySound({ seeks: replaySound().seeks + 1 });
    usePlayer.setState({ t: 0, index: 0 });
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([31, 10]);
  });

  it('pulls out to everything at the end, no wider than the map', () => {
    usePlayer.setState({ ended: true });
    vi.advanceTimersByTime(1300);
    expect(centre()).toEqual([30, 20]);
    // The floor's own measure is a hair over its 60 cells.
    expect(view.scale.x).toBeCloseTo(800 / 60, 0);
  });
});
