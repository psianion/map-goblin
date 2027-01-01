// §2.4.5 — the token overlay: one Pixi container in `worldContainer`, right above the
// map layers, holding one sprite per token in the active scene.
//
// D1: tokens are session state, not map content, so nothing here touches the core store —
// the layer reads the tokens module slice off the session store and reconciles.

// ponytail: pixi is @dnd/core's dependency, not this package's — reaching through core
// is one import specifier instead of a second manifest entry + lockfile churn, and it
// guarantees the same module instance the engine itself booted with. Swap it for a plain
// `'pixi.js'` the day session-client declares the dep.
import { useShallow } from 'zustand/react/shallow';
import { Container, Graphics, Sprite, Text, Texture, type Ticker } from 'pixi.js';
import { SIZE_CELLS, copyRing, highestNumber, numberedName, snap, type Disposition, type Token, type TokensState } from '@dnd/mechanics/tokens';
import { onLevel } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { getCatalogEntry } from '@dnd/core/src/assets/packCatalog';
import { load as loadPackTexture, resolveTexture } from '@dnd/core/src/assets/textureLoader';
import { endpoints } from '../../endpoints';
import { addScreenOverlay, mountWhenEngineReady, sightMaskOf } from '../../renderer/overlayLayer';
import { shownSceneId, useSessionStore } from '../../session/store';
import { useAsPlayers } from '../fog/asPlayers';
import { glyphTexture, type GlyphName } from './tokenGlyphs';
import { badgeKeys, badgeSlots, deathSavesOf, isDown, tempShare } from './tokenMarks';
import { isReplaying } from '../../replay/replaying';
import { activeLevel } from '../world/worldSync';
import {
  SETTLE_MS,
  approach,
  attachTokenInput,
  drawOrder,
  usePlacePoint,
  useTokenInteraction,
  type PlacePoint,
  type TokenLayer,
} from './drag';

/** `Graphics.circle` takes its side count from the drawn radius, and tokens are drawn in cell units and scaled up by the zoom, so a fixed count keeps them round. */
const ROUND_SIDES = 128;

function roundCircle(g: Graphics, x: number, y: number, radius: number): Graphics {
  return g.regularPoly(x, y, radius, ROUND_SIDES);
}

/** D11 — friendly green, neutral yellow, hostile red. */
export const DISPOSITION_COLOR: Record<Disposition, number> = {
  friendly: 0x4ade80,
  neutral: 0xfacc15,
  hostile: 0xf87171,
};

/**
 * The ring a token draws (table lobby pass): its own `#rrggbb`, none for `none`, and the
 * disposition colour when it has no ring of its own (or one the wire mangled).
 */
export function ringColour(token: Pick<Token, 'ring' | 'disposition'>): number | null {
  if (token.ring === 'none') return null;
  if (typeof token.ring === 'string' && /^#[0-9a-f]{6}$/i.test(token.ring)) return parseInt(token.ring.slice(1), 16);
  return DISPOSITION_COLOR[token.disposition] ?? DISPOSITION_COLOR.neutral;
}

/** That ring as a portrait takes it (`TokenPortrait`), so a token's face in a panel is ringed as it is on the map. */
export function ringHex(token: Pick<Token, 'ring' | 'disposition'>): string {
  const colour = ringColour(token);
  return colour === null ? 'none' : `#${colour.toString(16).padStart(6, '0')}`;
}

/** "Goblin Boss" → "GB"; one word → its first two letters; nothing usable → "?". */
export function initials(name: string): string {
  const words = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0];
  return letters.toUpperCase();
}

/**
 * The tokens this seat has claimed on the active scene. Not component-local so a hook-only
 * consumer (`SheetLinkPrompt`) can import it without pulling in a component export — mixing
 * the two in one file breaks Fast Refresh's per-component reload
 * (`react-refresh/only-export-components`).
 */
export function useClaimedTokens(): Token[] {
  // Compared item by item: another seat's token moving leaves this seat's own tokens the very
  // objects they were (patches share what they do not touch), so nothing here re-renders.
  return useSessionStore(
    useShallow((s) =>
      tokensOf(s.session?.modules.tokens as TokensState | undefined, s.session?.activeSceneId ?? null).filter(
        (t) => t.ownerId === s.you?.identityId,
      ),
    ),
  );
}

