# Table sound: discussion so far

**Next action:** answer the 8 questions in section 1. Each has a default in brackets; "defaults ok" settles all of them.

**Where we are (2026-11-30):** brainstorm and architecture discussion only. Nothing is built. Branch `table-sound` off main `70ca8ab5`, in this folder. No plan yet, and no build until a full plan is read back and you say "build".

| Step | State |
|---|---|
| 1. Brainstorm what sound the table needs | done |
| 2. Find free sound and music sources | done |
| 3. Pick 4 test sounds | done, not listened to yet |
| 4. Architecture discussion | in progress: 8 questions open |
| 5. Write the plan, then mocks | not started |

---

## 1. Open questions (answer these first)

Your model, in your words: *"DM sets the sounds on the table with proximity and if it can be heard through walls, the sound is propagated depending on where the player token is. DM can set an initial volume and then proximity of cells reduce further until where DM has set. Similar to lights."*

So a placed sound = a spot on the map + a starting volume + a range in cells (fades to silent at the range) + a "heard through walls" switch. Each player hears from their own token.

**How sound travels**
1. Through walls **off**: a wall blocks it like it blocks light, an open door lets it through, a closed door cuts it. [yes]
2. Through walls **on**: heard on the other side, but muffled and a bit quieter. [yes]
3. Fade: one straight fade from the start volume to zero at the range, or full volume for a few cells first (like a light's bright and dim rings)? [one straight fade]

**Placing and seeing**
4. Placed sounds are saved with the scene and come back next session. [yes]
5. Players only hear sounds. The DM sees a marker with the range circle, like the light marker. [yes]
6. A player with several tokens hears from the nearest one. A spectator with no token hears music only. [yes]

**Scope**
7. Trap and trigger sounds use the same settings (spot, volume, range, through walls) and play once when the trap fires. [yes]
8. Sounds are not set in the canvas editor for now. Maps arrive without sounds, and the DM adds them on the table. [yes]

---

## 2. What sound the table needs (brainstorm)

**Background**
- Moods per scenario (exploring, tavern, tension, combat, boss, victory, rest, travel) as picture tiles, with a crossfade between them.
- Ambience layers under the music (rain, wind, crickets, crowd, cave drips), each with its own volume.
- Could follow what maps already have: time of day, weather, Outdoor/Indoor/Underground.

**Encounter**
- Starting initiative fades to the encounter music. Ending it fades back.

**Proximity (placed sounds)**
- The DM places a sound on the table. Players hear it by distance from their token, blocked or muffled by walls and doors (see section 1).

**Triggers and traps**
- A trap that fires plays its sound at its spot, heard by players in range.

**Around it**
- Players' own volume controls: music, ambience, effects, mute.
- DM soundboard and automatic sounds (doors, dice, damage, turn chime), each type with its own switch.
- Later: DM uploads, Discord voice.

---

## 3. Sources (licence = we host the files and play them in our app, maybe paid later)

**No credit needed (CC0)**
- Freesound with the CC0 filter: widest range, but check each sound's licence one by one.
- Kenney: footsteps, hits, impacts, interface sounds.
- OpenGameArt, CC0 items only. CC0 itch.io packs: check every pack page.

**Credit needed (CC BY): needs a credits page in the app**
- Soundimage.org (Eric Matyas): best music match, hundreds of fantasy loops. Credit can be bought off ($30 per music track, $5 per sound).
- Alexander Nakarada: "commercial use allowed".
- Kevin MacLeod (incompetech): about 1,000 tracks. A credits page counts as credit.

**Need permission first:** Sonniss game-audio bundles, Pixabay, Ivan Duch.

**Do not use:** Tabletop Audio, YouTube Audio Library, BBC sound effects, Zapsplat free tier, Freesound non-commercial items.

**Not confirmed** (sites blocked the check): Mixkit, Purple Planet, Filmmusic.io, Musopen, 99Sounds, Michael Ghelfi.

---

## 4. The four test sounds

Folder: `D:\dev\sound-assets\test-0\` (outside the repo), with `licences.json`. All CC0 from OpenGameArt, no credit needed.

| Slot | File | Length | Notes |
|---|---|---|---|
| Background | `bg.ogg`, "Forest Exploration", Tsorthan Grove | 95 s | stereo, called a loop on its page |
| Encounter | `encounter.mp3`, "Battle Theme A", cynicmusic | 96 s | stereo, loop not stated |
| Proximity | `proximity.ogg`, "Fireplace Sound Loop", PagDev | 29 s | made single-channel so it can sit at one spot |
| Trigger | `trigger.ogg`, "Click", frosty ham | 0.3 s | a plain lever click, not a real trap sound |

Nobody has listened to them yet. Loops are unchecked.

---

## 5. Architecture direction (draft, changes with the answers in section 1)

**Main rule: the server stores cues, each browser works out its own mix.**
- The server keeps *what is playing* and *what happened* ("forest music started at 12:04", "trap fired here at 12:31").
- Each browser works out how it sounds to that player from their token position and the walls and doors.
- Replay and the movie redo the same calculation from the session record, so what each player heard is never stored separately and cannot drift.

**Where things live**
1. **Placed sounds** (DM-placed on the table): saved with the scene, shaped like lights (`LightChild`, `packages/core/src/shared/types.ts:439`).
2. **Trap and trigger sounds:** a new `sound` action on triggers (`packages/core/src/shared/prep.ts:216`). Trigger setup is DM-only, so a trap sound cannot leak before it fires. Triggers already fire on the server (`packages/mechanics/src/triggers/module.ts:1031`).
3. **Live table sound** (music, encounter music, soundboard): a new server module like initiative, with DM-only commands. Its changes are recorded automatically.
4. **Encounter music** needs no cue. The browser sees initiative running and fades over, and replay reads the same initiative record.

**In the browser**
- One Web Audio mixer with music, ambience and effects volumes. Each player's volumes are saved in their browser, like the UI scale (`session/client/src/shell/uiScale.ts`). No extra library.
- Walls and doors: reuse the shared wall and door list sight already uses (`buildOcclusionSegments`, `packages/core/src/shared/occlusion.ts:86`). It does not depend on drawing, so it runs in the browser.
- Unlocking sound: the Join button (`session/client/src/pages/JoinSession.tsx:93`). A page reloaded without a click shows a small "turn sound on" chip.
- The DM hears from the middle of the screen, or picks "hear as player X".

**Replay and the movie**
- Every token move, door change and module change is already recorded with server times (`session_journal`). Replay runs the same mixer.
- The replay page gets a "hear as" picker. Jumping in the timeline resumes music at the right point. Only sounds you play forward through fire.
- The movie renders the soundtrack offline for one chosen listener, the same on every render.
- One catch: replay squeezes idle gaps over 2 s (`session/client/src/replay/timeline.ts:30`), so music must follow the replay clock.

**Files**
- Built-in library: a static pack next to the art packs (versioned names, long caching, an index file).
- DM uploads come later. Server files sit in the database today with a 2 MB cap and images only; music needs about 5 MB per track, an audio check and streaming.

**Known limits found in the code**
- Split party is not possible yet: the server has one active scene for the whole table. Music should be stored per scene so it works when that arrives.
- Replay today shows only the shared table view, not one player's view. "Hear as" does not need per-player vision.
- Privacy: with through-walls sounds, the player's map data carries where each sound is, so a curious player could find a hidden forge in the browser's dev tools. Open: is that fine, or should some sounds be "secret" and sent only when a player is close?

---

## 6. Proposed first test slice (not agreed yet)

1. Sound tab in the DM dock: pick the background and encounter music.
2. DM places the fireplace on a map with volume, range and through-walls.
3. One trap trigger plays the click.
4. Replay with "hear as".

Next: answer section 1, then the plan gets written.
