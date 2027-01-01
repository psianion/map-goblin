// §2.4.6 / D9 — pointer handling for the token overlay, plus the interaction state the
// React panels share with it.
//
// Input is wired with plain DOM listeners on the pixi canvas in the *capture* phase
// rather than pixi's event system: GameRenderer pans the camera from a bubble-phase
// listener on the canvas's parent, so `stopPropagation()` here is what tells "I grabbed a
// token" apart from "I grabbed the map". One event path, no eventMode plumbing.
//
// This file stays pixi-free on purpose — the renderer hands it a `TokenLayer` — so the
// arithmetic below is unit-testable without a GPU.

import { create } from 'zustand';
import {
  MOVE_BLOCKED,
  MOVEMENT_LOCKED,
  NOT_YOUR_TURN,
  OUTSIDE_MAP,
  ROOM_UNEXPLORED,
  SIZE_CELLS,
  SOLID_GROUND,
  TABLE_PAUSED,
  TOO_FAR,
  notYourTurn,
  snap,
  type Token,
  type TokenDef,
  type TokenSize,
  type TokensState,
} from '@dnd/mechanics/tokens';
import { CROSSING_BLOCKED } from '@dnd/mechanics/crossings';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import type { TableState } from '@dnd/mechanics/table';
import type { PlayerInfo, Role, SessionState } from '@dnd/core/src/shared/protocol';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { useSessionStore } from '../../session/store';
import { showToast } from '../../session/toasts';
import { isToolActive, useActiveTool } from '../../session/tools';
import { doorRefusal, type LiveDoor } from '../doors/doors';
import { judgeDragHop } from '../crossings/live';
import { activeLevel } from '../world/worldSync';
import { useCrossingChips } from '../crossings/chips';
import { openTokenCard } from './opener';
import { reachHeld, type DragPoint } from './reachPath';

/** What the renderer exposes to the input layer. */
export interface TokenLayer {
  /** Tokens of the active scene, as last synced. */
  tokens(): readonly Token[];
  /** Optimistic, un-tweened move of one sprite (dragging). */
  placeAt(id: string, x: number, y: number): void;
  /**
   * While `true` the renderer ignores inbound positions for this token (§4). On
   * `false` it starts waiting for the authoritative echo and rubber-bands if none comes.
   */
  setDragging(id: string, dragging: boolean): void;
  /**
   * Put a token back at a position the caller is asserting, dropping the optimistic state
   * of the gesture that led there. The sprite eases rather than cuts, so a refusal reads as
   * the token being pushed back and not as a teleport.
   */
  settleAt(id: string, x: number, y: number): void;
}

interface TokenInteraction {
  /** Token the local player has selected; drives the outline and the panel. */
  selectedId: string | null;
  /** Library def armed for click-to-place, or null. */
  placingDefId: string | null;
  /** The library def of the tile being dragged, or null: a `dragover` may not read what it carries. */
  draggedDefId: string | null;
  /** Token this seat is actively dragging, or null. M3's on-map `TokenMenu` hides while
   *  set — its buttons would otherwise float over a token mid-repositioning. */
  draggingId: string | null;
  /**
   * Table v2 — every selected token, `selectedId` last. Shift+click adds or removes one;
   * two or more open the group card. A plain `select` resets it to the one (or none).
   */
  selectedIds: string[];
  /** The token under the pointer, for `nameplate: 'hover'`. */
  hoveredId: string | null;
  /** The hover came from a party rail portrait, not the map: its pill names the marks, so the map's mark tips stay away. */
  hoverFromRail: boolean;
  /** The pointer has crossed the map, so `lastMapPoint` has an answer. */
  pointed: boolean;
  /** Alt was held on the tile's arming click: the next placement lands the other way round (`landsHidden`). */
  placeFlipped: boolean;
  /**
   * The selection's card is open (M1, M2): only a click that did not move a token opens it,
   * through the one opener (`opener.ts`). Selecting alone leaves it shut; a drag that moves shuts it.
   */
  cardOpen: boolean;
  /** The party rail entry whose card is open (the DM's), by rail key. One card at a time: never with `cardOpen`. */
  railOpen: string | null;
  /** The rail entry whose pill shows for a moment (a player clicked a friend's token). */
  railPeek: string | null;
  select: (id: string | null) => void;
  /** Shift+click: add the token to the selection, or take it out if it is in. */
  toggleSelected: (id: string) => void;
  selectMany: (ids: string[]) => void;
  /** Selects the token and opens its card; the rail card shuts. */
  openCard: (id: string) => void;
  setCardOpen: (open: boolean) => void;
  /** Opens a rail card (or shuts it with null); the token card shuts. */
  setRailOpen: (key: string | null) => void;
  setRailPeek: (key: string | null) => void;
  setHovered: (id: string | null, fromRail?: boolean) => void;
  setPlacing: (defId: string | null, hidden?: boolean) => void;
  setDraggingId: (id: string | null) => void;
}