/** The active scene's tokens out of a (wire-supplied, therefore untrusted) module slice. */
export function tokensOf(state: TokensState | undefined, sceneId: string | null | undefined): Token[] {
  const scene = sceneId ? state?.byScene?.[sceneId] : undefined;
  if (!scene || typeof scene !== 'object') return [];
  return Object.values(scene).filter(
    (t): t is Token => !!t && typeof t.x === 'number' && typeof t.y === 'number',
  );
}

/** The tokens of the scene whose map is on screen: through a switch, the old map keeps its own. */
function activeTokens(): Token[] {
  const session = useSessionStore.getState().session;
  return tokensOf(session?.modules?.tokens as TokensState | undefined, shownSceneId());
}

/**
 * The floor whose tokens the DM's map draws, or null for every token: a one-level map, or a
 * player's seat, which the wire already keeps to the tokens of their own floor.
 */
function shownFloor(): string | null {
  return useSessionStore.getState().you?.role === 'dm' ? activeLevel() : null;
}

/** What the token layer draws now; the overhead fade and the light editor go by the same list. */
let drawn: readonly Token[] = [];
export const drawnTokens = (): readonly Token[] => drawn;

const ownerName = (ownerId: string | null): string | null =>
  useSessionStore.getState().session?.players.find((p) => p.identityId === ownerId)?.name ?? null;

/**
 * What a token says under it: its own name, and who is playing it when that adds anything.
 *
 * A token named for the character and the player who claimed it are routinely the same word
 * — the DM lays out "Borin" and Borin claims it — and "Borin · Borin" reads as a rendering
 * bug rather than as ownership.
 */
export const tokenLabelText = (name: string, owner: string | null): string =>
  owner && owner !== name ? `${name} · ${owner}` : name;

// ─── Portrait textures ──────────────────────────────────────
// GET /api/assets/:id needs the session token in a header, so this is a fetch + decode
// rather than `Assets.load(url)`. Cached per asset id for the tab's lifetime: ids are
// random and an asset is never rewritten (D11), so a cached texture can never be stale.
const textures = new Map<string, Promise<Texture | null>>();

