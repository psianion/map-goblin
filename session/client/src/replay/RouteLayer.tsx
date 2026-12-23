// The party's way through the floor the night ended on, one dotted line per character, drawn in
// cells over the map like the marks layer. It breaks around the tokens standing on it.

import { useEffect, useMemo, useRef } from 'react';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { tokenLevelId } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import { SIZE_CELLS, type Token, type TokensState } from '@dnd/mechanics/tokens';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { useModuleState, useSessionStore } from '../session/store';
import { smoothPath } from '../shell/marks/geometry';
import { usePlayer } from './player';
import { routesOf } from './route';

/** Dots in screen pixels whatever the zoom: round caps on dashes of no length. */
const dots = (width: number, colour: string) =>
  ({ fill: 'none', stroke: `var(--${colour})`, strokeWidth: width, strokeLinecap: 'round', strokeDasharray: '0.01 13', vectorEffect: 'non-scaling-stroke' }) as const;
const start = (width: number, colour: string) => ({ ...dots(width, colour), strokeDasharray: undefined });

export function RouteLayer() {
  const group = useRef<SVGGElement>(null);
  const spans = usePlayer((s) => s.timeline?.spans);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const tokens = useModuleState<TokensState>('tokens');
  const levels = useStore((s) => s.levels);
  const active = useStore((s) => s.ui.activeLevelId);
  const asPlayers = useAsPlayers((s) => s.on);

  const { routes, standing } = useMemo(() => {
    const all: Token[] = Object.values((sceneId && tokens?.byScene?.[sceneId]) || {});
    const onFloor = (levelId: string | undefined) => tokenLevelId({ levels }, levelId) === tokenLevelId({ levels }, active);
    return {
      routes: spans && sceneId ? routesOf(spans, sceneId, onFloor, new Set(all.filter((t) => t.ownerId).map((t) => t.id))) : [],
      standing: all.filter((t) => onFloor(t.levelId) && !(asPlayers && t.hidden)),
    };
  }, [spans, sceneId, tokens, levels, active, asPlayers]);

  // The camera is the engine's, so the line follows it frame by frame, without React.
  useEffect(() => {
    let frame = 0;
    const tick = (): void => {
      const stage = getEngineSingleton()?.engine.stage();
      if (stage) group.current?.setAttribute('transform', `translate(${stage.position.x} ${stage.position.y}) scale(${stage.scale.x})`);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, []);

  if (routes.length === 0) return null;
  const points = routes.flat();
  const x = Math.min(...points.map((p) => p[0])) - 1;
  const y = Math.min(...points.map((p) => p[1])) - 1;
  const box = { x, y, width: Math.max(...points.map((p) => p[0])) + 1 - x, height: Math.max(...points.map((p) => p[1])) + 1 - y };
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-hidden" aria-hidden data-testid="replay-route">
      <g ref={group}>
        <mask id="route-under-tokens" maskUnits="userSpaceOnUse" {...box}>
          <rect {...box} fill="white" />
          {standing.map((t) => (
            <circle key={t.id} cx={t.x} cy={t.y} r={(SIZE_CELLS[t.size] ?? 1) / 2} fill="black" />
          ))}
        </mask>
        <g mask="url(#route-under-tokens)">
          {routes.map((route, i) => {
            const d = smoothPath(route);
            const from = `M${route[0]![0]} ${route[0]![1]}h0.001`;
            return (
              <g key={i}>
                <path d={d} style={dots(9, 'ink')} />
                <path d={d} style={dots(6, 'panel')} />
                <path d={from} style={start(15.5, 'ink')} />
                <path d={from} style={start(12.5, 'panel')} />
              </g>
            );
          })}
        </g>
      </g>
    </svg>
  );
}
