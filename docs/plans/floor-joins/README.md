# Floor joins: fix plan

**Next action:** read section 1 (five decisions, each with a default) and say "build", or name what to change.

**State (2026-12-02):** plan only. Nothing is built. Line numbers are from `main` `6031fa3c`. All three faults were reproduced on a copy of the map "Cave01" in the live editor.

| Step | State |
|---|---|
| 0. Branch `floor-joins` off `main` | not done |
| 1. Two builders in parallel | not started |
| 2. `pnpm -r check` once | not started |
| 3. On-screen walk on a copy of Cave01 | not started |
| 4. One scoped browser run | not started |
| 5. Speed timings, deploy all three images, restart the tunnel | not started |

---

## 1. Decisions to confirm

| # | Rule | Default |
|---|---|---|
| J1 | Node mode edits only the floor you selected: its own nodes, its curves kept. It never joins floors into one. The neighbour's nodes show when you select the neighbour. | yes |
| J2 | Walls and rock are drawn only on the outside of joined floors. Where two floors of a layer overlap or touch, the stretch of either outline that lies inside the other has no wall and no rock, brush caves included. A floor lying wholly inside another keeps its whole edge. This replaces the 2026-11-26 choice "a brush cave keeps its whole rock outline". | yes |
| J3 | The opening J2 makes is open on the table too (walk, sight, light), as it already is between two overlapping stone rooms. A door is only needed if the DM wants one. | yes |
| J4 | A painted border is not drawn along a seam with another floor, and it takes its own floor's tint, scale and turn. | yes |
| J5 | Dragging a wall stone on a joined outline moves only the floor that owns that stretch. A stone sitting exactly on a crossing point does not drag. | yes |

---

## 2. What is wrong, and why

### 2.1 Node mode destroys the neighbouring floor (data loss)

**Seen:** select a floor that touches another, press N, drag one node. Both floors are deleted and replaced by one straight-edged polygon with the first floor's walls and floor. Curves are lost. A cave becomes a stone room. Ctrl+Z restores it.

**Cause:** node mode edits the layer's merged outline, not the floor. `resolveOutline` (`packages/core/src/engine/shapeNodeEdit.ts:212-258`) returns the merged ring whenever more than one floor contributes to it. `startDrag` (`:861-875`) then collapses every contributor into one polygon built by `makePolygonShape` (`:491-509`), which copies the first contributor's fields onto it, and `commitOutline` (`:517-582`) removes the originals. The design dates from when a layer had one look; floors have had their own walls, bands and textures since, and the collapse was never revisited. The only test (`shapeNodeEdit.test.ts`) mocks the union to a single contributor.

### 2.2 A lighter strip with a hard edge where two floors should blend

**Seen:** at the seam between a tinted stone room and a cave, a quarter-cell strip of plain grey with a hard outer edge. Clearing the room's painted border removes it and leaves the soft ramp.

**Cause:** the seam blend is a true ramp (`engine/edgeTransitions.ts:177-191`) and is drawn first. Every walled floor's painted border is drawn after it (`engine/floorWallRenderer.ts:962`), as a band just inside the floor's own outline, hard on its outer edge (`engine/pieceRenderer.ts:132-146`). A wall normally hides that edge. Where the wall is gone because another floor meets it, the band is exposed and covers the room's half of the blend. It is also painted with `look: { scale: 1 }`, so it ignores the floor's tint, scale and turn.

### 2.3 Cave rock runs across the opening; stone and rock do not join

**Seen:** where a brush cave crosses a stone room's wall, the wall is cut (with its end pieces), but the cave's rock runs on across the gap and inside the room. Two brush caves with different rock kits each keep their rock across the other's mouth.

**Cause:** a floor carrying `edgeMaterial` owns its whole edge (`shared/caveFloor.ts:1-9`). `caveEdges` (`:151-180`) unions such floors only with others of the same kit and width, and ignores every other floor. `laidCaves` (`engine/material/materialRenderer.ts:286-299`) lays rock round that whole outline, stopping only at doors and at stretches erased open (`layer.caveOpenings`). `resolveWalls` (`shared/wallResolve.ts:140-160`) stands a `cave` wall along the whole outline too, so the junction is also closed on the table. The stone is removed along the stretch that lies on the cave's edge (`shared/wallLook.ts:439-443`), which is the gap in the wall.

### 2.4 A door in that gap (not traced yet)

**Seen:** the door saved on Cave01 at the crossing is free-standing (`wallId: ""`), and its leaf lies along the tunnel, at right angles to the gap. Cause not established. It is traced first in step B5 below, before anything is changed.

---

## 3. The fixes

### Builder A: node mode (2.1), rules J1 and J5

Owns `packages/core/src/engine/shapeNodeEdit.ts`, `ringStoneDrag.ts`, their tests, the node overlay and the floor card's node count in `canvas/src/editor/**`, and one editor browser spec.