async function fetchTexture(assetId: string): Promise<Texture | null> {
  const token = useSessionStore.getState().token;
  const res = await fetch(`${endpoints.httpBase}/api/assets/${encodeURIComponent(assetId)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) return null;
  return Texture.from(await createImageBitmap(await res.blob()));
}

function loadTexture(assetId: string): Promise<Texture | null> {
  let pending = textures.get(assetId);
  if (!pending) {
    pending = fetchTexture(assetId).catch(() => null);
    textures.set(assetId, pending);
  }
  return pending;
}

/** Fetch and decode a token picture ahead of the map (the lobby), into the same cache. */
export const preloadTokenArt = (assetId: string): Promise<void> => loadTexture(assetId).then(() => undefined);

// ─── One token's display objects ────────────────────────────

interface View {
  container: Container;
  outline: Graphics;
  /** The name under the token; shown per its `nameplate` (table v2). Null when `never`. */
  label: Text | null;
  token: Token;
  /** Everything but position; a change rebuilds the sprite. */
  sig: string;
  /** Where the sprite is heading; the ticker eases towards it. */
  target: { x: number; y: number };
  dragging: boolean;
  /** Position we dropped at, awaiting the server's echo (D9 reconcile). */
  pending: { x: number; y: number; until: number } | null;
  /** The condition badges and the one dot that stands for them at far zoom; both built with the view. */
  badges: Container | null;
  farDot: Graphics | null;
}

/** At or under this many pixels a cell, the badge row gives way to a single dot (the mock's far size). */
export const FAR_ZOOM = 28;

/** Far zoom shows the dot in place of the badges; near zoom the other way round. Flips two flags, builds nothing. */
function showFar(view: View, far: boolean): void {
  if (view.badges) view.badges.visible = !far;
  if (view.farDot) view.farDot.visible = far;
}

export const signature = (t: Token, isDm: boolean): string =>
  [
    t.name,
    t.size,
    t.disposition,
    t.ring ?? '',
    t.imageAssetId,
    t.packAsset ? `${t.packAsset.packId}:${t.packAsset.assetId}` : '',
    t.hidden,
    t.ownerId,
    ownerName(t.ownerId),
    isDm,
    // Table v2: the pool, the conditions and the nameplate rule all draw on the sprite.
    t.hp ? `${t.hp.current}/${t.hp.max}/${t.hp.temp ?? 0}` : '',
    (t.conditions ?? []).join(','),
    t.nameplate ?? 'hover',
    // The sheet link: whether there is one, and what the marks read off it.
    t.sheet ? '1' : '',
    t.concentration ?? '',
    t.deathSaves ? `${t.deathSaves.passed}/${t.deathSaves.failed}` : '',
  ].join('|');

/** How faint a hidden token draws on the DM's seat (board 3: ghosted, with its badge). */
export const HIDDEN_ALPHA = 0.5;

/** Whether the name shows: `always`, `never`, or (`hover`, the default) while pointed at or selected. */
export function nameplateShown(token: Token, hovered: boolean, selected: boolean): boolean {
  const mode = token.nameplate ?? 'hover';
  return mode === 'always' || (mode === 'hover' && (hovered || selected));
}

/**
 * How a token draws for the viewer. Table v2's board 3 ghosts a hidden token on the DM's map
 * and keeps the badge, so the DM reads "the players cannot see this one" at a glance. Players
 * never receive a hidden token at all (D4), so both are the DM's.
 */
export function tokenAppearance(token: Token, isDm: boolean): { alpha: number; badge: 'hidden' | null } {
  const hidden = isDm && token.hidden;
  return { alpha: hidden ? HIDDEN_ALPHA : 1, badge: hidden ? 'hidden' : null };
}

/** The HP bar under the disc: a dark track, the pool left in white, danger red at a third. */
function hpBar(token: Token, r: number): Graphics | null {
  if (!token.hp || token.hp.max <= 0) return null;
  const left = Math.max(0, Math.min(1, token.hp.current / token.hp.max));
  const w = r * 1.6;
  const h = Math.max(0.06, r * 0.14);
  const g = new Graphics();
  g.rect(-w / 2, 0, w, h).fill({ color: 0x111827, alpha: 0.85 });
  if (left > 0) g.rect(-w / 2, 0, w * left, h).fill({ color: left <= 1 / 3 ? 0xdc2626 : 0xf5f5f5 });
  g.position.set(0, r * 0.82);
  g.label = 'hp-bar';
  return g;
}

/** Pixels a badge glyph is painted at: one texture per glyph, shared by every token. */
const GLYPH_PX = 32;

/** A glyph sprite `size` world units square, centred on the origin. */
function glyphSprite(name: GlyphName, size: number, tint = 0xffffff): Sprite {
  const sprite = new Sprite(glyphTexture(name, GLYPH_PX));
  sprite.anchor.set(0.5);
  sprite.setSize(size);
  sprite.tint = tint;
  return sprite;
}

/**
 * Up to three badges along the top edge (a "+N" in the third slot when there are more), each a
 * Lucide glyph on the same dark disc with a white edge. Built when the token's signature
 * changes and not again: nothing here is touched per frame. Down is not a badge on the map, it
 * is the grey disc and the heart in the middle (`downMark`).
 */
function conditionBadges(token: Token, r: number): Container | null {
  const { shown, hidden } = badgeSlots(badgeKeys(token).filter((key) => key !== 'down'));
  if (shown.length === 0) return null;
  const row = new Container();
  row.label = 'conditions';
  const d = r * 0.42;
  const disc = (): Container => {
    const badge = new Container();
    badge.addChild(roundCircle(new Graphics(), 0, 0, d / 2).fill({ color: 0x111827 }).stroke({ width: d * 0.08, color: 0xffffff }));
    return badge;
  };
  const slots = shown.length + (hidden.length > 0 ? 1 : 0);
  const place = (badge: Container, i: number) => {
    badge.position.set((i - (slots - 1) / 2) * d * 1.05, -r * 0.95);
    row.addChild(badge);
  };
  shown.forEach((key, i) => {
    const badge = disc();
    badge.addChild(glyphSprite(key, d * 0.62));
    place(badge, i);
  });
  if (hidden.length > 0) {
    const badge = disc();
    const count = new Text({ text: `+${hidden.length}`, style: { fill: 0xffffff, fontFamily: 'sans-serif', fontSize: 32, fontWeight: 'bold' } });
    count.anchor.set(0.5);
    count.scale.set((d * 0.55) / (count.height || 32));
    badge.addChild(count);
    place(badge, shown.length);
  }
  return row;
}

/** The one dot that says "has conditions" when the badges are too small to read, at the top edge. */
function conditionDot(token: Token, r: number): Graphics | null {
  if (badgeKeys(token).every((key) => key === 'down')) return null;
  const d = r * 0.58;
  const g = roundCircle(new Graphics(), 0, 0, d / 2).fill({ color: 0xf5f5f5 }).stroke({ width: d * 0.19, color: 0x111827 });
  g.position.set(0, -r * 0.8);
  g.label = 'conditions-far';
  return g;
}

/** Temporary hit points: a dotted strip on top of the bar, as long as their share of the maximum. */
function tempStrip(token: Token, r: number): Graphics | null {
  const share = tempShare(token);
  if (share <= 0) return null;
  const w = r * 1.6;
  const h = Math.max(0.06, r * 0.14);
  const dots = Math.max(2, Math.round(share * 10));
  const dot = (w * share) / dots;
  const g = new Graphics();
  for (let i = 0; i < dots; i += 1) g.rect(-w / 2 + i * dot, 0, dot * 0.62, h * 0.55).fill({ color: 0xf5f5f5 });
  g.position.set(0, r * 0.82 - h * 0.75);
  g.label = 'temp-strip';
  return g;
}

/** Down: the disc greyed, the cracked heart in the middle. */
function downMark(r: number): Container {
  const mark = new Container();
  mark.label = 'down';
  mark.addChild(roundCircle(new Graphics(), 0, 0, r).fill({ color: 0x6b7280, alpha: 0.62 }));
  mark.addChild(glyphSprite('down', r * 0.9));
  return mark;
}

/** The white link mark on the right edge: inverted, so it never reads as a condition. */
function linkMark(r: number): Container {
  const d = r * 0.4;
  const mark = new Container();
  mark.label = 'sheet-link';
  mark.addChild(roundCircle(new Graphics(), 0, 0, d / 2).fill({ color: 0xf5f5f5 }));
  mark.addChild(glyphSprite('link', d * 0.64, 0x111827));
  mark.position.set(r * 0.98, 0);
  return mark;
}

/** The death saves of a downed token under its bar: passes to the left, fails to the right. */
function deathDots(token: Token, r: number, hasBar: boolean): Graphics | null {
  const saves = deathSavesOf(token);
  if (!saves) return null;
  const size = Math.max(0.05, r * 0.11);
  const gap = size * 2.4;
  const g = new Graphics();
  const dot = (x: number, filled: boolean, color: number) => {
    roundCircle(g, x, 0, size);
    if (filled) g.fill({ color });
    else g.stroke({ width: size * 0.4, color, alpha: 0.7 });
  };
  for (let i = 0; i < 3; i += 1) dot(-gap * (i + 1.2), i < saves.passed, 0xf5f5f5);
  for (let i = 0; i < 3; i += 1) dot(gap * (i + 1.2), i < saves.failed, 0xdc2626);
  g.position.set(0, r * 0.82 + (hasBar ? Math.max(0.06, r * 0.14) + size * 1.8 : size));
  g.label = 'death-saves';
  return g;
}

/** How far out a picked token is drawn, its outline included: times half its width. */
export const TOKEN_RIM = 1.22;

function buildView(token: Token, isDm: boolean): View {
  const cells = SIZE_CELLS[token.size] ?? 1;
  const r = cells / 2;
  const color = ringColour(token);
  const container = new Container();
  container.label = `token-${token.id}`;

  const disc = roundCircle(new Graphics(), 0, 0, r).fill({ color: 0x111827 });
  container.addChild(disc);

  // Pack-sourced art (prep v2 encounters) wins over an uploaded portrait; a pack the table
  // hasn't installed (catalog miss) falls through to the portrait/initials paths rather
  // than rendering the magenta missing-texture fallback on a creature.
  const packAssetId = token.packAsset ? `${token.packAsset.packId}:${token.packAsset.assetId}` : null;
  if (packAssetId && getCatalogEntry(packAssetId)) {
    const mask = roundCircle(new Graphics(), 0, 0, r).fill({ color: 0xffffff });
    container.addChild(mask);
    const texture = resolveTexture(packAssetId);
    const sprite = new Sprite(texture);
    sprite.anchor.set(0.5);
    sprite.scale.set((r * 2) / Math.max(1, Math.min(texture.width, texture.height)));
    sprite.mask = mask;
    container.addChildAt(sprite, 1);
    // Pack art decodes on first use: until it lands this is the fallback, so wait for it.
    if (texture.width <= 1) {
      void loadPackTexture(packAssetId).then((loaded) => {
        if (sprite.destroyed || loaded.width <= 1) return;
        sprite.texture = loaded;
        sprite.scale.set((r * 2) / Math.max(1, Math.min(loaded.width, loaded.height)));
      });
    }
  } else if (token.imageAssetId) {
    const mask = roundCircle(new Graphics(), 0, 0, r).fill({ color: 0xffffff });
    container.addChild(mask);
    void loadTexture(token.imageAssetId).then((texture) => {
      if (!texture || container.destroyed) return;
      const sprite = new Sprite(texture);
      sprite.anchor.set(0.5);
      // Cover the disc, then clip to it.
      sprite.scale.set((r * 2) / Math.max(1, Math.min(texture.width, texture.height)));
      sprite.mask = mask;
      container.addChildAt(sprite, 1);
    });
  } else {
    const text = new Text({
      text: initials(token.name),
      style: { fill: 0xffffff, fontFamily: 'sans-serif', fontSize: 48, fontWeight: 'bold' },
    });
    text.anchor.set(0.5);
    text.scale.set((r * 0.9) / (text.height || 48));
    container.addChild(text);
  }

  // The ring (its own colour, else the disposition's), and a white inner ring when someone has
  // claimed it. A token whose ring is `none` draws neither.
  if (color !== null) container.addChild(roundCircle(new Graphics(), 0, 0, r).stroke({ width: r * 0.16, color }));
  if (token.ownerId && color !== null) {
    container.addChild(roundCircle(new Graphics(), 0, 0, r * 0.86).stroke({ width: r * 0.07, color: 0xffffff }));
  }

  const look = tokenAppearance(token, isDm);
  container.alpha = look.alpha;
  if (look.badge === 'hidden') container.addChild(eyeSlash(r));

  const bar = hpBar(token, r);
  if (bar) container.addChild(bar);
  const temp = tempStrip(token, r);
  if (temp) container.addChild(temp);
  if (isDown(token)) container.addChild(downMark(r));
  const dots = deathDots(token, r, !!bar);
  if (dots) container.addChild(dots);
  const badges = conditionBadges(token, r);
  if (badges) container.addChild(badges);
  const farDot = conditionDot(token, r);
  if (farDot) {
    farDot.visible = false;
    container.addChild(farDot);
  }
  if (token.sheet) container.addChild(linkMark(r));

  const owner = ownerName(token.ownerId);
  const label = new Text({
    text: tokenLabelText(token.name, owner),
    style: { fill: 0xe5e5e5, fontFamily: 'sans-serif', fontSize: 32 },
  });
  label.anchor.set(0.5, 0);
  label.scale.set(0.28 / (label.height || 32));
  label.position.set(0, r * 1.05 + (bar ? r * 0.12 : 0));
  container.addChild(label);
  const nameplate = token.nameplate ?? 'hover';
  if (nameplate === 'never') label.visible = false;

  const outline = roundCircle(new Graphics(), 0, 0, r * (TOKEN_RIM - 0.04)).stroke({ width: r * 0.08, color: 0xffffff });
  outline.visible = false;
  container.addChild(outline);

  container.position.set(token.x, token.y);
  return {
    container,
    outline,
    label: nameplate === 'never' ? null : label,
    token,
    sig: signature(token, isDm),
    target: { x: token.x, y: token.y },
    dragging: false,
    pending: null,
    badges,
    farDot,
  };
}

/**
 * A dimmed copy of a token, with no name under it: what a drag leaves on the square its turn began
 * on, and what the DM has in hand while placing, which carries the hidden badge (`isDm`).
 */
export function tokenGhost(token: Token, isDm = false): Container {
  const { container, label } = buildView(token, isDm);
  container.label = 'ghost';
  container.alpha = 0.42;
  if (label) label.visible = false;
  return container;
}

/**
 * The token `place` would make of the type in hand, ring and square included; null for a
 * character who already stands on the scene, or a type the library no longer has.
 */
function placingToken(at: PlacePoint): Token | null {
  const def = (useSessionStore.getState().session?.modules?.tokens as TokensState | undefined)?.library?.[at.defId];
  // Every floor of the scene, not the viewed one: that is what the server counts.
  const onScene = activeTokens();
  if (!def || (def.kind === 'pc' && onScene.some((t) => t.defId === def.id))) return null;
  const next = def.kind === 'pc' ? 1 : highestNumber(def.name, onScene.map((t) => t.name)) + 1;
  return {
    ...def,
    id: 'placing',
    // Its numbered name, so a face with no art reads `G3` as the placed copy will.
    name: next > 1 ? numberedName(def.name, next) : def.name,
    defId: def.id,
    x: snap(at.x, def.size),
    y: snap(at.y, def.size),
    elevation: 0,
    z: 0,
    hidden: at.hidden,
    ownerId: null,
    ring: copyRing(next) ?? def.ring,
  };
}

/** Eye-slash badge — "the players cannot see this one". */
function eyeSlash(r: number): Graphics {
  const s = r * 0.45;
  const stroke = { width: s * 0.22, color: 0xffffff } as const;
  const g = new Graphics();
  g.ellipse(0, 0, s, s * 0.6).stroke(stroke);
  roundCircle(g, 0, 0, s * 0.25).stroke(stroke);
  g.moveTo(-s, s * 0.7).lineTo(s, -s * 0.7).stroke(stroke);
  g.position.set(r * 0.8, -r * 0.8);
  g.label = 'hidden-badge';
  return g;
}

// ─── Mount / unmount ────────────────────────────────────────

export function mountTokenLayer(engine: RenderEngine, sceneGraph: SceneGraph): () => void {
  const layer = new Container();
  layer.sortableChildren = true;
  // Screen space, above the player's mask and the lighting multiply, mirroring the camera: a
  // chip is a label, and it reads at full strength wherever the seat can see at all — under
  // darkvision the floor goes grey and the chip does not (`OVERLAY_STACK`). A token in a room
  // the party cannot see is still hidden: on a player's seat this layer wears the mask's own
  // stencil (`sightMaskOf`), which is the same rule the draw order used to enforce. The DM
  // wears none — their seat draws no mask, and a sight preview must not take their tokens.
  addScreenOverlay(sceneGraph, layer, 'tokenLayer');
  const world = sceneGraph.worldContainer;
  const isPlayer = () => useSessionStore.getState().you?.role !== 'dm';

  const views = new Map<string, View>();
  let tokens: Token[] = [];
  let lastSlice: unknown;
  let lastScene: string | null | undefined;
  let lastSelected: string | null | undefined;
  let lastPicked: readonly string[] | undefined;
  let lastHovered: string | null | undefined;
  let lastAsPlayers: boolean | undefined;
  let lastFloor: string | null | undefined;
  /** Whether the map is zoomed out to where the badges are replaced by a dot; flipped by the ticker on a crossing only. */
  let far = world.scale.x <= FAR_ZOOM;

  const drop = (view: View) => {
    if (!view.container.destroyed) view.container.destroy({ children: true });
  };

  const sync = () => {
    const { session, you } = useSessionStore.getState();
    const isDm = you?.role === 'dm';
    const { selectedId: selected, selectedIds, hoveredId } = useTokenInteraction.getState();
    // "As players see it" and the replay's Players' view: a hidden token is not there at all,
    // as on a player's seat. Only the DM's own view ghosts it with its badge.
    const asPlayers = useAsPlayers.getState().on;
    // On a map with several floors the DM's map holds the viewed floor's tokens only.
    const floor = shownFloor();
    const levels = useStore.getState().levels;
    tokens = activeTokens().filter((t) => !(asPlayers && t.hidden) && (!floor || onLevel({ levels }, t, floor)));
    drawn = tokens;

    const live = new Set<string>();
    for (const token of tokens) {
      live.add(token.id);
      let view = views.get(token.id);
      if (view && view.sig !== signature(token, isDm)) {
        drop(view);
        views.delete(token.id);
        view = undefined;
      }
      if (!view) {
        view = buildView(token, isDm);
        showFar(view, far);
        views.set(token.id, view);
        layer.addChild(view.container);
      }
      view.token = token;
      view.container.zIndex = drawOrder(token);
      const picked = token.id === selected || selectedIds.includes(token.id);
      view.outline.visible = picked;
      if (view.label) view.label.visible = nameplateShown(token, token.id === hoveredId, picked);
      // §4: inbound positions never fight a drag in progress, and a just-dropped token
      // holds its optimistic spot until the server confirms (or SETTLE_MS expires).
      if (view.dragging) continue;
      if (view.pending) {
        if (token.x !== view.pending.x || token.y !== view.pending.y) continue;
        view.pending = null;
      }
      view.target.x = token.x;
      view.target.y = token.y;
    }
    for (const [id, view] of views) {
      if (live.has(id)) continue;
      drop(view);
      views.delete(id);
    }
    lastSlice = session?.modules?.tokens;
    lastScene = shownSceneId();
    lastSelected = selected;
    lastPicked = selectedIds;
    lastHovered = hoveredId;
    lastAsPlayers = asPlayers;
    lastFloor = floor;
  };

  // The store fires on every ping too — only the things this layer draws from are worth a
  // reconcile, the viewed floor among them.
  const dirty = () => {
    const { session } = useSessionStore.getState();
    return (
      session?.modules?.tokens !== lastSlice ||
      shownSceneId() !== lastScene ||
      useTokenInteraction.getState().selectedId !== lastSelected ||
      useTokenInteraction.getState().selectedIds !== lastPicked ||
      useTokenInteraction.getState().hoveredId !== lastHovered ||
      useAsPlayers.getState().on !== lastAsPlayers ||
      shownFloor() !== lastFloor
    );
  };
  const onChange = () => {
    if (dirty()) sync();
  };

  const tick = (ticker: Ticker) => {
    layer.position.copyFrom(world.position);
    layer.scale.copyFrom(world.scale);
    if (world.scale.x <= FAR_ZOOM !== far) {
      far = !far;
      for (const view of views.values()) showFar(view, far);
    }
    // Looked up per frame rather than once: the fog layer mounts on its own schedule, and the
    // seat is not known until the join snapshot lands.
    const stencil = isPlayer() || useAsPlayers.getState().on ? sightMaskOf(sceneGraph) : null;
    if (layer.mask !== stencil) layer.mask = stencil;
    const now = Date.now();
    for (const view of views.values()) {
      if (view.pending && now > view.pending.until) {
        // No echo: the move was rejected (or lost). Rubber-band to the last state we
        // were actually told about.
        view.pending = null;
        view.target.x = view.token.x;
        view.target.y = view.token.y;
      }
      if (view.dragging) continue;
      const c = view.container;
      if (c.x === view.target.x && c.y === view.target.y) continue;
      c.x = approach(c.x, view.target.x, ticker.deltaMS);
      c.y = approach(c.y, view.target.y, ticker.deltaMS);
    }
  };

  /** The type in hand, dimmed under the pointer. Not a token: nothing that picks or lists them sees it. */
  let ghost: { view: Container; token: Token; sig: string } | null = null;
  const showGhost = (): void => {
    const { at } = usePlacePoint.getState();
    const token = at && placingToken(at);
    const sig = token ? signature(token, true) : '';
    if (ghost && ghost.sig !== sig) {
      ghost.view.destroy({ children: true });
      ghost = null;
    }
    if (!token) return;
    ghost ??= { view: layer.addChild(tokenGhost(token, true)), token, sig };
    // Stronger than the mark a drag leaves behind: this one is under the pointer and has to read on a dark map.
    ghost.view.alpha = 0.6;
    ghost.view.zIndex = Infinity;
    ghost.view.position.set(token.x, token.y);
  };
  const unsubPlace = usePlacePoint.subscribe(({ at }, { at: was }) => {
    // The pointer moved and nothing else: the ghost only changes square.
    if (ghost && at && at.defId === was?.defId && at.hidden === was.hidden) {
      ghost.view.position.set(snap(at.x, ghost.token.size), snap(at.y, ghost.token.size));
    } else showGhost();
  });
  // A token placed, renamed or gone changes which copy is next.
  const unsubNext = useSessionStore.subscribe((s, was) => {
    if (ghost && (s.session?.modules?.tokens !== was.session?.modules?.tokens || shownSceneId(s) !== shownSceneId(was))) showGhost();
  });

  const api: TokenLayer = {
    tokens: () => tokens,
    placeAt: (id, x, y) => {
      const view = views.get(id);
      if (!view) return;
      view.target.x = x;
      view.target.y = y;
      view.container.position.set(x, y);
    },
    setDragging: (id, dragging) => {
      const view = views.get(id);
      if (!view) return;
      view.dragging = dragging;
      if (!dragging) view.pending = { x: view.target.x, y: view.target.y, until: Date.now() + SETTLE_MS };
    },
    settleAt: (id, x, y) => {
      const view = views.get(id);
      if (!view) return;
      view.dragging = false;
      view.target.x = x;
      view.target.y = y;
      // Held as `pending`, not cleared, for the same reason a drop is: the server still has
      // the ground the refused gesture's legal hops won, so the next sync would read that
      // back as truth and drag the sprite forward again. The hold expires the moment the
      // corrective move echoes — or after SETTLE_MS, which lands on the server's answer.
      view.pending = { x, y, until: Date.now() + SETTLE_MS };
    },
  };

  // A replay is watched, not played: no drag, no pick.
  const detachInput = isReplaying() ? () => {} : attachTokenInput(engine, api);
  const unsubSession = useSessionStore.subscribe(onChange);
  const unsubUi = useTokenInteraction.subscribe(onChange);
  const unsubAsPlayers = useAsPlayers.subscribe(onChange);
  // The map's floors arrive with the map, after the seat's first snapshot.
  const unsubMap = useStore.subscribe(onChange);
  const ticker = engine.ticker();
  ticker.add(tick);
  sync();

  return () => {
    unsubPlace();
    unsubNext();
    detachInput();
    unsubSession();
    unsubUi();
    unsubAsPlayers();
    unsubMap();
    drawn = [];
    // The engine may already be gone (GameRenderer unmounting first) — its objects are
    // destroyed, and touching them throws. Nothing left to clean up in that case.
    try {
      ticker.remove(tick);
      for (const view of views.values()) drop(view);
      if (!layer.destroyed) layer.destroy({ children: true });
    } catch {
      /* engine torn down first */
    }
    views.clear();
  };
}

/**
 * §4 risk — the engine is booted asynchronously by GameRenderer and cleared when it
 * unmounts, so this layer waits for one rather than assuming it. Call from an effect; the
 * returned function is the effect's cleanup.
 */
export const mountTokenLayerWhenReady = (pollMs?: number): (() => void) =>
  mountWhenEngineReady(mountTokenLayer, pollMs);
