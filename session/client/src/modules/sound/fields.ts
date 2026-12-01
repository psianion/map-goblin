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

/** Each level's walls and doors, and a key that changes only when one of them does. */
function wallsByLevel(layers: readonly Layer[]): { byLevel: Map<string, LevelWalls>; key: string } {
  const byLevel = new Map<string, LevelWalls>();
  const key: string[] = [];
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
    key.push(layer.levelId, ...walls.map((w) => `${w.id}/${w.points.length}`), ...doors.map((d) => `${d.id}:${d.state}`));
  }
  return { byLevel, key: key.join('|') };
}

export class HearingMap {
  private layers: readonly Layer[] | null = null;
  private key = '';
  private segments = new Map<string, readonly OcclusionSegment[]>();
  private fields = new Map<string, { key: string; segments: readonly OcclusionSegment[]; field: ReachField }>();

  /** Read the map's layers; the segments are rebuilt only when a wall or a door changed. */
  setLayers(layers: readonly Layer[]): void {
    if (layers === this.layers) return;
    this.layers = layers;
    const { byLevel, key } = wallsByLevel(layers);
    if (key === this.key) return;
    this.key = key;
    this.segments = new Map([...byLevel].map(([level, w]) => [level, soundSegments(w.walls, w.doors)]));
  }

  segmentsOf = (levelId: string | undefined): readonly OcclusionSegment[] =>
    (levelId !== undefined ? this.segments.get(levelId) : undefined) ?? NONE;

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