// ponytail: a zustand store instead of React context — the Pixi layer is outside
// React and needs the same values, and zustand is already a dependency.
export const useTokenInteraction = create<TokenInteraction>()((set, get) => ({
  selectedId: null,
  placingDefId: null,
  draggedDefId: null,
  draggingId: null,
  selectedIds: [],
  hoveredId: null,
  hoverFromRail: false,
  pointed: false,
  placeFlipped: false,
  cardOpen: false,
  railOpen: null,
  railPeek: null,
  select: (selectedId) => set({ selectedId, selectedIds: selectedId ? [selectedId] : [], cardOpen: false }),
  toggleSelected: (id) => {
    const had = get().selectedIds;
    const selectedIds = had.includes(id) ? had.filter((x) => x !== id) : [...had, id];
    set({ selectedIds, selectedId: selectedIds.at(-1) ?? null, cardOpen: false });
  },
  selectMany: (ids) => set({ selectedIds: ids, selectedId: ids.at(-1) ?? null, cardOpen: false }),
  openCard: (id) => set({ selectedId: id, selectedIds: [id], cardOpen: true, railOpen: null }),
  setCardOpen: (cardOpen) => set(cardOpen ? { cardOpen, railOpen: null } : { cardOpen }),
  setRailOpen: (railOpen) => set(railOpen ? { railOpen, cardOpen: false } : { railOpen }),
  setRailPeek: (railPeek) => set({ railPeek }),
  setHovered: (hoveredId, hoverFromRail = false) => {
    if (get().hoveredId !== hoveredId || get().hoverFromRail !== hoverFromRail) set({ hoveredId, hoverFromRail });
  },
  setPlacing: (placingDefId, flipped = false) => {
    usePlacePoint.setState({ at: null });
    set({ placingDefId, placeFlipped: placingDefId ? flipped : false });
  },
  setDraggingId: (draggingId) => set({ draggingId }),
}));

/**
 * Where the token under this seat's drag is, once it has moved, and the pointer with it; null
 * between drags. Its own store: it changes with every pointer move, and only the walk's path and
 * its tag read it.
 */
export const useDragPoint = create<{ drag: DragPoint | null }>()(() => ({ drag: null }));

/** What a click or a drop would place now: the type, the pointer in world units, and whether it would land hidden. */
export interface PlacePoint {
  defId: string;
  x: number;
  y: number;
  hidden: boolean;
}

/**
 * The type held over the map; null with nothing in hand, a tool armed, or the pointer off the map.
 * Its own store, as `useDragPoint` is: only the token layer's preview reads it.
 */
export const usePlacePoint = create<{ at: PlacePoint | null }>()(() => ({ at: null }));

/**
 * Whether a placement of this type lands hidden. A monster or an NPC does, for the DM to show once
 * the scene is ready; a character lands shown, or its own player could not see it. Alt, on the
 * tile's arming click or held at the click or the drop, turns that round.
 */
export function landsHidden(def: Pick<TokenDef, 'kind'> | undefined, flipped = false): boolean {
  return (!!def && def.kind !== 'pc') !== flipped;
}

/** The drag type a library tile carries onto the map (board 12: drag a tile to place it). */
export const TOKEN_DEF_DRAG = 'application/x-gg-token-def';

/** Where the pointer last crossed the map, in world units — Gather party's "the cursor". */
let lastPoint: { x: number; y: number } | null = null;
export const lastMapPoint = (): { x: number; y: number } | null => lastPoint;

/** D9: ~10 Hz while the pointer is down. */
export const MOVE_INTERVAL_MS = 100;

/** How long a dropped token waits for the server to agree before rubber-banding (D9). */
export const SETTLE_MS = 600;

