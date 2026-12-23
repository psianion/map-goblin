import type { Span } from './storyTime';

type Point = [number, number];

/** One stretch of a character's way. */
export interface Route {
  token: string;
  path: Point[];
}

/** Walks that begin this near the last one's end are one line, cells. */
const JOIN = 1;

/** Each owned token's way over one floor of one scene, in stretches: a new one starts where the last did not end. */
export function routesOf(spans: readonly Span[], sceneId: string, onFloor: (levelId: string | undefined) => boolean, owned: ReadonlySet<string>): Route[] {
  const routes = new Map<string, Point[][]>();
  for (const { beat } of spans) {
    if (beat.kind !== 'walk' || beat.sceneId !== sceneId || !onFloor(beat.levelId)) continue;
    for (const [token, path] of Object.entries(beat.paths ?? {})) {
      if (!owned.has(token) || path.length === 0) continue;
      const known = routes.get(token) ?? [];
      const end = known.at(-1)?.at(-1);
      if (end && Math.hypot(end[0] - path[0]![0], end[1] - path[0]![1]) <= JOIN) known.at(-1)!.push(...path);
      else known.push([...path]);
      routes.set(token, known);
    }
  }
  return [...routes].flatMap(([token, paths]) => paths.map((path) => ({ token, path })));
}
