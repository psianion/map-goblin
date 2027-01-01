# Token copy colours and place preview

## TLDR

- **Copies get colours.** The second, third, fourth token of one type each take a different ring colour, on the map, in the Tokens tab, on the turn order and on the card. Today only the name differs (`Goblin 2`), and the name shows on hover only.
- **Placing shows a preview.** A dimmed copy of the token follows the pointer, snapped to the square it will land on, for click-to-place and for a tile dragged from the dock. The Sound and Pin tools get the same.
- **Size.** One server rule (two call sites), one ghost on the token layer, two small ghosts in the Sound and marks layers.

## 1. What the code does today

| Thing | Where | Today |
| --- | --- | --- |
| Name of a copy | `packages/mechanics/src/tokens/names.ts`, used by `place` (`tokens/module.ts:632`) and `runEncounter` (`triggers/module.ts:1295`) | `Goblin`, `Goblin 2`, `Goblin 3` from the dock; `Goblin 1..n` from an encounter |
| Ring of a copy | `ringColour` in `session/client/src/modules/tokens/TokenRenderer.ts:55` | the token's own `ring`, else the disposition colour: every hostile copy is the same red |
| Ring in the panels | `TokenPortrait` takes `ring` in the Tokens tab, turn order (`CombatBar`, `PartyRail`), token card, character sheet | already draws whatever `token.ring` holds |
| Click-to-place | `drag.ts:421` (`placingDefId`) | sends `place` on the click; nothing is drawn under the pointer |
| Drag a tile | `TokensTab.tsx:415` sets `TOKEN_DEF_DRAG`, `drag.ts:576` drops | the browser's own drag picture only; nothing on the map |
| Sound tool | `modules/sound/place.ts:57` | crosshair cursor, no preview |
| Pin tool | `shell/marks/markInput.ts:139` | no preview |
| Existing ghost | `tokenGhost()` in `TokenRenderer.ts:470` | dimmed token with no name, used by the turn-start mark |

## 2. Copy colours

**Rule.** A copy's number picks its ring. Number 1 (or no number) keeps the ring it has today. Numbers 2 and up take `COPY_RINGS[(n - 2) % COPY_RINGS.length]`.

```ts
// packages/mechanics/src/tokens/names.ts
export const COPY_RINGS = ['#3b82f6', '#f97316', '#a855f7', '#22d3ee', '#a3e635', '#f5f5f5', '#92400e', '#0f766e'] as const
export function copyRing(n: number): string | undefined
```

Blue, orange, purple, cyan, lime, white, brown, teal: none is one of the three disposition colours, so copy 1's red, yellow or green ring stays distinct. From the tenth copy on the colours repeat; the number still differs.

**Where it is set (server, stored on the token as `ring`).**

1. `place` (`tokens/module.ts:632`): when the name takes a number, `fields.ring = copyRing(highest + 1)`. Characters (`kind === 'pc'`) are untouched, as for names.
2. `spawn` (`tokens/module.ts:671`): the name arrives numbered with `t.base` beside it; `n = highestNumber(base, [name])`, and `copyRing(n)` when defined goes onto the token after the type's fields.

Nothing changes on the client for the colour to show: every view already draws `token.ring`.

**What stays as it is.**

- The DM can still change any token's ring on its card.
- Editing a type's ring still carries to its placed copies (`propagateDefEdit`), as today.
- A copy colour is applied even when the type has a ring of its own or `none`: copies must differ.
- Tokens already on a map are not recoloured.

## 3. Place preview

### 3.1 Tokens

One ghost container on the token layer (`mountTokenLayer`), above the tokens, built with `tokenGhost()` from the type:

```ts
{ ...def, id: 'placing', defId: def.id, x, y, elevation: 0, z: 0, hidden, ownerId: null, ring: copyRing(next) ?? def.ring }
```