/** Leading-edge throttle. `run` fires immediately or drops; nothing is queued. */
export function createThrottle(intervalMs: number, now: () => number = Date.now) {
  let last = -Infinity;
  return {
    run(fn: () => void): boolean {
      const t = now();
      if (t - last < intervalMs) return false;
      last = t;
      fn();
      return true;
    },
    reset(): void {
      last = -Infinity;
    },
  };
}

/**
 * Exponential approach — ~95% of the distance in `ms`, which is the D9 rubber-band
 * (150ms) and doubles as smoothing for everyone else's moves. Frame-rate independent.
 */
export function approach(from: number, to: number, dtMs: number, ms = 150): number {
  if (Math.abs(to - from) < 1e-3) return to;
  return from + (to - from) * (1 - Math.exp((-3 * dtMs) / ms));
}

/**
 * The refusal a move hands back, in words a player can act on — or null for anything that
 * is not this module's business.
 *
 * One vocabulary for both lanes: a refusal says why when the server named a why, and falls
 * back to the bare fact when it did not. The doors lane stamps typed prefixes on its own
 * refusals (`DOOR_LOCKED`), and a move blocked *by a door* is the same fact arriving through
 * another command, so it gets the same sentence rather than a vaguer one of its own.
 *
 * `doors` is what lets it say *which* door — the caller passes the doors this seat holds and
 * `doorRefusal` resolves the id the server named. Omit them and the sentence is still
 * correct, just nameless, which is all a caller using this as a yes/no gate needs.
 *
 * ponytail: the sentence is copied from `mechanics/tokens/module.ts`, so a reword there goes
 * quiet here rather than wrong. The upgrade is an exported constant beside the message.
 */
const MOVE_SENTENCES: Record<string, string> = {
  [OUTSIDE_MAP]: 'There is no ground there.',
  [SOLID_GROUND]: "You can't stand inside a wall or rock.",
  [ROOM_UNEXPLORED]: 'You have not been that way yet.',
  [MOVE_BLOCKED]: 'The way there is blocked.',
};

/** Table fix pass F13: the DM holding the table, said the same way whatever was refused. */
const TABLE_SENTENCES: Record<string, string> = {
  [TABLE_PAUSED]: 'The DM has paused the table.',
  [MOVEMENT_LOCKED]: 'The DM has locked movement.',
};

export function tokenRefusal(message: string, doors: readonly LiveDoor[] = []): string | null {
  const head = message.slice(0, Math.max(0, message.indexOf(':'))).split(' ')[0];
  if (TABLE_SENTENCES[head]) return TABLE_SENTENCES[head];
  // The speed limit's two name the token, so the server's own sentence is the one shown.
  if (head === NOT_YOUR_TURN || head === TOO_FAR) return message.slice(message.indexOf(':') + 1).trim();
  // `CROSSING_BLOCKED <kindId>: <name>[ — <note>]` — the kind's name, and the DM's note if any.
  if (head === CROSSING_BLOCKED) {
    const [name, ...note] = message.slice(message.indexOf(':') + 1).trim().split(' — ');
    return `${name || 'A crossing'} blocks the way.${note.length ? ` ${note.join(' ')}` : ''}`;
  }
  if (!message.includes('cannot be occupied')) return null;
  // `<cause> <subject?>: sentence` — the cause is the head word, whether or not an id follows.
  const cause = message.slice(0, Math.max(0, message.indexOf(':'))).split(' ')[0];
  return doorRefusal(message, doors) ?? MOVE_SENTENCES[cause] ?? "You can't move there.";
}

/**
 * Why the pointer cannot move this token — the answer the gate below owes a player.
 *
 * A drag the client refuses never reaches the server, so nothing refuses it back and the
 * refusal-toast path (`useTokenFeedback`, which reads `lastError`) is never on. The gesture
 * was answered by a 600ms rubber-band and nothing else, which reads as a dropped frame.
 * These words point at the affordance the panel is already offering beside the token.
 *
 * F4: "Another player is holding that token" was said even with nobody else at the table. The
 * owner is named when the seat knows them, and an owner who is not connected is said to be
 * away, with the way out (the DM hands it over).
 */
