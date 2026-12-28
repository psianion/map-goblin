// The speed limit on the map: where a token can go this turn, the walk it would take under a drag,
// and the way it has come, all from what the server worked out for this seat (`TokensState.reach`).
// A soft line in the token's ring colour goes round its speed and a dashed one round its Dash,
// with no fill. It all lies on the ground: over the players' fog, under the tokens.

import { Container, Graphics, MeshSimple, Text, Texture } from 'pixi.js';
import type { Token, TokenReach, TokensState } from '@dnd/mechanics/tokens';
import { OVERLAY_INK, OVERLAY_WHITE } from '@dnd/core/src/engine/overlayPalette';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { addScreenOverlay, mountWhenEngineReady, shownMaskOf } from '../../renderer/overlayLayer';
import { isReplaying } from '../../replay/replaying';
import { shownSceneId, useSessionStore } from '../../session/store';
import { useAsPlayers } from '../fog/asPlayers';
import { useDragPoint, useTokenInteraction } from './drag';
import { bendLine, cutLine, dashes, dashLabelSpot, glowStrip } from './reachLines';
import { liveGuide, nextTrail, turnOf, widthOf, type DragGuide, type Spot, type Trail } from './reachPath';
import { DISPOSITION_COLOR, ringColour, tokenGhost, tokensOf } from './TokenRenderer';

/** The secret doors' amber (`doors.ts`): past the speed. */
const AMBER = 0xe0b252;
/** The dark theme's danger, which reads on a map: out of reach. */
const RED = 0xf08a7e;

/** The outline's corners, and the walk's, in cells. */
const OUTLINE_TURN = 0.45;
const WALK_TURN = 0.3;
/** The glow's half width: pixels, and never more of a cell than its corners can turn. */
const GLOW = 12;
const GLOW_MOST = 0.4;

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

/**
 * The reach shown on the scene on screen: the selected token's, else that of the player's own
 * token on its turn (`ownTurn`). Null with no fight, for a token not in it, or not this seat's to see.
 */
export function shownReach(
  tokens: TokensState | undefined,
  sceneId: string | null,
  selectedId: string | null,
  ownTurn: string | null = null,
): TokenReach | null {
  const on = (id: string | null): TokenReach | undefined =>
    id && tokensOf(tokens, sceneId).some((t) => t.id === id) ? tokens?.reach?.[id] : undefined;
  return on(selectedId) ?? on(ownTurn) ?? null;
}

/** A ring colour a quarter lighter, so a dark one still shows on a dark floor. */
export const lifted = (color: number): number =>
  [16, 8, 0].reduce((out, shift) => {
    const c = (color >> shift) & 0xff;
    return out | (Math.round(c + (255 - c) * 0.25) << shift);
  }, 0);

/** One ramp of light across the glow: full on the line, to nothing at both edges with no step. */
let ramp: Texture | null = null;
function glowRamp(): Texture {
  if (ramp && !ramp.destroyed) return ramp;
  const canvas = document.createElement('canvas');
  const n = 128;
  [canvas.width, canvas.height] = [1, n];
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(1, n);
  for (let i = 0; i < n; i++) {
    const t = Math.abs(((i + 0.5) / n) * 2 - 1);
    image.data.set([255, 255, 255, Math.round(255 * (1 - t * t) ** 2)], i * 4);
  }
  ctx.putImageData(image, 0, 0);
  ramp = Texture.from(canvas);
  return ramp;
}

const flat = (spots: readonly Spot[]): number[] => spots.flat();

/** A line over a slightly wider ink one, so it reads on any map; widths in pixels. */
function inked(g: Graphics, lines: readonly number[][], color: number, width: number, zoom: number, alpha = 1, ink = 0.6): void {
  for (const [c, w, a] of [[OVERLAY_INK, width + 2, ink * alpha], [color, width, alpha]] as const) {
    let drawn = false;
    for (const line of lines) {
      if (line.length < 4) continue;
      g.poly(line, false);
      drawn = true;
    }
    if (drawn) g.stroke({ color: c, width: w / zoom, alpha: a, cap: 'round', join: 'round' });
  }
}