1. **A selected floor is edited as itself.** `resolveOutline` returns the floor's own ring, its own tangents and its own holes for every floor, the way it already does for a ground piece (`:227-235`). `contributors` is that one floor.
2. **No collapse.** Remove the multi-contributor branch from `startDrag` and `commitOutline`, and `makePolygonShape` once nothing uses it. A drag writes `contours` and `tangents` of one floor and nothing else: no ids change, no floor is removed, no order changes.
3. **Wall stones on a joined outline (J5).** `resolveRingOutline` / `beginGroupOutlineDrag` map the grabbed stretch to the one floor whose own outline it lies on (the same owner `floorStylesAlong` picks, `shared/wallLook.ts:590`) and edit that floor's ring. A stone on a crossing point, which belongs to neither floor's own nodes, does not start a drag.
4. **The card's "Nodes" count** reads the selected floor's own count.
5. **Tests, with the real union (no mock):** two overlapping floors with different walls, textures and one curved edge; drag a node of A; assert both floors still exist with the same ids, looks, order and curves, only A's contour changed, and one undo restores it. The same for a stone drag. One browser spec for the Cave01 sequence: select, N, drag, the neighbour's look is unchanged.

### Builder B: seams and edges (2.2, 2.3, 2.4), rules J2, J3 and J4

Owns `packages/core/src/shared/caveFloor.ts`, `wallResolve.ts`, `wallLook.ts`, `packages/core/src/engine/material/**`, `engine/pieceRenderer.ts`, `engine/floorWallRenderer.ts`, `engine/edgeTransitions.ts`, the Door tool, and their tests. Loads a taste skill before any change that alters how a seam looks.

1. **Painted border (J4).** The border's band is cut wherever the floor's outline is a seam: remove from its clip the other non-ground floors of the layer, grown by the band's width. Paint it with the floor's own look (tint, scale, turn, offset, opacity), the look the fill uses.
2. **Seam stretches, worked out once (J2).** One function in `shared/caveFloor.ts`: for a cave's outline, the stretches that lie inside or on the edge of another non-ground floor of the layer that does not wholly contain the cave. Boxes are compared first, so a cave with no neighbour costs no union call. Memoised on the layer's children.
3. **Rock stops there.** `laidCaves` adds those stretches to the gaps it already takes from doors and `caveOpenings`, so the band is laid as runs that end at each crossing. The saved rock line (`rockLines`) follows.
4. **So does the wall (J3).** `caveWallRuns` treats the same stretches as open, so `resolveWalls` stands no cave wall across the junction, and the table's walk, sight and light pass through it. The stone already ends there with its end piece. Caves of different kits open to each other by the same rule.
5. **The door (2.4): trace, then fix.** Find why a door placed in such a gap is saved free-standing and why its leaf lies across the tunnel (`engine/tools/DoorTool.ts` `placementAt`, about `:95`). With steps 2 to 4 in, a door placed in the opening must sit between the two wall ends with its leaf along the wall line. If the cause lies outside the owned files, stop and report it.
6. **Tests:** a cave crossing a stone room: no rock and no cave wall on the stretch inside the room, rock on the rest; a cave wholly inside a room keeps its full ring; two caves of different kits open to each other; a walk across the junction is free in the walk grid; the border is clear along a seam and carries its floor's tint; an edit to one cave leaves a far cave's laid pieces identical (the existing stability guard).

Not in this pass: a painted joining piece between rock and stone at the crossing (the kit's transition pieces), and any change to how stone variants are picked along a run.

---

## 4. What changes for existing maps

- Any map where a brush cave overlaps a walled floor opens at that junction, in the editor and on the table. Before, it was closed unless a door or an erased opening was there.
- Room suggestion may now see the cave and the room as one space. A door or a room divider keeps them apart.
- Nothing is rewritten in saved maps. The change is in how they are drawn and resolved.

---

## 5. Speed budgets (against `main`, cold and warm, three runs each)

| What | Budget |
|---|---|
| Opening Cave01 in the editor | within 5% of main |
| One node-drag frame on a floor of 200 nodes | no slower than main; the neighbour's rock is not laid again (guard test counts the calls) |
| Seam stretches | worked out once per change to the layer's floors, never per frame |
| A layer with no brush cave | zero extra union calls (guard test) |

---

## 6. Checks

1. Unit tests above, then `pnpm -r check`, once, after both builders.
2. **On screen, on a fresh copy of Cave01, before any browser run:** the node sequence from the report (select the big cave, N, drag a node: the tunnel and the stone room keep their looks); the seam at the stone room (soft ramp, no strip); the crossing (rock stops at the wall ends, opening clear); a door placed in the opening; the same map published to a test table and a token walked through the junction.
3. One scoped browser run: the new node spec plus `rooms-looks`, `material-brush` and the cave specs in `canvas/tests/e2e`. A failure stops and is reported before any retry.
4. Speed timings from section 5. Deploy all three images (the table and server share this code), restart the tunnel after the containers come up, then check the live table's connection.

---

## 7. Order and time

0. Branch `floor-joins` off `main`, in its own folder, because the main checkout holds uncommitted work.
1. Builders A and B in parallel: about 2 to 4 hours.
2. Check, walk, browser run, timings, deploy: about 2 to 3 hours.
