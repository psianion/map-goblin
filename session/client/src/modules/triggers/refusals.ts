// Why the table would not run something a map's prep describes, in the DM's words. The server
// (`triggers/prepResolver.ts`) names each cause in its own terms; these are the same causes as a
// DM meets them in the editor.

const CAUSES: Record<string, string> = {
  'room was deleted': 'its room is gone from the map',
  'zone was deleted': 'its area is gone from the map',
  'zone is not a point — room-revealed needs one': 'it needs a single point inside a room, not an area',
  'zone is not inside a room': 'its marker is not inside a room',
  'zone has no area to enter or measure a radius from': 'it needs an area, not a single point',
  'light no longer exists': 'its light is gone from the map',
  'malformed damage formula': 'its damage is not a valid roll',
  'encounter has no monsters': 'its encounter has no monsters',
  'a monster count must be a whole number of at least 1': 'a monster count in its encounter is not a whole number',
  'malformed monster HP formula': 'the hit points of a monster in its encounter are not a valid roll',
};

/** The server's cause as the end of a sentence ("..., because its room is gone from the map"), or null for one not worded. */
export function causeWords(cause: string): string | null {
  const most = /^an encounter spawns at most (\d+) monsters$/.exec(cause);
  if (most) return `its encounter has more than ${most[1]} monsters`;
  return CAUSES[cause] ?? null;
}

/** "Cannot spawn: its room is gone from the map." */
export function spawnRefusal(cause: string): string {
  const words = causeWords(cause);
  return words ? `Cannot spawn: ${words}.` : 'Cannot spawn the way it is set up in the map.';
}

/** "That trigger cannot fire, because its light is gone from the map." */
export function triggerRefusal(cause: string): string {
  const words = causeWords(cause);
  return words ? `That trigger cannot fire, because ${words}.` : 'That trigger cannot fire the way it is set up in the map.';
}
