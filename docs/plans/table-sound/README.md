# Lobby row and table sound: build plan

**State (2026-12-02):** go given, defaults D1 to D5 taken, music default set to 10% (30% was too loud on the first listen). Line numbers are from `main` `6031fa3c`. This plan replaces the open questions in `discussion.md` (the eight defaults there are taken, see 2.3). The lobby look follows the approved mock-up; where the mock-up and section 2.1 differ, the mock-up wins.

| Step | State |
|---|---|
| 0. Move branch `table-sound` up to `main` | done |
| 1. Shared types commit | not started |
| 2. Three builders in parallel | not started |
| 3. `pnpm -r check` once, cross-builder fixes | not started |
| 4. On-screen walk, every seat | not started |
| 5. One scoped browser run | not started |
| 6. Speed timings against prod, deploy | not started |

---

## 1. Decisions (defaults taken 2026-12-02)

| # | Question | Taken |
|---|---|---|
| D1 | A placed sound travels through open space and around corners; walls and closed doors stop it. (A straight-line rule like light would silence a fireplace the moment you step round a corner in the same room.) | yes |
| D2 | A trap's sound is set on the trap, in the map editor, where traps are made. Placed sounds and music are set on the table. | yes |
| D3 | Every player's browser is told where each placed sound sits, even ones in rooms not found yet. It shows nowhere on screen; only someone reading the page's data could find it. | fine for beta |
| D4 | Music switches to the combat track while initiative is running and back when it ends. | yes |
| D5 | Replay plays no sound in this pass. Every sound change is in the session record from day one, so replay and the movie can add it later. | yes |

---

## 2. What gets built

### 2.1 Lobby (players)

```
              Campaign name
         Waiting for <DM> to start
              scene name

   (O)      (O)      (◌)      (O)       (+)
  Brakk    Lyra     Kit      Thorin   Make your own
  Pim ✓    Ana     Loading   Free
```

1. **Background:** the live scene's picture, blurred and greyed like pause, behind the whole page. Source is the scene thumbnail (`GET /api/maps/:mapId/thumbnail`, `SceneThumb.tsx:11`), which does not wait for the map download. No thumbnail, or the switch off, gives the plain page. The switch is the existing "Show the scene in the lobby" (`LobbyStrip.tsx:28-33`); its default flips to on for new tables (`table/module.ts:34`).
2. **One row of big tokens** replaces the "Your character" panel and the "At the table" list (`Lobby.tsx:46-194`). One tile per joined player: token picture (96 px, 72 px on a phone), character name, player name, status (Ready, Loading, Away, Choosing a character), sheet link mark, small Discord picture on the corner. The row wraps on a phone.
3. **Free DM-made characters sit in the same row** after the seats, dimmed, marked "Free" or "Saved for <name>". A click claims one (`tokens.pc-claim`) when you hold none. "Make your own" is the last tile when the DM allows it.
4. **Your own tile** carries a ring that fills with the map download (`useTableAssets`, local only) and turns into the Ready tick. Other seats show Loading or Ready as today; download fractions are not sent to the server.
5. **Click your own tile** turns the lobby card itself into "Your seat" (no second dialog; Back or Escape returns):
   - **Token:** picture, crop, ring (`TokenArtEditor`), the D&D Beyond lines (`BeyondLine`, `LinkOffer`, `SwitchOffer`, `LinkedLine`), "Choose a different one".
   - **Sound:** mute, Music volume, Sounds volume, a "Test" button.
   - **Look:** Light, Dark, System (`applyTheme`, `packages/ui/src/theme/theme.ts:52`).
6. **While you have no character**, a slim panel under the row holds the D&D Beyond steps and sheet card (`SetupSteps`, `WaitingForSheet`, `SheetCard`), as today.
7. **Start:** the lobby fades out over the map in one true opacity ramp (about 280 ms, none with reduced motion). The map mounts at once underneath; the fade never delays it.
8. **In play:** the same Sound sliders also sit in the View menu (`shell/top/ViewMenu.tsx`), so volume can change mid-game.

Not in this pass: a DM note line, the DM's own lobby view, per-seat download percentages.

### 2.2 Sound

