// The map side of hearing: the segments that stop sound on each level, and each placed sound's
// reach field. Both are kept until the walls or a door change (or the sound moves, grows or
// changes level); a listener moving never works one out again.

import type { OcclusionSegment } from '@dnd/core/src/shared/occlusion';
import { reach, soundSegments, type ReachField } from '@dnd/core/src/shared/hearing';
import type { DoorChild, WallSegment } from '@dnd/core/src/shared/types';
import { resolveDoors, resolveWalls, toOcclusionDoors } from '@dnd/core/src/shared/wallResolve';
import type { Layer, DungeonLayer } from '@dnd/core/src/store/types';

const NONE: readonly OcclusionSegment[] = [];

interface LevelWalls {
  walls: WallSegment[];
  doors: DoorChild[];
}

/** Each level's walls and doors. */
function wallsByLevel(layers: readonly Layer[]): Map<string, LevelWalls> {
  const byLevel = new Map<string, LevelWalls>();
  for (const layer of layers) {
    if (layer.type !== 'dungeon') continue;
    const walls = resolveWalls(layer as DungeonLayer);
    const doors = toOcclusionDoors(
      resolveDoors(layer as DungeonLayer, walls).filter((d) => d.door.visible),
      walls,
    );
    const at = byLevel.get(layer.levelId) ?? { walls: [], doors: [] };
    at.walls.push(...walls);
    at.doors.push(...doors);
    byLevel.set(layer.levelId, at);
  }
  return byLevel;
}

/** What a level's sound-stopping segments are, as text: the same lines in the same places give the same key. */
const segmentsKey = (segments: readonly OcclusionSegment[]): string =>
  segments.map((s) => s.points.map(([x, y]) => `${x},${y}`).join(' ')).join('|');

export class HearingMap {
  private layers: readonly Layer[] | null = null;
  private segments = new Map<string, { key: string; segments: readonly OcclusionSegment[] }>();
  private fields = new Map<string, { key: string; segments: readonly OcclusionSegment[]; field: ReachField }>();

  /**
   * Read the map's layers. A level keeps its segments (and so every reach field worked out on
   * them) while the lines that stop sound there are the same; a wall that moves, a door that
   * opens or turns into an archway, gives the level new ones.
   */
  setLayers(layers: readonly Layer[]): void {
    if (layers === this.layers) return;
    this.layers = layers;
    const next = new Map<string, { key: string; segments: readonly OcclusionSegment[] }>();
    for (const [level, w] of wallsByLevel(layers)) {
      const segments = soundSegments(w.walls, w.doors);
      const key = segmentsKey(segments);
      const held = this.segments.get(level);
      next.set(level, held && held.key === key ? held : { key, segments });
    }
    this.segments = next;
  }

  segmentsOf = (levelId: string | undefined): readonly OcclusionSegment[] =>
    (levelId !== undefined ? this.segments.get(levelId)?.segments : undefined) ?? NONE;

  /** A placed sound's reach field, kept under its id until the sound or its level's walls change. */
  fieldOf = (sound: { id: string; x: number; y: number; range: number }, levelId: string | undefined): ReachField => {
    const segments = this.segmentsOf(levelId);
    const key = `${sound.x},${sound.y},${sound.range},${levelId ?? ''}`;
    const held = this.fields.get(sound.id);
    if (held && held.key === key && held.segments === segments) return held.field;
    const field = reach(sound, sound.range, segments);
    this.fields.set(sound.id, { key, segments, field });
    return field;
  };

  /** A trap's one-shot: worked out once, when it fires. */
  cueField = (cue: { x: number; y: number; range: number }, levelId: string | undefined): ReachField =>
    reach(cue, cue.range, this.segmentsOf(levelId));
}