/** The walk under a drag: white to the end of its speed, amber and dashed past it, a dot on each square. */
function drawWalk(g: Graphics, guide: DragGuide, limited: boolean, to: Spot, width: number, zoom: number): void {
  const { walk, near, kind } = guide;
  const last = walk.length - 1;
  const [ex, ey] = walk[last];
  const short = kind === 'short';
  const color = last > near ? AMBER : OVERLAY_WHITE;
  if (last > 0 || short) {
    const half = width / 2 - 1.5 / zoom;
    g.roundRect(ex - half, ey - half, half * 2, half * 2, 0.16)
      .fill({ color, alpha: short ? 0.34 : 0.24 })
      .stroke({ color, width: (short ? 2.5 : 1.5) / zoom });
  }
  if (last > 0) {
    // Clear of the copy at the start and of the token at the end; one step has no room for both.
    const [head, tail] = [last > 1 ? width / 2 + 0.06 : 0, short ? 0 : width / 2 + 0.12];
    const { points, dropped } = cutLine(walk, head, tail);
    const turnsAt = near - dropped;
    if (turnsAt > 0) inked(g, [bendLine(flat(points.slice(0, turnsAt + 1)), WALK_TURN, false)], OVERLAY_WHITE, 3, zoom);
    if (turnsAt < points.length - 1) {
      const rest = bendLine(flat(points.slice(Math.max(0, turnsAt))), WALK_TURN, false);
      inked(g, dashes(rest, false, 7 / zoom, 6.5 / zoom), AMBER, 3, zoom);
    }
    const [sx, sy] = walk[0];
    for (let i = 1; i <= last; i++) {
      const [x, y] = walk[i];
      if (Math.hypot(x - sx, y - sy) < head || (!short && Math.hypot(x - ex, y - ey) < tail)) continue;
      g.circle(x, y, 4 / zoom)
        .fill({ color: i > near ? AMBER : OVERLAY_WHITE })
        .stroke({ color: OVERLAY_INK, width: 1.25 / zoom, alpha: 0.65 });
    }
    if (!short) {
      const [ax, ay] = points[points.length - 1];
      const [px, py] = walk[last - 1];
      const d = Math.hypot(ex - px, ey - py) || 1;
      const [ux, uy] = [(ex - px) / d / zoom, (ey - py) / d / zoom];
      const arrow = [[9, 0], [-4.5, -8.5], [-1.5, 0], [-4.5, 8.5]].flatMap(([a, b]) => [ax + a * ux - b * uy, ay + a * uy + b * ux]);
      g.poly(arrow, true).stroke({ color: OVERLAY_INK, width: 3 / zoom, alpha: 0.7, join: 'round' });
      g.poly(arrow, true).fill({ color });
    }
  }
  // From the last square it can reach on to the token.
  if (short) {
    const { points } = cutLine([walk[last], to], width / 2, width / 2);
    if (points.length === 2) inked(g, dashes(flat(points), false, 6 / zoom, 6 / zoom), limited ? RED : AMBER, 2.25, zoom);
  }
}

/** Kept past a remount: the way the token has come this turn, for as long as this page is open. */
let trail: Trail | null = null;