One sound each to start, all CC0, from `D:\dev\sound-assets\test-0\`:

| Use | Sound | Default for |
|---|---|---|
| Music | Forest Exploration | lobby and table |
| Music | Battle Theme A | combat |
| Loop | Fireplace | placed sounds |
| One-shot | Click | trap sounds |

1. **Music the DM sets:** three slots, Lobby, Table and Combat, each one track or None. Defaults are filled in. Lobby plays until Start, Table after it, Combat while initiative is running (D4). Changes crossfade over 2 s. Same track in two slots keeps playing through the change.
2. **Placed sounds:** the DM drops a sound on the live map. Each has a sound, a start volume, a range in cells, a "heard through walls" switch and an on/off switch. Saved with the scene. Each player hears it from their own token.
3. **Trap sounds:** a new "Play a sound" action on a trigger, with the same four settings. It plays once at the trigger's spot when it fires (D2).
4. **Each player's own volume:** mute, Music, Sounds. Saved in the browser. Defaults: Music 10%, Sounds 75%, so music sits under Discord voices.
5. **One DM master switch:** "Table sound on/off".

### 2.3 How a placed sound is heard (the eight defaults from `discussion.md`)

- Through walls **off:** volume falls in a straight fade from the start volume to silence at the range, measured along the open path from the sound to the listener (D1). A wall or a closed door stops it; an open door or an archway lets it through; a window does not block.
- Through walls **on:** the fade uses straight distance and ignores walls. When a wall or closed door is in the direct line, the sound is muffled (low-pass about 700 Hz) and 40% quieter.
- A player with several tokens hears from the one that hears it loudest. A player with no token on the scene hears music only.
- A sound is heard only by tokens on its own level.
- The DM hears from the selected token, else from the middle of the view.
- Players never see a sound marker. The DM sees a marker and its range circle while the Sound tab is open.
- Trap sounds use the same rule, once.
- Placed sounds are not set in the map editor.

---

## 3. How it is built

**Main rule: the server stores what is playing and what happened; each browser works out its own mix.** Nothing per-listener is stored, so the session record holds every cue (`registry.ts:277-293` records every module write).

### 3.1 Shared types (first commit, builder S1)

`packages/mechanics/src/sound/types.ts`:

```ts
export type MusicSlot = 'lobby' | 'table' | 'combat'
export interface PlacedSound {
  id: string; soundId: string
  x: number; y: number; levelId?: string   // cells; absent level = first level
  volume: number        // 0..1
  range: number         // cells, 1..60
  throughWalls: boolean
  on: boolean
}
export interface SoundState {
  on: boolean
  music: Record<MusicSlot, string | null>
  byScene: Record<string, PlacedSound[]>
}
/** A one-shot. No x/y = heard by the whole table at `volume`. */
export interface SoundCue {
  soundId: string; volume: number
  x?: number; y?: number; levelId?: string; range?: number; throughWalls?: boolean
}
```

- `TriggerAction` (`packages/core/src/shared/prep.ts:216`) gains `{ kind: 'sound'; soundId: string; volume: number; range: number; throughWalls: boolean }`.
- `TriggerLogEntry` (`triggers/types.ts:110`) gains `sound?: SoundCue`.
- Pack index, `/sounds/index.json`: `{ version: 1, sounds: [{ id, title, kind: 'music' | 'loop' | 'once', file, seconds, author, licence, source }] }`.
- Client seam for the lobby: `session/client/src/modules/sound/SoundSettings.tsx` exports `SoundSettings` (mute, two sliders, Test). Builder S2 lands it first; builder L only mounts it.

### 3.2 Server and rules (builder S1)

1. **`sound` module** (`packages/mechanics/src/sound/module.ts`, pattern: `pins/module.ts`). DM-only commands: `set-on`, `set-music {slot, soundId|null}`, `place {sceneId, soundId, x, y, levelId?}` (defaults: volume 0.8, range 6, through walls off, on; 40 per scene), `update {sceneId, id, patch}`, `remove {sceneId, id}`. `forgetScene: dropScene`. No `redact` (D3). Export `./sound` in `packages/mechanics/package.json`, register in `session/server/src/index.ts` near `:197`, add to `RECORDED_MODULES` (`modules/history.ts:15`) so place, move and remove undo with Ctrl+Z.
2. **Trigger action.** `case 'sound'` in `runFireAction` (`triggers/module.ts:1059`): one `pushLog` with `kind: 'sound'`, empty text, `toPlayers: true`, and the cue. The spot comes from a new `ResolvedTrigger.soundAt`, set in `prepResolver.resolveActions` from `zoneAnchor` (`prepResolver.ts:258`) the way `spawnAt` is (`:216`); no anchor means a table-wide cue. `redact` already passes `toPlayers` log lines whole (`module.ts:196`).
3. **Hearing rules, pure**, in `packages/core/src/shared/hearing.ts`, no drawing imports:
   - `soundSegments(walls, doors)`: `buildOcclusionSegments` (`occlusion.ts:86`) kept where `blocksSound` (already on every segment, read by nothing today).
   - `reach(source, range, segments)`: flood over cells from the source, 8 neighbours, straight step 1, diagonal 1.414; a step is closed when the line between the two cell centres crosses a segment, and a diagonal also needs both of its straight steps open. Returns cell to path length, cut at `range`.
   - `heard(sound, listener, field, segments)`: `{ gain, muffled }` by the rules in 2.3.
4. **Sound files.** `tools/sound-pack.mjs` reads a set folder and its `licences.json`, encodes each file to MP3 with ffmpeg (music 128 kbps stereo, loops and one-shots 96 kbps mono), names it `<id>-<8hex>.mp3`, and writes `canvas/public/sounds/index.json`. Add `/sounds/` to both nginx files next to the pack rules (`session/client/nginx.conf:38-52`, `/nginx.conf:31-40`): hashed MP3s cached for a year, `index.json` not cached.
5. **Map editor.** "Play a sound" in the trigger action editor (`canvas/src/editor/families/text/ZoneSheet.tsx:585-657`), with its summary and check in `prepModel.ts` (`:152`, `:124`): sound tiles with a play button, Volume, Range, Heard through walls. Load a taste skill for this piece.

### 3.3 Table client (builder S2, loads a taste skill)

All in `session/client/src/modules/sound/`:

1. **`settings.ts` and `SoundSettings.tsx`** first. Browser key `gg.table.sound`, shape `{ muted, music, sounds }`. Also mounted in `ViewMenu.tsx`.
2. **`mixer.ts`:** one `AudioContext`, a music bus and a sounds bus under a master gain. Voices are decoded buffers. Every looping voice loops by overlapping itself (music 3 s, loops 1 s), so a file's loop point and MP3 padding are never heard. Every gain change is a real ramp (`linearRampToValueAtTime`, `setTargetAtTime`), never a jump or steps.
3. **Unlock:** resume the context at the very top of the Join click (`JoinSession.tsx:139`, before any `await`) and on the first pointer or key press anywhere. While the context is suspended and something should be playing (a reload, a Discord return), show a small "Turn sound on" chip.
4. **`want.ts`, pure:** from the `sound` slice, the `table` slice, initiative (`status === 'running'` on the shown scene), the listener position and the map's walls and doors, return the voices that should be playing with their gains. One function serves the lobby and the table, and later replay.
5. **Director:** subscribes to the stores and brings the mixer to what `want` returns. Mounted for every role, in the lobby too. Off when `isReplaying()` (D5). Reach fields are worked out once per sound and door state, never on a token move. Token position is the state position (`Token.x/y`, `tokens/types.ts:129`) with a 150 ms gain ease. Walls and live doors come from the core store, which `syncDoorsToLighting` already keeps current (`doorLighting.ts:43`).
6. **Cues:** new `triggers` log lines carrying `sound` play once. Lines already there when the page mounts are skipped. `useTriggerToasts` must not toast a `kind: 'sound'` line.
7. **Sound tab** in the DM dock, key 9: `DockTabId`, `DOCK_TAB_ORDER` and the `key` union in `shell/dock/registry.ts:4-14`, one `registerDockTab` in `tabs.ts`. Body: the master switch, the three music slots as tiles with a play button (pictures-not-dropdowns applies: tiles, no name dropdown), "Place a sound", and this scene's placed sounds with an on/off switch each.
8. **Placing:** tool `sound` (`session/tools.ts:12`). A click drops a marker at that cell and opens its card (pin pattern: `markInput.ts:139`, `PinCard.tsx`, `MapCard`). The marker drags (light pattern: `LightEditor.ts:85-95`, one command per drag). The card has sound tiles, Volume, Range (cells, shown in feet too), Heard through walls, On, Delete; sliders send debounced like `lightCommit.ts:12`. Marker and range circle are SVG, DM only, mounted through the tab's `onMap`. Every icon-only control has a tooltip.
9. **Test probe:** `window.__soundProbe()` lists the playing voices and their gains, gated like `__fogProbe`.

### 3.4 Lobby client (builder L, loads a taste skill)

All in `session/client/src/shell/lobby/`, inside the v2 tokens:

1. `Lobby.tsx` becomes: backdrop, header, row, the no-character panel, footer (Leave table).
2. New `LobbyBackdrop.tsx` (2.1 item 1), `PartyRow.tsx` (items 2 to 4), `SeatView.tsx` (item 5). The seat view is the same card transformed in place (`viewMorph.ts`), not a dialog: your token travels between its tile and the editor, the card's height animates, Back and Escape return.
3. The Start fade (item 7) lives where the page swaps the lobby for the table (`pages/GameTable.tsx`).
4. `CharacterPicker.tsx`, `PickCharacterCard.tsx`, `LobbyStrip.tsx`, `SeatRoster.tsx` stay as they are; the picker still serves the "Pick your character" card on a started table.
5. **Test ids kept**, because the shared join helper and ten browser specs use them: `lobby`, `lobby-table`, `lobby-waiting`, `lobby-seat` (with `data-ready`), `lobby-loading` (with `data-state`), `lobby-pc` (with `data-state`), `lobby-mine`, `lobby-make-own`, `lobby-pc-name`, `lobby-pc-create`, `lobby-confirm`, `lobby-leave`, `lobby-edit-token`, `lobby-change`, `lobby-returning` and the `lobby-beyond20-*`, `lobby-sheet-*`, `lobby-link-*`, `lobby-switch-*` families.

### 3.5 File ownership

| Builder | Owns |
|---|---|
| S1 | `packages/mechanics/src/sound/**`, `packages/mechanics/src/triggers/**`, `packages/core/src/shared/prep.ts`, `packages/core/src/shared/hearing.ts`, `session/server/**`, `tools/sound-pack.mjs`, `canvas/public/sounds/**`, both nginx files, `canvas/src/editor/**` |
| S2 | `session/client/src/modules/sound/**`, `shell/dock/**`, `session/tools.ts`, `shell/top/ViewMenu.tsx`, `session/useTriggerToasts.ts`, `pages/JoinSession.tsx`, `e2e/sound.spec.ts` |
| L | `session/client/src/shell/lobby/**`, `pages/GameTable.tsx`, `packages/mechanics/src/table/module.ts` (the one default), `e2e/lobby.spec.ts` |

A builder that needs a line in another's file asks for it in its report; nobody edits across.

---

## 4. Speed budgets (measured against prod, cold and warm, three runs each)

| What | Budget |
|---|---|
| Cold player join to lobby on screen | within 0.1 s of main |
| Start to first map frame | within 20 ms of main (about 85 ms on the dev build) |
| Requests before the map is on screen at the table | no sound file among them; update the boot-timing allow-list only for the lobby track |
| Lobby track | fetched after the lobby paints, at most 1.6 MB |
| Per animation frame | the mixer does no work |
| Token move | no reach field worked out again (guard test counts the calls) |
| One reach field, range 12 | under 5 ms |

---

## 5. Checks

1. **Unit:** module commands, roles and scene deletion; the trigger action writes one log line with its cue; `hearing` (fade, round a corner, closed door, open door, window, through walls muffled, other level silent); `want` (lobby, table, combat, master off, same track kept); settings; lobby row states and the seat card; a toast is not raised for a sound line. Then `pnpm -r check`, once, after all three builders.
2. **On screen, by hand, before any browser run:** a throwaway lane, the DM seat and two player tabs, one bot pointed at the lane. Walk: lobby look in light and dark and at 390 px, claim, make, edit token, theme, volumes, Start fade, music slots, combat switch, place and drag a sound, walk a token toward it and behind a closed door, fire a trap, reload a player tab (chip), undo a placement. Sound is checked through the probe and the tab's audible mark; listening is the user's check after deploy.
3. **One browser run, at the end, scoped, through context mode, one tester:** `lobby.spec.ts`, `sound.spec.ts`, and `pause`, `rejoin`, `host-join` for the join helper. A failure stops and is reported before any retry.
4. **Speed timings** from section 4, then deploy as `cv-<sha>-fa` with the FA pack copied in. Rollback tag: `cv-9f9120a-fa`.

---

## 6. Known limits

- A player's browser only knows the walls the party has found, so in rare layouts a player can hear a sound a little differently from the DM. The fix, after beta, is for the server to work out each sound's reach.
- No sound in replay or the movie yet (D5).
- One music set for the whole table, not per scene.
- No DM uploads, no soundboard, no automatic door or dice sounds, no Discord voice.
- Each music track is held decoded in memory (about 33 MB each). Fine for three slots; a bigger library needs streaming.

---

## 7. Order and time

0. Fast-forward `table-sound` to `main` in `D:\dev\map-goblin-sound`. One branch, one PR for both features.
1. S1 commits the shared types (3.1).
2. S1, S2 and L build in parallel: about 3 to 5 hours.
3. Check, walk, fixes, browser run, timings, deploy: about 3 to 4 hours.

Rough total: one working day.
