// The speed limit's highlight: while a token is selected in a fight, the cells it can reach this
// turn, as the server worked them out for this seat (`TokensState.reach`). Two flat zones, its
// speed over a Dash, each with one thin line round it. It lies on the ground: over the players'
// fog, under the tokens.

import { Container, Graphics } from 'pixi.js';
import type { TokenReach, TokensState } from '@dnd/mechanics/tokens';
import { LINE_INK, LINE_WHITE, OVERLAY_INK, OVERLAY_INK_ALPHA, OVERLAY_WHITE } from '@dnd/core/src/engine/overlayPalette';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { addScreenOverlay, mountWhenEngineReady, shownMaskOf } from '../../renderer/overlayLayer';
import { isReplaying } from '../../replay/replaying';
import { shownSceneId, useSessionStore } from '../../session/store';
import { useAsPlayers } from '../fog/asPlayers';
import { useTokenInteraction } from './drag';
import { tokensOf } from './TokenRenderer';

const NEAR_ALPHA = 0.26;
const FAR_ALPHA = 0.1;

/**
 * The closed lines round a set of cells (low corners, x and y in turn), holes included, each a
 * flat list of points with the ones along a straight run left out.
 */
export function zoneOutline(cells: readonly number[]): number[][] {
  const held = new Set<string>();
  for (let i = 0; i < cells.length; i += 2) held.add(`${cells[i]},${cells[i + 1]}`);
  // Each side facing out, walked with the zone on its right: from a corner to the next ones.
  const sides = new Map<string, [number, number][]>();
  const side = (x0: number, y0: number, x1: number, y1: number): void => {
    const from = `${x0},${y0}`;
    const to = sides.get(from);
    if (to) to.push([x1, y1]);
    else sides.set(from, [[x1, y1]]);
  };
  for (let i = 0; i < cells.length; i += 2) {
    const [x, y] = [cells[i], cells[i + 1]];
    if (!held.has(`${x},${y - 1}`)) side(x, y, x + 1, y);
    if (!held.has(`${x + 1},${y}`)) side(x + 1, y, x + 1, y + 1);
    if (!held.has(`${x},${y + 1}`)) side(x + 1, y + 1, x, y + 1);
    if (!held.has(`${x - 1},${y}`)) side(x, y + 1, x, y);
  }
  const loops: number[][] = [];
  for (const start of sides.keys()) {
    while (sides.get(start)!.length > 0) {
      const points: [number, number][] = [];
      let at = start;
      do {
        const next = sides.get(at)!.pop()!;
        points.push(next);
        at = `${next[0]},${next[1]}`;
      } while (at !== start);
      const corners = points.filter(([x, y], i) => {
        const [px, py] = points[(i + points.length - 1) % points.length];
        const [nx, ny] = points[(i + 1) % points.length];
        return !((px === x && x === nx) || (py === y && y === ny));
      });
      loops.push(corners.flat());
    }
  }
  return loops;
}

/** The selected token's reach on the scene on screen, or null: no fight, not in it, or not this seat's to see. */
export function shownReach(tokens: TokensState | undefined, sceneId: string | null, selectedId: string | null): TokenReach | null {
  const reach = selectedId ? tokens?.reach?.[selectedId] : undefined;
  return reach && tokensOf(tokens, sceneId).some((t) => t.id === selectedId) ? reach : null;
}

function mountReachLayer(engine: RenderEngine, sceneGraph: SceneGraph): () => void {
  // A replay is watched, not played: nobody is choosing where to go.
  if (isReplaying()) return () => {};
  const world = sceneGraph.worldContainer;
  const layer = new Container();
  const fill = new Graphics();
  const lines = new Graphics();
  layer.addChild(fill, lines);
  addScreenOverlay(sceneGraph, layer, 'reachOverlay');

  let target: TokenReach | null = null;
  let outlines: number[][] = [];
  let lastZoom = NaN;

  const sync = (): void => {
    const next = shownReach(
      useSessionStore.getState().session?.modules?.tokens as TokensState | undefined,
      shownSceneId(),
      useTokenInteraction.getState().selectedId,
    );
    if (next?.tokenId === target?.tokenId && next?.near === target?.near && next?.far === target?.far) return;
    target = next;
    fill.clear();
    lines.clear();
    lastZoom = NaN;
    outlines = next ? [...zoneOutline([...next.near, ...next.far]), ...zoneOutline(next.near)] : [];
    if (!next) return;
    for (const [cells, alpha] of [[next.far, FAR_ALPHA], [next.near, NEAR_ALPHA]] as const) {
      if (cells.length === 0) continue;
      for (let i = 0; i < cells.length; i += 2) fill.rect(cells[i], cells[i + 1], 1, 1);
      fill.fill({ color: OVERLAY_WHITE, alpha });
    }
  };

  const redraw = (zoom: number): void => {
    lines.clear();
    if (outlines.length === 0) return;
    for (const [width, color, alpha] of [[LINE_INK, OVERLAY_INK, OVERLAY_INK_ALPHA], [LINE_WHITE, OVERLAY_WHITE, 0.95]] as const) {
      for (const points of outlines) lines.poly(points, true);
      lines.stroke({ color, width: width / zoom, alpha });
    }
  };

  const tick = (): void => {
    // Hidden with its token: one on a floor this seat is not looking at is not drawn.
    const tokens = sceneGraph.overlayContainer.getChildByLabel('tokenLayer');
    layer.visible = !!target && !!tokens?.getChildByLabel(`token-${target.tokenId}`);
    if (!layer.visible) return;
    layer.position.copyFrom(world.position);
    layer.scale.copyFrom(world.scale);
    // The DM's "As players see it" shows no more ground than the players have.
    const stencil = useAsPlayers.getState().on ? shownMaskOf(sceneGraph) : null;
    if (layer.mask !== stencil) layer.mask = stencil;
    const zoom = engine.stage().scale.x || 1;
    if (zoom === lastZoom) return;
    lastZoom = zoom;
    redraw(zoom);
  };

  const unsubscribers = [useSessionStore.subscribe(sync), useTokenInteraction.subscribe(sync)];
  const ticker = engine.ticker();
  ticker.add(tick);
  sync();

  return () => {
    for (const off of unsubscribers) off();
    // The engine may already be gone (GameRenderer unmounting first), and touching it then throws.
    try {
      ticker.remove(tick);
      if (!layer.destroyed) layer.destroy({ children: true });
    } catch {
      /* engine torn down first */
    }
  };
}

export const mountReachLayerWhenReady = (pollMs?: number): (() => void) => mountWhenEngineReady(mountReachLayer, pollMs);
