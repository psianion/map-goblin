import { describe, expect, it } from 'vitest';
import { Container, Graphics, Sprite } from 'pixi.js';
import { classify, widen, worldKey, type StageParts } from './frameScheduler';

/** What a draw does to Pixi's queues: empties them, and marks every object as up to date. */
function drawn(container: Container): void {
  const group = (container as unknown as { renderGroup: Group }).renderGroup;
  const clear = (g: Group): void => {
    g.structureDidChange = false;
    for (const depth in g.childrenToUpdate) g.childrenToUpdate[depth].index = 0;
    g.childrenRenderablesToUpdate.index = 0;
    g.renderGroupChildren.forEach(clear);
  };
  clear(group);
  const settle = (c: Container): void => {
    const flags = c as unknown as { didChange: boolean; didViewUpdate: boolean };
    flags.didChange = false;
    flags.didViewUpdate = false;
    c.children.forEach(settle);
  };
  settle(container);
}

interface Group {
  structureDidChange: boolean;
  childrenToUpdate: Record<number, { list: unknown[]; index: number }>;
  childrenRenderablesToUpdate: { list: unknown[]; index: number };
  renderGroupChildren: Group[];
}

/** The engine's stage as `drawOnChange` builds it: kept-map sprite, world, screen layers. */
function table() {
  const stage = new Container();
  const world = new Container();
  const live = new Container();
  const kept = new Sprite();
  stage.enableRenderGroup();
  stage.addChild(kept, world, live);
  world.enableRenderGroup();
  live.enableRenderGroup();
  const wall = new Graphics();
  const walls = new Container();
  walls.addChild(wall);
  world.addChild(walls);
  const token = new Container();
  live.addChild(token);
  const parts = (worldAt: string | null = worldKey(world)): StageParts => ({ stage, world, live, own: new Set([kept]), worldAt });
  drawn(stage);
  return { stage, world, live, kept, wall, token, parts };
}

describe('classify', () => {
  it('reads nothing when nothing changed', () => {
    const t = table();
    expect(classify(t.parts())).toBe('none');
  });

  it('reads a change in the screen layers as live', () => {
    const t = table();
    t.token.position.set(3, 4);
    expect(classify(t.parts())).toBe('live');
  });

  it('reads a screen layer added or removed as live', () => {
    const t = table();
    t.live.addChild(new Container());
    expect(classify(t.parts())).toBe('live');
    drawn(t.stage);
    t.live.removeChild(t.token);
    expect(classify(t.parts())).toBe('live');
  });

  it('reads a change in the world as all', () => {
    const t = table();
    t.wall.clear().rect(0, 0, 2, 2).fill(0xffffff);
    expect(classify(t.parts())).toBe('all');
  });

  it('reads a piece removed from the world as all', () => {
    const t = table();
    t.wall.parent!.removeChild(t.wall);
    expect(classify(t.parts())).toBe('all');
  });

  it('reads a camera move as camera: a pan and a zoom', () => {
    const t = table();
    const lastDrawn = t.parts();
    t.world.position.set(10, 0);
    expect(classify(lastDrawn)).toBe('camera');
    drawn(t.stage);
    const panned = t.parts();
    t.world.scale.set(1.3);
    expect(classify(panned)).toBe('camera');
  });

  it('reads a camera move with a screen layer changed as camera, which draws both', () => {
    const t = table();
    const lastDrawn = t.parts();
    t.world.position.set(10, 0);
    t.token.position.set(3, 4);
    expect(classify(lastDrawn)).toBe('camera');
  });

  it('reads a camera move with the map changed as all', () => {
    const t = table();
    const lastDrawn = t.parts();
    t.world.position.set(10, 0);
    t.wall.clear().rect(0, 0, 2, 2).fill(0xffffff);
    expect(classify(lastDrawn)).toBe('all');
  });

  it('reads the world faded or hidden as all, not as a camera move', () => {
    const t = table();
    const lastDrawn = t.parts();
    t.world.alpha = 0.5;
    expect(classify(lastDrawn)).toBe('all');
  });

  it('reads the first frame’s world as all', () => {
    const t = table();
    t.world.position.set(10, 0);
    expect(classify(t.parts(null))).toBe('all');
  });

  it('ignores its own show and hide of the world and the kept picture', () => {
    const t = table();
    t.world.renderable = false;
    t.kept.renderable = true;
    drawn(t.stage);
    t.world.renderable = true;
    t.kept.renderable = false;
    expect(classify(t.parts())).toBe('none');
  });

  it('still sees a camera move that lands on its own toggle', () => {
    const t = table();
    const worldAt = worldKey(t.world);
    t.world.renderable = false;
    drawn(t.stage);
    t.world.renderable = true;
    t.world.scale.set(2);
    expect(classify(t.parts(worldAt))).toBe('camera');
  });

  it('draws it all before the stage is split into groups', () => {
    const stage = new Container();
    const world = new Container();
    const live = new Container();
    stage.addChild(world, live);
    expect(classify({ stage, world, live, own: new Set(), worldAt: null })).toBe('all');
  });
});

describe('widen', () => {
  it('keeps the wider scope', () => {
    expect(widen('none', 'live')).toBe('live');
    expect(widen('live', 'all')).toBe('all');
    expect(widen('all', 'none')).toBe('all');
    expect(widen('none', 'none')).toBe('none');
  });

  it('puts camera between live and all', () => {
    expect(widen('live', 'camera')).toBe('camera');
    expect(widen('camera', 'none')).toBe('camera');
    expect(widen('camera', 'all')).toBe('all');
    expect(widen('all', 'camera')).toBe('all');
  });
});
