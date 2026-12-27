// The regression this file exists for: a refused move used to be invisible to the player.
// The server sent `{type:'error'}` and the store recorded it, but the only hooks reading
// `lastError` lived inside TokenPanel and DoorPanel — popovers, which render only while open.
// A player at the table has no panel open (the tokens rail icon is DM-only), so nothing was
// mounted to say the refusal out loud.
//
// So the mount test below deliberately renders *no panel at all* — just the ear and the toast
// host, which is what GameTable gives every seat.

import { beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { DOOR_CLOSED, DOOR_LOCKED, refusal } from '@dnd/mechanics/doors';
import { TABLE_NOT_STARTED_ERROR, TABLE_PAUSED_ERROR } from '@dnd/mechanics/table';
import { LEVEL_SPOT_FULL, MOVE_BLOCKED, NO_LEVEL_SPOT, OUTSIDE_MAP, ROOM_UNEXPLORED } from '@dnd/mechanics/tokens';
import { useToasts } from './toasts';
import { useSessionStore } from './store';
import { refusalToast, useRefusalToasts } from './useRefusalToasts';

const OCCUPY = 'that space cannot be occupied';
const say = (cause: string, subjectId: string | null = null): string =>
  refusal(cause, subjectId, OCCUPY);

const IRON_DOOR = [{ door: { id: 'd-1', name: 'Iron Door' }, live: { open: false } }] as never;

beforeEach(() => {
  cleanup();
  useToasts.setState({ toast: null });
  useSessionStore.setState({ lastError: null });
});

describe('the words a refusal gets', () => {
  it('names the cause the server sent, one sentence each', () => {
    expect(refusalToast(say(OUTSIDE_MAP), [])).toBe('There is no ground there.');
    expect(refusalToast(say(ROOM_UNEXPLORED), [])).toBe('You have not been that way yet.');
    expect(refusalToast(say(MOVE_BLOCKED), [])).toBe('The way there is blocked.');
  });

  it('says why tokens could not be brought to a level, as the server put it', () => {
    expect(refusalToast(refusal(NO_LEVEL_SPOT, 'L2', 'Draw it first.'), [])).toBe('Draw it first.');
    expect(refusalToast(refusal(LEVEL_SPOT_FULL, 'L2', 'No room.'), [])).toBe('No room.');
  });

  it('names the door when a door is what stopped the move', () => {
    expect(refusalToast(say(DOOR_LOCKED, 'd-1'), IRON_DOOR)).toBe('Iron Door is locked.');
    expect(refusalToast(say(DOOR_CLOSED, 'd-1'), IRON_DOOR)).toBe('Iron Door is closed.');
    // A door this seat does not hold still gets an answer, just a nameless one.
    expect(refusalToast(say(DOOR_LOCKED, 'd-9'), [])).toBe('The door is locked.');
  });

  it('says why a mark was refused: paused, not started, or not this seat’s to make', () => {
    expect(refusalToast(TABLE_PAUSED_ERROR.message, [])).toBe('The DM has paused the table.');
    expect(refusalToast(TABLE_NOT_STARTED_ERROR.message, [])).toBe('The DM has not started the table yet.');
    expect(refusalToast('only the DM may place templates', [])).toBe('Only the DM can do that.');
  });

  it('words what a DM can be refused from the dock, with no id or code name in it', () => {
    const said: [string, string][] = [
      ['no sceneId in the payload and no active scene', 'No scene is live. Switch to a scene first.'],
      ['that scene is too large to fog: it is over 512 by 512 cells', 'This scene is too large for fog. The most is 512 by 512 cells.'],
      ['that scene is too large to keep fog for', 'This scene is too large for fog. The most is 512 by 512 cells.'],
      ["trigger 't-9' is inert: light no longer exists", 'That trigger cannot fire, because its light is gone from the map.'],
      ["trigger 't-9' is inert: an encounter spawns at most 20 monsters", 'That trigger cannot fire, because its encounter has more than 20 monsters.'],
      ["trigger 't-9' is inert: a cause nobody worded", 'That trigger cannot fire the way it is set up in the map.'],
      ["no trigger 't-9' in that scene", 'That trigger is no longer on this scene.'],
      ["no light 'l-9' in that scene", 'That light is no longer on this map.'],
      ["no scene 's-9' in this campaign", 'That scene no longer exists.'],
      ['a scene holds at most 40 sounds', 'This scene already has 40 sounds, the most it can hold. Delete one first.'],
      ['no such sound', 'That sound is no longer on this scene.'],
      ['a table plays at most 8 loops', 'The table already plays 8 sounds, the most at once. Stop one first.'],
      ['that loop is already playing', 'That sound is already playing.'],
      ['no such loop', 'That sound has already stopped.'],
      ['Bram is already on the map', 'Bram is already on the map.'],
      ['this scene is full', 'This scene has as many tokens as it can hold. Take one off the map first.'],
      ['the token library is full', 'The token library is full. A token type has to be deleted first.'],
      ["no token def 'd-9'", 'That token type is no longer in the library.'],
      ['there is no live scene to put the character on', 'No scene is live. Switch to a scene first.'],
      ['a token holds at most 20 effects', 'A token holds at most 20 effects. End one first.'],
      ['an encounter holds at most 50 combatants', 'An encounter holds at most 50 combatants.'],
      ['an encounter is already running — end it first', 'An encounter is already running. End it first.'],
      ["room key 'r-9' is inert: room was deleted", 'Cannot spawn: its room is gone from the map.'],
      ["room 'r-9' encounter is inert: malformed monster HP formula", 'Cannot spawn: the hit points of a monster in its encounter are not a valid roll.'],
      ["room 'r-9' has no encounter", 'That room no longer has an encounter.'],
      ["no room key for 'r-9' in that scene", "That room's notes are gone from the map."],
      ["room 'r-9' has no read-aloud to share", 'That room no longer has read-aloud text.'],
      ['a campaign holds at most 200 handouts', 'A campaign holds at most 200 handouts. Delete one first.'],
      ['a campaign holds at most 50 saved rolls', 'A campaign holds at most 50 saved rolls. Delete one first.'],
      ['no such handout', 'That handout no longer exists.'],
      ['no such player at this table', 'That player is no longer at this table. Pick again.'],
    ];
    for (const [message, words] of said) expect(refusalToast(message, [])).toBe(words);
  });

  it('says nothing for a refusal that is not the player’s business', () => {
    expect(refusalToast('no such token in that scene', [])).toBeNull();
    expect(refusalToast('x must be a finite number', [])).toBeNull();
  });
});

function Ear() {
  useRefusalToasts();
  return null;
}

describe('the cue a player actually sees', () => {
  it('toasts a refused move with no panel open at all', () => {
    render(
      <Ear />,
    );
    expect(useToasts.getState().toast).toBeNull();

    act(() => {
      useSessionStore.setState({
        lastError: { code: 'invalid-command', message: say(ROOM_UNEXPLORED), at: Date.now() },
      });
    });

    expect(useToasts.getState().toast?.message).toBe('You have not been that way yet.');
  });

  it('leaves the table alone for a refusal with no words for the player', () => {
    render(
      <Ear />,
    );
    act(() => {
      useSessionStore.setState({
        lastError: { code: 'invalid-command', message: 'payload must be an object', at: Date.now() },
      });
    });
    expect(useToasts.getState().toast).toBeNull();
  });
});