export function dragRefusal(token: Token, players: readonly PlayerInfo[] = []): string {
  if (token.ownerId === null) return 'Only the DM can move this token.';
  const owner = players.find((p) => p.identityId === token.ownerId);
  if (owner?.connected) return `${owner.name} is holding that token.`;
  return owner
    ? `That token is ${owner.name}'s, who is not here. The DM can hand it to you.`
    : 'That token belongs to someone not at the table. The DM can hand it to you.';
}

/** F13: a player's drag the table refuses before it starts, or null. The DM is never held. */
export function tableRefusal(role: Role | undefined, table: TableState | undefined): string | null {
  if (role === 'dm') return null;
  if (table?.paused) return TABLE_SENTENCES[TABLE_PAUSED];
  if (table?.movementLocked) return TABLE_SENTENCES[MOVEMENT_LOCKED];
  return null;
}

/**
 * The speed limit: a player's drag off that token's turn, refused before it starts, or null. The
 * seat is sent a reach for exactly the tokens the rule holds: its own, in a running fight's order.
 */
export function offTurnRefusal(token: Token, role: Role | undefined, session: SessionState | null): string | null {
  const { table, tokens, initiative } = (session?.modules ?? {}) as { table?: TableState; tokens?: TokensState; initiative?: InitiativeState };
  if (role === 'dm' || !table?.speedLimit || !tokens?.reach?.[token.id]) return null;
  return initiative?.entries[initiative.turn]?.tokenId === token.id ? null : notYourTurn(token.name);
}

/** D10 client-side gate. The server enforces this too — this only saves a round trip. */
export function canDrag(token: Token, role: Role | undefined, identityId: string | undefined): boolean {
  if (role === 'dm') return true;
  return role === 'player' && !!identityId && token.ownerId === identityId;
}

const cellsOf = (size: TokenSize): number => SIZE_CELLS[size] ?? 1;

/** Draw order: z first, elevation breaks ties. Shared by the hit test and the renderer. */
export const drawOrder = (t: Token): number => (t.z || 0) * 1e6 + (t.elevation || 0);

/** Topmost token whose box contains the world point, or undefined. */
export function hitTest(tokens: readonly Token[], x: number, y: number): Token | undefined {
  let best: Token | undefined;
  for (const token of tokens) {
    const r = cellsOf(token.size) / 2;
    if (Math.abs(token.x - x) > r || Math.abs(token.y - y) > r) continue;
    if (!best || drawOrder(token) >= drawOrder(best)) best = token;
  }
  return best;
}

/**
 * The token a pointer means: the topmost one this seat may drag, else the topmost. Tokens may
 * share a cell, and the one on top may be somebody else's.
 */
export function pickToken(
  tokens: readonly Token[],
  x: number,
  y: number,
  role: Role | undefined,
  identityId: string | undefined,
): Token | undefined {
  return hitTest(tokens.filter((t) => canDrag(t, role, identityId)), x, y) ?? hitTest(tokens, x, y);
}

const send = (action: string, payload: unknown, group?: string, streamed?: boolean): void =>
  useSessionStore.getState().sendCommand('tokens', action, payload, group, streamed);

/** One id per drag, so the DM's undo takes the whole gesture back as one step. */
let gestures = 0;
const gestureGroup = (): string => `drag-${Date.now().toString(36)}-${(gestures += 1)}`;

