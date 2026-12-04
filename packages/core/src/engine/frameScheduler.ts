// Which part of the picture changed since the last frame, read off Pixi's own change queues.
//
// A frame is drawn only when something on screen changed. Pixi already records every change
// it has to act on — a moved, shown, hidden, faded or redrawn object is queued in its render
// group until the next draw empties the queue — so "did anything change" is a look at those
// queues, never a list of call sites that have to remember to say so. What Pixi cannot see (a
// shader's clock, a picture drawn into an offscreen texture) is asked for explicitly through
// `RenderEngine.requestRender`.
//
// The table splits the picture in two: the map (the world container: ground, walls, props,
// shadows) is kept as a picture of its own, and the screen layers over it (lighting multiply,
// fog, tokens, marks) are drawn over that picture. So the answer is a scope: 'live' when only
// the screen layers changed, 'camera' when the map only moved under the camera (the kept
// picture is posed again), 'all' when the map itself did.
//
// Reads Pixi v8 internals (RenderGroup.structureDidChange, childrenToUpdate,
// childrenRenderablesToUpdate, renderGroupChildren); frameScheduler.test.ts pins them.

import type { Container } from 'pixi.js';

/** Narrowest first: each scope's frame also draws everything a narrower one would. */
export type FrameScope = 'none' | 'live' | 'camera' | 'all';

const ORDER: Record<FrameScope, number> = { none: 0, live: 1, camera: 2, all: 3 };

interface Queue {
  list: (Container | null)[];
  index: number;
}

interface GroupQueues {
  root: Container;
  structureDidChange: boolean;
  childrenToUpdate: Record<number, Queue>;
  childrenRenderablesToUpdate: Queue;
  renderGroupChildren: GroupQueues[];
}

const groupOf = (container: Container): GroupQueues | null =>
  ((container as unknown as { renderGroup?: GroupQueues | null }).renderGroup ?? null);

function queued(queue: Queue, visit: (c: Container) => boolean): boolean {
  for (let i = 0; i < queue.index; i++) {
    const c = queue.list[i];
    if (c && visit(c)) return true;
  }
  return false;
}

/** Whether this render group or any group under it has a change waiting to be drawn. */
export function groupChanged(group: GroupQueues): boolean {
  if (group.structureDidChange) return true;
  for (const depth in group.childrenToUpdate) {
    if (group.childrenToUpdate[depth].index > 0) return true;
  }
  if (group.childrenRenderablesToUpdate.index > 0) return true;
  return group.renderGroupChildren.some(groupChanged);
}

/** What `classify` needs to know about the stage beyond Pixi's queues. */
export interface StageParts {
  stage: Container;
  /** The map: everything under it is kept as a picture. */
  world: Container;
  /** The screen layers drawn over the kept picture. */
  live: Container;
  /** Stage children whose queued entries are the scheduler's own (the kept picture's sprite). */
  own: ReadonlySet<Container>;
  /** The world's transform as the scheduler last left it: queued with nothing different is its own toggle, not a camera move. */
  worldAt: string | null;
}

/** The world's camera and display state, to tell a camera move from the scheduler's own toggle. */
export function worldKey(world: Container): string {
  const { x, y } = world.position;
  const { x: sx, y: sy } = world.scale;
  return `${x},${y},${sx},${sy},${world.rotation},${world.pivot.x},${world.pivot.y}|${world.alpha},${world.visible}`;
}

/** The part of `worldKey` past the pose: how the world is shown, not where. */
const shownPart = (key: string): string => key.slice(key.lastIndexOf('|'));

/**
 * What changed since the last draw: nothing, only the screen layers over the map, only the
 * camera over the map, or the map.
 *
 * The world and the screen layers are render groups of their own, so a change under either
 * lands in that group's queue and says which side it is on. The stage's own queue holds only
 * the two of them and the kept picture's sprite: the world queued there is a camera move unless
 * its transform is the one the scheduler left (`worldAt`) — the scheduler's own show/hide —
 * and the stage's structure flag is always the scheduler's own toggling. A world faded or
 * hidden is a change to the picture, not a camera move.
 */
export function classify(parts: StageParts): FrameScope {
  const stage = groupOf(parts.stage);
  const world = groupOf(parts.world);
  const live = groupOf(parts.live);
  // Not split into groups yet (the first frame, or a stage this does not know): draw it all.
  if (!stage || !world || !live) return 'all';
  if (groupChanged(world)) return 'all';
  let camera = false;
  const stageMoved = (c: Container): boolean => {
    if (parts.own.has(c) || c === parts.live) return false;
    if (c === parts.world) {
      if (parts.worldAt === null) return true;
      const now = worldKey(parts.world);
      if (now === parts.worldAt) return false;
      if (shownPart(now) !== shownPart(parts.worldAt)) return true;
      camera = true;
      return false;
    }
    return true;
  };
  for (const depth in stage.childrenToUpdate) {
    if (queued(stage.childrenToUpdate[depth], stageMoved)) return 'all';
  }
  if (queued(stage.childrenRenderablesToUpdate, stageMoved)) return 'all';
  for (const child of stage.renderGroupChildren) {
    if (child === world || child === live) continue;
    if (groupChanged(child)) return 'all';
  }
  if (camera) return 'camera';
  return groupChanged(live) ? 'live' : 'none';
}

/** The wider of two scopes. */
export function widen(a: FrameScope, b: FrameScope): FrameScope {
  return ORDER[a] >= ORDER[b] ? a : b;
}