- `next` is counted as the server counts it: `highestNumber(def.name, every token name on the scene) + 1`, and only for a type that is not a character. The preview so shows the colour the copy will get.
- Position: `snap(x, def.size)`, `snap(y, def.size)` from `@dnd/mechanics`, the same snap `place` applies.
- **Click-to-place:** shown while `placingDefId` is set and the pointer is over the map; follows `pointermove`. A monster stays in hand after a click, so the ghost stays and takes the next colour when the new token comes back.
- **Dragged tile:** `dragover` cannot read the dragged id, so `LibTile` records it on `dragstart` and clears it on `dragend` (one field beside `placingDefId`). The ghost follows `dragover` and goes on `dragleave`, `drop` and `dragend`.
- **Hidden:** a monster or an NPC placed from the dock lands hidden from the players, and its ghost carries the eye-slash badge; the DM shows it when the scene is ready. Alt, held or on the tile's arming click, places it shown. A character is the other way round.
- **Not shown:** touch pointers, while another tool is armed (`isToolActive()`), in a replay, with the pointer off the map.
- Rebuilt only when the type, its ring or the hidden flag changes; a pointer move only sets its position.

### 3.2 Sound

While the Sound tool is armed and the pointer is over the map: a dimmed copy of the sound marker (the round chip with the speaker icon) at `cellCentre` of the pointed cell, in `SoundLayer`.

### 3.3 Pin

While the Pin tool is armed and the pointer is over the map: a dimmed `MapPin` at the pointer in `MarksLayer`. None over an existing pin, where a click opens that pin.

## 4. Not in this pass

- A preview of where a room's encounter will spawn (the Spawn button). Its monsters arrive hidden and the squares are chosen on the server.
- A number drawn on the token itself.
- The map editor (canvas). This pass is the table only.
- Ping, Measure, Template, Draw: these already draw as the pointer moves.

## 5. Tests and checks

Baseline first: `pnpm -r --no-bail check` on the untouched branch, so a failure that predates the pass is known.

| Where | Test |
| --- | --- |
| `tokens/names.test.ts` | `copyRing(1)` is undefined, `copyRing(2)` is the first colour, the list wraps |
| `tokens/module.test.ts` | three placed from one type hold rings `[type's, COPY_RINGS[0], COPY_RINGS[1]]`; a character holds its own; `spawn` of `Goblin 1..3` holds the same three; a lone `Warg` holds none |
| client, beside `ReachLayer.test.ts` | the ghost's state: which type, which ring, which snapped square, gone when disarmed or when a tool is armed |
| `SoundLayer` and `MarksLayer` tests | the ghost is there while the tool is armed and the pointer is on the map, and not otherwise |

Existing tests that assert names (`Goblin 2`) must pass unchanged.

End: `pnpm -r --no-bail check` green once.

**One walk on screen** (tester, local lane, a real map, not the Warren), with screenshots:

1. Arm a monster tile: the ghost follows the pointer and snaps.
2. Place four: four ring colours on the map, in the Tokens tab and on the turn order after Start encounter.
3. Hold Alt: the ghost carries the hidden badge; the placed token is hidden.
4. Drag a tile onto the map: the ghost follows, the token lands where it showed.
5. Spawn a room's encounter with three of one monster: three colours.
6. Sound tool and Pin tool: each shows its ghost; the click lands where it showed.
7. Esc: the ghost goes.

## 6. Speed

Nothing is added to map open, to the token layer's sync or to its per-frame tick. With nothing in hand the ghost does not exist. While placing, a pointer move sets one container's position. The walk reads the map-open time on the lane before and after; it must not move.

## 7. Order of work

Branch `token-copy-colours` off `main`. Three commits:

1. Copy colours: `names.ts`, `place`, `spawn`, their tests.
2. Token place preview: the ghost, the dragged-type field, its test.
3. Sound and Pin previews, their tests.

## 8. Open choices

| Choice | Default in this plan |
| --- | --- |
| Where the colour sits | On the ring. The other way: every ring keeps its disposition colour and a small coloured dot with the number sits on the token. |
| What "etc." covers | Sound and Pin, the table's other click-to-place tools. |
| Tokens already on a map | Left as they are. |
