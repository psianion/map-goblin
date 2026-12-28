// The table's ear for a refused command, mounted once from GameTable.
//
// It used to live inside the panels — `useTokenFeedback` in TokenPanel, `useDoorFeedback` in
// DoorPanel — and a popover only renders while it is open. A player at the table normally has
// no panel open at all (the tokens rail icon is DM-only, `railRoles`), so nothing was
// subscribed to `lastError` when their move came back refused: the server sent the frame, the
// store recorded it, and no component was mounted to say it out loud. The move answered with a
// 600ms rubber-band and nothing else, which reads as a dropped frame rather than as a "no".
//
// So it is hoisted here for the same reason `useTriggerToasts` and the turn ring are: this has
// to run whether or not any panel is open. One ear for both lanes, because both read the same
// `lastError` and a move stopped *by a door* is the doors lane's sentence arriving through the
// tokens command.

import { useEffect } from 'react';
import { TABLE_NOT_STARTED } from '@dnd/mechanics/table';
import { LEVEL_SPOT_FULL, NO_LEVEL_SPOT, NO_PC_SPOT } from '@dnd/mechanics/tokens';
import { doorRefusal } from '../modules/doors/doors';
import { liveSceneDoors } from '../modules/doors/DoorRenderer';
import { tokenRefusal } from '../modules/tokens/drag';
import { spawnRefusal, triggerRefusal } from '../modules/triggers/refusals';
import { showToast } from './toasts';
import { useSessionStore } from './store';

/**
 * A refused mark or command the table owes words for beyond tokens and doors: the table not
 * started yet, a character the DM could find no ground for, tokens a level has no room for, and a mark the seat may not make
 * (the server's `ws/marks.ts` says "only the DM may ..."). A paused table is already said by
 * `tokenRefusal`.
 */
function tableRefusal(message: string): string | null {
  if (message.startsWith(`${TABLE_NOT_STARTED}:`)) return 'The DM has not started the table yet.';
  // The DM's "Put on the map" or a level's Bring with nowhere to stand: the server's sentence says why.
  if ([NO_PC_SPOT, NO_LEVEL_SPOT, LEVEL_SPOT_FULL].some((cause) => message.startsWith(`${cause} `))) return message.slice(message.indexOf(':') + 1).trim();
  if (message.startsWith('only the DM may ')) return 'Only the DM can do that.';
  return null;
}

/**
 * What a DM can be refused from the dock's own controls, by the server's sentence. One row per
 * refusal; a function takes what the sentence carried. A refusal with no row stays unsaid.
 */
const DOCK_SENTENCES: readonly (readonly [RegExp, string | ((m: RegExpExecArray) => string)])[] = [
  // Any tab's control while no scene is live: the fog switch, a crossing, the lights, a sound.
  [/^no sceneId in the payload and no active scene$/, 'No scene is live. Switch to a scene first.'],
  // Fog.
  [/^that scene is too large to (?:fog|keep fog for)\b/, 'This scene is too large for fog. The most is 512 by 512 cells.'],
  // Map.
  [/^trigger '.*' is inert: (.+)$/, (m) => triggerRefusal(m[1]!)],
  [/^no trigger '.*' in that scene$/, 'That trigger is no longer on this scene.'],
  [/^no light '.*' in that scene$/, 'That light is no longer on this map.'],
  // Scenes.
  [/^no scene '.*' in this campaign$/, 'That scene no longer exists.'],
  // Sound.
  [/^a scene holds at most (\d+) sounds$/, (m) => `This scene already has ${m[1]} sounds, the most it can hold. Delete one first.`],
  [/^no such sound$/, 'That sound is no longer on this scene.'],
  [/^a table plays at most (\d+) loops$/, (m) => `The table already plays ${m[1]} sounds, the most at once. Stop one first.`],
  [/^that loop is already playing$/, 'That sound is already playing.'],
  [/^no such loop$/, 'That sound has already stopped.'],
  // Tokens. A tile dropped where its character stands already, a full scene, a full library.
  [/^(.+) is already on the map$/, (m) => `${m[1]} is already on the map.`],
  [/^this scene is full$/, 'This scene has as many tokens as it can hold. Take one off the map first.'],
  [/^the token library is full$/, 'The token library is full. A token type has to be deleted first.'],
  [/^no token def '.*'$/, 'That token type is no longer in the library.'],
  [/^there is no live scene to put the character on$/, 'No scene is live. Switch to a scene first.'],
  [/^a token holds at most (\d+) effects$/, (m) => `A token holds at most ${m[1]} effects. End one first.`],
  // Encounter, and Spawn on a prepped card.
  [/^an encounter holds at most (\d+) combatants$/, (m) => `An encounter holds at most ${m[1]} combatants.`],
  [/^an encounter is already running\b/, 'An encounter is already running. End it first.'],
  [/^room (?:key )?'.*' (?:encounter )?is inert: (.+)$/, (m) => spawnRefusal(m[1]!)],
  [/^room '.*' has no encounter$/, 'That room no longer has an encounter.'],
  [/^no room key for '.*' in that scene$/, "That room's notes are gone from the map."],
  // Story.
  [/^room '.*' has no read-aloud to share$/, 'That room no longer has read-aloud text.'],
  [/^a campaign holds at most (\d+) (handouts|tables|saved rolls)$/, (m) => `A campaign holds at most ${m[1]} ${m[2]}. Delete one first.`],
  [/^no such handout$/, 'That handout no longer exists.'],
  // Story's Show, Ask players for a check, and handing a token over.
  [/^no such player at this table$/, 'That player is no longer at this table. Pick again.'],
];

function dockRefusal(message: string): string | null {
  for (const [said, words] of DOCK_SENTENCES) {
    const m = said.exec(message);
    if (m) return typeof words === 'string' ? words : words(m);
  }
  return null;
}

/**
 * The words for one refusal, or null when it is not something to interrupt a player for
 * (a malformed payload, an id the client never showed them). Pure, so the table's copy is
 * testable without mounting the shell.
 */
export function refusalToast(message: string, doors = liveSceneDoors()): string | null {
  return tokenRefusal(message, doors) ?? doorRefusal(message, doors) ?? tableRefusal(message) ?? dockRefusal(message);
}

export function useRefusalToasts(): void {
  const lastError = useSessionStore((s) => s.lastError);
  useEffect(() => {
    if (!lastError) return;
    // Doors are read for the *name* only, and off the store rather than as a subscription: a
    // door list arriving a beat later must not re-toast a refusal already given.
    const message = refusalToast(lastError.message);
    if (message) showToast({ message });
  }, [lastError]);
}