function mountReachLayer(engine: RenderEngine, sceneGraph: SceneGraph): () => void {
  // A replay is watched, not played: nobody is choosing where to go.
  if (isReplaying()) return () => {};
  const world = sceneGraph.worldContainer;
  const layer = new Container();
  const area = new Container();
  const glows = new Container<MeshSimple>();
  const lines = new Graphics();
  const label = dashLabel();
  area.addChild(glows, lines, label);
  const way = new Graphics();
  const ghosts = new Container();
  const walk = new Graphics();
  layer.addChild(area, way, ghosts, walk);
  addScreenOverlay(sceneGraph, layer, 'reachOverlay');

  let target: TokenReach | null = null;
  let color = OVERLAY_WHITE;
  let near: number[][] = [];
  let outer: number[][] = [];
  let turnId: string | null = null;
  let shownTrail: Trail | null = null;
  let live: { token: Token; guide: DragGuide; limited: boolean; to: Spot } | null = null;
  let liveKey: unknown[] = [];
  let ghostOf: Token | null = null;
  let stale = true;
  let lastZoom = NaN;

  const sync = (): void => {
    const { session, you } = useSessionStore.getState();
    const tokens = session?.modules?.tokens as TokensState | undefined;
    const sceneId = shownSceneId();
    const turn = turnOf(session, sceneId);
    const scene = sceneId ? tokens?.byScene?.[sceneId] : undefined;
    const mover = turn ? scene?.[turn.tokenId] : undefined;
    const { drag } = useDragPoint.getState();

    const moverReach = mover && tokens?.reach?.[mover.id];
    trail = mover && moverReach ? nextTrail(trail, `${turn!.round}|${mover.id}`, moverReach, mover.size, mover) : null;
    turnId = mover?.id ?? null;
    // The path from the turn's start stands in for it while the token is in the hand.
    const nextWay = drag && drag.id === turnId ? null : trail;
    if (nextWay !== shownTrail) {
      shownTrail = nextWay;
      stale = true;
    }

    const ownTurn = you?.role === 'player' && mover?.ownerId === you.identityId ? mover.id : null;
    const shown = shownReach(tokens, sceneId, useTokenInteraction.getState().selectedId, ownTurn);
    const next = shown && drag?.held?.tokenId === shown.tokenId ? drag.held : shown;
    const token = next ? scene?.[next.tokenId] : undefined;
    const ring = token ? (ringColour(token) ?? DISPOSITION_COLOR[token.disposition] ?? OVERLAY_WHITE) : color;
    if (next?.tokenId !== target?.tokenId || next?.near !== target?.near || next?.far !== target?.far || ring !== color) {
      target = next;
      color = ring;
      near = next ? zoneOutline(next.near) : [];
      outer = next && next.far.length > 0 ? zoneOutline([...next.near, ...next.far]) : [];
      const at = next ? dashLabelSpot(outer, next.near) : null;
      label.visible = !!at;
      if (at) label.position.set(at.x, at.y);
      stale = true;
    }

    const role = you?.role;
    const reach = drag ? (drag.held ?? tokens?.reach?.[drag.id]) : undefined;
    const key = [drag?.id, drag?.x, drag?.y, reach, session?.modules?.table, turnId];
    if (key.some((k, i) => k !== liveKey[i])) {
      liveKey = key;
      const found = liveGuide(session, sceneId, role, drag);
      live = found && drag ? { ...found, to: [drag.x, drag.y] } : null;
      stale = true;
    }
    if ((live?.token.id ?? null) !== (ghostOf?.id ?? null)) {
      for (const old of ghosts.removeChildren()) old.destroy({ children: true });
      ghostOf = live?.token ?? null;
      if (ghostOf) ghosts.addChild(tokenGhost(ghostOf)).position.set(0, 0);
    }
  };

  // A mesh leaves its geometry behind when it goes.
  const dropGlows = (): void => {
    for (const old of glows.removeChildren()) {
      const { geometry } = old;
      old.destroy();
      geometry.destroy();
    }
  };

  const redraw = (zoom: number): void => {
    lines.clear();
    dropGlows();
    const bright = lifted(color);
    for (const line of outer) for (const dash of dashes(bendLine(line, OUTLINE_TURN, true), true, 6 / zoom, 6 / zoom)) lines.poly(dash, false);
    if (outer.length > 0) lines.stroke({ color: bright, width: 2 / zoom, alpha: 0.75, cap: 'butt' });
    const rounds = near.map((line) => bendLine(line, OUTLINE_TURN, true));
    for (const round of rounds) {
      const { positions, uvs, indices } = glowStrip(round, Math.min(GLOW / zoom, GLOW_MOST));
      const glow = new MeshSimple({ texture: glowRamp(), vertices: positions, uvs, indices });
      glow.tint = color;
      glow.alpha = 0.9;
      glows.addChild(glow);
      lines.poly(round, true);
    }
    if (rounds.length > 0) lines.stroke({ color: bright, width: 2.5 / zoom, join: 'round' });
    label.scale.set(1 / zoom);

    way.clear();
    if (shownTrail && shownTrail.squares.length > 1) {
      inked(way, [bendLine(flat(shownTrail.squares), WALK_TURN, false)], OVERLAY_WHITE, 2, zoom, 0.5, 0.35);
      for (const [x, y] of shownTrail.squares.slice(0, -1)) way.circle(x, y, 3.5 / zoom);
      way.fill({ color: OVERLAY_WHITE, alpha: 0.5 });
    }

    walk.clear();
    // Back on the square the turn began on, the token covers its own copy.
    ghosts.visible = !!live && (live.to[0] !== live.guide.walk[0][0] || live.to[1] !== live.guide.walk[0][1]);
    if (!live) return;
    const [x, y] = live.guide.walk[0];
    ghosts.position.set(x, y);
    drawWalk(walk, live.guide, live.limited, live.to, widthOf(live.token.size), zoom);
  };

  const tick = (): void => {
    // Hidden with its token: one on a floor this seat is not looking at is not drawn.
    const tokens = sceneGraph.overlayContainer.getChildByLabel('tokenLayer');
    const drawn = (id: string | null | undefined): boolean => !!id && !!tokens?.getChildByLabel(`token-${id}`);
    area.visible = drawn(target?.tokenId);
    way.visible = !!shownTrail && drawn(turnId);
    layer.visible = area.visible || way.visible || !!live;
    if (!layer.visible) return;
    layer.position.copyFrom(world.position);
    layer.scale.copyFrom(world.scale);
    // The DM's "As players see it" shows no more ground than the players have.
    const stencil = useAsPlayers.getState().on ? shownMaskOf(sceneGraph) : null;
    if (layer.mask !== stencil) layer.mask = stencil;
    const zoom = engine.stage().scale.x || 1;
    if (!stale && zoom === lastZoom) return;
    stale = false;
    lastZoom = zoom;
    redraw(zoom);
  };

  const unsubscribers = [useSessionStore.subscribe(sync), useTokenInteraction.subscribe(sync), useDragPoint.subscribe(sync)];
  const ticker = engine.ticker();
  ticker.add(tick);
  sync();

  return () => {
    for (const off of unsubscribers) off();
    // The engine may already be gone (GameRenderer unmounting first), and touching it then throws.
    try {
      ticker.remove(tick);
      dropGlows();
      if (!layer.destroyed) layer.destroy({ children: true });
    } catch {
      /* engine torn down first */
    }
  };
}

/** "Dash" on a dark key, drawn in pixels: the layer scales it back against the zoom. */
function dashLabel(): Container {
  const label = new Container();
  const words = new Text({
    text: 'Dash',
    style: { fill: OVERLAY_WHITE, fontFamily: 'IBM Plex Sans, system-ui, sans-serif', fontSize: 11, fontWeight: '600' },
    resolution: Math.max(2, window.devicePixelRatio || 1),
  });
  words.anchor.set(0.5);
  label.addChild(new Graphics().roundRect(-20, -9, 40, 18, 6).fill({ color: 0x1b1b1b }), words);
  label.visible = false;
  return label;
}

export const mountReachLayerWhenReady = (pollMs?: number): (() => void) => mountWhenEngineReady(mountReachLayer, pollMs);