/** Wires select / click-to-place / drag onto the canvas. Returns the detach function. */
export function attachTokenInput(engine: RenderEngine, layer: TokenLayer): () => void {
  const canvas = engine.canvas();
  const throttle = createThrottle(MOVE_INTERVAL_MS);
  let drag: {
    id: string;
    held: DragPoint['held'];
    from: { x: number; y: number };
    size: TokenSize;
    dx: number;
    dy: number;
    x: number;
    y: number;
    moved: boolean;
    group: string;
  } | null = null;
  /** The token a plain press began on, until the pointer lifts. */
  let press: string | null = null;

  /**
   * The whole gesture, kept until the server has answered the drop.
   *
   * A drag streams moves at ~10 Hz (D9) and the server judges each one on its own, so a
   * gesture that ends on a cell it refuses has usually had its earlier, legal hops committed
   * already. Rubber-banding to "the last position we were told about" therefore lands on the
   * furthest legal hop rather than on the cell the token was picked up from, and the token
   * keeps that ground — about a cell per refused drag, which is the creep the gate measured.
   * The gesture is one move as far as a player is concerned, so a refusal undoes all of it.
   */
  let gesture:
    | { id: string; from: { x: number; y: number }; to: { x: number; y: number }; endedAt: number; group: string }
    | null = null;

  /** Put the token back where the pointer picked it up, on this side and on the server's. */
  const revert = (): void => {
    if (!gesture) return;
    const { id, from, group } = gesture;
    gesture = null;
    layer.settleAt(id, from.x, from.y);
    // The sprite answers immediately; the server has to be *told*, because the hops it
    // accepted on the way are real state over there and only a move undoes them. Deferred
    // one microtask because this runs from a store subscription, and `sendCommand` drops
    // anything sent while a server message is still being folded in (`applyingRemote`).
    queueMicrotask(() => send('move', { id, x: from.x, y: from.y }, group));
  };

  /**
   * A refusal is this gesture's verdict only if it could still be about the drop, and only
   * if the drop did not land after all — an intermediate hop can be refused on the way to a
   * cell the server is perfectly happy with, and that move must stand.
   */
  let seenError = useSessionStore.getState().lastError;
  const onStoreChange = (): void => {
    const { lastError } = useSessionStore.getState();
    if (lastError === seenError) return;
    seenError = lastError;
    // Still steering: the pointer is the authority until it lifts, and yanking the sprite
    // out from under a live drag would read as a stutter rather than as an answer.
    const g = gesture;
    if (!lastError || !g || drag || !tokenRefusal(lastError.message)) return;
    if (lastError.at > g.endedAt + SETTLE_MS) return;
    const landed = layer.tokens().find((t) => t.id === g.id);
    if (landed && landed.x === g.to.x && landed.y === g.to.y) {
      gesture = null; // the drop stands; this refusal was an earlier hop's
      return;
    }
    revert();
  };
  const unsubscribe = useSessionStore.subscribe(onStoreChange);

  const worldOf = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
  };
  const tokenAt = (x: number, y: number): Token | undefined => {
    const { you } = useSessionStore.getState();
    return pickToken(layer.tokens(), x, y, you?.role, you?.identityId);
  };
  /** Tells the walk's path and tag where the token is held; nothing until it has moved. */
  const point = (e: PointerEvent): void => {
    if (!drag?.moved) return;
    const rect = canvas.getBoundingClientRect();
    const { id, x, y, from, held } = drag;
    const pointer = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    useDragPoint.setState({ drag: { id, x, y, from, pointer, touch: e.pointerType === 'touch', held } });
  };
  /**
   * Claiming the gesture. The camera pan listener sits on the canvas's parent, so
   * `stopPropagation` is what tells it "I grabbed a token" — but the door overlay listens
   * on this very element, and propagation is between *nodes*: a same-element listener runs
   * regardless. So pressing down on a token standing in a doorway grabbed the token AND
   * swung the door, and the move that followed walked through the opening the grab had just
   * made — a door a player never chose to open, logged under their name. Immediate, so the
   * token really does win the click the way the door overlay already documents (it registers
   * after this one, on purpose: tokens are dragged, doors are only tapped).
   */
  const claim = (e: PointerEvent) => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };

  const defOf = (defId: string): TokenDef | undefined =>
    (useSessionStore.getState().session?.modules.tokens as TokensState | undefined)?.library?.[defId];
  /** The preview follows the pointer with this type in hand; none while a tool has the map. */
  const hold = (defId: string | null, e: MouseEvent, flipped: boolean): void =>
    usePlacePoint.setState({ at: defId && !isToolActive() ? { defId, ...worldOf(e), hidden: landsHidden(defOf(defId), flipped) } : null });
  const letGo = (): void => usePlacePoint.setState({ at: null });
  /** Alt pressed or let go over the map, with the pointer still. */
  const onAlt = (e: KeyboardEvent): void => {
    const { at } = usePlacePoint.getState();
    if (e.key !== 'Alt' || !at) return;
    const flipped = useTokenInteraction.getState().placeFlipped || e.type === 'keydown';
    usePlacePoint.setState({ at: { ...at, hidden: landsHidden(defOf(at.defId), flipped) } });
  };

  const onDown = (e: PointerEvent) => {
    // A tool mode owns the canvas (D11): while the fog tool is armed a click is a fog
    // click, and token input stands down rather than racing it.
    if (e.button !== 0 || isToolActive()) return;
    const { x, y } = worldOf(e);
    const { placingDefId, placeFlipped, setPlacing, select, toggleSelected } = useTokenInteraction.getState();

    if (placingDefId) {
      // The server snaps and mints the id. A monster or an NPC lands hidden and a character shown;
      // Alt on the click turns that round, as Alt on a drop does (`landsHidden`).
      // On a map of several levels the token stands on the level the DM is looking at.
      const levelId = activeLevel();
      const def = defOf(placingDefId);
      send('place', { defId: placingDefId, x, y, ...(levelId ? { levelId } : {}), ...(landsHidden(def, placeFlipped || e.altKey) ? { hidden: true } : {}) });
      // A monster or an NPC stays in hand for the next click. A character stands on a scene once,
      // so it is put down, as is a type the library no longer has.
      if (!def || def.kind === 'pc') setPlacing(null);
      claim(e);
      return;
    }

    const token = tokenAt(x, y);
    if (!token) {
      // A press on the bare map shuts the rail card too.
      if (!e.shiftKey) {
        select(null);
        useTokenInteraction.getState().setRailOpen(null);
      }
      return; // empty map: let the pan handler have the gesture
    }
    // Shift+click builds a group selection and opens the group card; it never starts a drag.
    if (e.shiftKey) {
      toggleSelected(token.id);
      if (useTokenInteraction.getState().selectedIds.length >= 2) openTokenCard(token);
      claim(e);
      return;
    }
    // Pressing the token already picked keeps its card as it is until the press ends.
    const { selectedIds } = useTokenInteraction.getState();
    if (selectedIds.length !== 1 || selectedIds[0] !== token.id) select(token.id);
    press = token.id;
    claim(e);

    const { you, session } = useSessionStore.getState();
    if (!canDrag(token, you?.role, you?.identityId)) {
      // `useToasts.show` keeps one toast for repeated words and restarts its window, so
      // grabbing the token again renews the answer rather than stacking a second one.
      showToast({ message: dragRefusal(token, session?.players ?? []) });
      return;
    }
    const held = tableRefusal(you?.role, session?.modules?.table as TableState | undefined) ?? offTurnRefusal(token, you?.role, session);
    if (held) {
      showToast({ message: held });
      return;
    }
    const group = gestureGroup();
    const reach = (session?.modules?.tokens as TokensState | undefined)?.reach?.[token.id];
    drag = { id: token.id, held: reachHeld(reach, you?.role), from: { x: token.x, y: token.y }, size: token.size, dx: x - token.x, dy: y - token.y, x: token.x, y: token.y, moved: false, group };
    // `endedAt: 0` is "the pointer is still down" — nothing can be this gesture's verdict yet.
    gesture = { id: token.id, from: { x: token.x, y: token.y }, to: { x: token.x, y: token.y }, endedAt: 0, group };
    layer.setDragging(token.id, true);
    useTokenInteraction.getState().setDraggingId(token.id);
    canvas.setPointerCapture(e.pointerId);
    throttle.reset();
  };

  const onMove = (e: PointerEvent) => {
    if (!drag) {
      const { placingDefId, placeFlipped } = useTokenInteraction.getState();
      if (placingDefId) hold(e.pointerType === 'touch' ? null : placingDefId, e, placeFlipped || e.altKey);
      // Hover only feeds `nameplate: 'hover'`; a plain read, never a claim on the gesture.
      if (e.buttons === 0) {
        const { x, y } = worldOf(e);
        if (!lastPoint) useTokenInteraction.setState({ pointed: true });
        lastPoint = { x, y };
        useTokenInteraction.getState().setHovered(tokenAt(x, y)?.id ?? null);
      }
      return;
    }
    claim(e);
    const world = worldOf(e);
    // Snapped with the server's own function, so the optimistic sprite lands exactly
    // where the authoritative echo will put it.
    const x = snap(world.x - drag.dx, drag.size);
    const y = snap(world.y - drag.dy, drag.size);
    if (x === drag.x && y === drag.y) {
      point(e);
      return;
    }
    // Raised edges on the way (plan §7): a chip for each one worth naming, and a crossing whose
    // kind blocks ends the gesture where it started — the DM's own drags are never refused.
    const held = layer.tokens().find((t) => t.id === drag!.id);
    const verdict = judgeDragHop(held?.levelId, [drag.x, drag.y], [x, y]);
    for (const c of verdict.chips) useCrossingChips.getState().show(c, c === verdict.refused);
    if (verdict.refused) {
      refuseDrag(e);
      return;
    }
    const { id, group } = drag;
    drag.x = x;
    drag.y = y;
    // M1: a drag that moves opens nothing and shuts the card it had.
    if (!drag.moved && useTokenInteraction.getState().cardOpen) useTokenInteraction.getState().setCardOpen(false);
    drag.moved = true;
    layer.placeAt(id, x, y);
    point(e);
    // Streamed: the server may hold these steps back from its database; the drop is not.
    throttle.run(() => send('move', { id, x, y }, group, true));
  };

  /** A crossing refused the move: let go of the token and put it back where it was picked up. */
  const refuseDrag = (e: PointerEvent): void => {
    if (!drag || !gesture) return;
    press = null;
    layer.setDragging(drag.id, false);
    useTokenInteraction.getState().setDraggingId(null);
    useDragPoint.setState({ drag: null });
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    revert();
  };

  const onUp = (e: PointerEvent) => {
    // M2: a press that ends on the token it began on, without moving it, is a click: the one
    // opener decides what opens. That holds for a token this seat may not drag too.
    const pressed = press;
    press = null;
    if (pressed && !drag?.moved) {
      const { x, y } = worldOf(e);
      const token = tokenAt(x, y);
      if (token?.id === pressed) openTokenCard(token);
    }
    if (!drag) return;
    claim(e);
    // The throttle may have dropped the last move — the drop is always sent.
    if (drag.moved) send('move', { id: drag.id, x: drag.x, y: drag.y }, drag.group);
    layer.setDragging(drag.id, false);
    useTokenInteraction.getState().setDraggingId(null);
    useDragPoint.setState({ drag: null });
    // A gesture that never moved sent nothing, so there is nothing a refusal could undo.
    if (gesture && drag.moved) {
      gesture.to = { x: drag.x, y: drag.y };
      gesture.endedAt = Date.now();
    } else {
      gesture = null;
    }
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };

  /** A cancelled press is never a click. */
  const onCancel = (e: PointerEvent) => {
    press = null;
    onUp(e);
  };

  // Table v2 (board 12) — a library tile dragged onto the map places its def where it drops;
  // Alt on the drop turns round whether it lands hidden. DM only: `place` is the DM's command anyway.
  const carriesDef = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes(TOKEN_DEF_DRAG);
  const onDragOver = (e: DragEvent) => {
    if (!carriesDef(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    hold(useTokenInteraction.getState().draggedDefId, e, e.altKey);
  };
  const onDrop = (e: DragEvent) => {
    letGo();
    const defId = e.dataTransfer?.getData(TOKEN_DEF_DRAG);
    if (!defId) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const { x, y } = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const levelId = activeLevel();
    send('place', { defId, x, y, ...(levelId ? { levelId } : {}), ...(landsHidden(defOf(defId), e.altKey) ? { hidden: true } : {}) });
  };

  canvas.addEventListener('pointerdown', onDown, true);
  canvas.addEventListener('pointermove', onMove, true);
  canvas.addEventListener('pointerup', onUp, true);
  canvas.addEventListener('pointercancel', onCancel, true);
  canvas.addEventListener('dragover', onDragOver);
  canvas.addEventListener('drop', onDrop);
  canvas.addEventListener('dragleave', letGo);
  canvas.addEventListener('pointerleave', letGo);
  window.addEventListener('keydown', onAlt);
  window.addEventListener('keyup', onAlt);
  const unsubscribeTool = useActiveTool.subscribe(letGo);
  return () => {
    canvas.removeEventListener('dragover', onDragOver);
    canvas.removeEventListener('drop', onDrop);
    canvas.removeEventListener('dragleave', letGo);
    canvas.removeEventListener('pointerleave', letGo);
    window.removeEventListener('keydown', onAlt);
    window.removeEventListener('keyup', onAlt);
    unsubscribeTool();
    letGo();
    unsubscribe();
    useDragPoint.setState({ drag: null });
    canvas.removeEventListener('pointerdown', onDown, true);
    canvas.removeEventListener('pointermove', onMove, true);
    canvas.removeEventListener('pointerup', onUp, true);
    canvas.removeEventListener('pointercancel', onCancel, true);
  };
}
