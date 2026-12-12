// What a seat sends about its D&D Beyond sheet: link it, unlink it, keep it in step, end the
// concentration it shows. One place for the commands, so the lobby, the in-play nudge, the
// bridge and the marks all say the same thing. The sheet is only ever read: nothing here
// writes to it.

import { ownPcOf, type TokensState } from '@dnd/mechanics/tokens';
import { endpoints } from '../../endpoints';
import { useSessionStore } from '../../session/store';
import type { SheetCharacter } from './sheetCharacter';

const send = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('tokens', action, payload);

/** `pc-sync-sheet`: the linked sheet spoke (or a roll from it changed what the table tracks). */
export const syncSheet = (payload: Record<string, unknown>): void => send('pc-sync-sheet', payload);

/** The player ends the concentration their character shows. */
export const endConcentration = (sheetId: string): void => syncSheet({ sheetId, concentration: null });

/** The DM ends a character's concentration, wherever it shows. */
export const clearConcentration = (defId: string): void => send('clear-concentration', { defId });

export const unlinkSheet = (): void => send('pc-unlink-sheet', {});

/** The character this seat holds, read off the store. */
function myDef() {
  const { session, you } = useSessionStore.getState();
  const tokens = session?.modules?.tokens as TokensState | undefined;
  return tokens?.library && you?.identityId ? ownPcOf(tokens, you.identityId) : undefined;
}

/** What a link needs: the sheet, and whatever the sheet said about the character when it is known. */
export type LinkableSheet = Pick<SheetCharacter, 'sheet'> & Partial<SheetCharacter>;

/** What a sheet is linked with: the sheet (its portrait address included, on every link) and
 *  what it says about the character now. The name is left to the character, so a character
 *  the DM named keeps that name. */
function linkPayload(character: LinkableSheet, replace: boolean): Record<string, unknown> {
  const { sheet, hp, ac, speed, conditions, stats } = character;
  return {
    sheet: stats ? { ...sheet, stats } : sheet,
    ...(hp ? { hp } : {}),
    ...(ac !== undefined ? { ac } : {}),
    ...(speed !== undefined ? { speed } : {}),
    ...(conditions ? { conditions } : {}),
    ...(replace ? { replace: true } : {}),
  };
}

/**
 * `pc-link-sheet`: "Play as" (a character is made from the sheet) or "Link this sheet to"
 * (the character the DM gave follows it). Once it lands, a character with no art of its own
 * takes the sheet's portrait.
 */
export function linkSheet(character: LinkableSheet, replace = false): void {
  const { you } = useSessionStore.getState();
  const to = myDef()?.name;
  send('pc-link-sheet', linkPayload(character, replace));
  // One DM-only line, in the same note the sheet's hit points use: who linked which sheet to whom.
  const who = you?.name || 'A player';
  const text = `${who} linked ${character.sheet.name}'s sheet${to && to !== character.sheet.name ? ` to ${to}` : ''}`;
  useSessionStore.getState().sendCommand('rolls', 'post', {
    source: 'dndbeyond',
    characterName: (to || character.sheet.name).slice(0, 60),
    kind: 'sheet-hp',
    text: text.slice(0, 200),
    mode: 'gmonly',
  });
  copyPortraitWhenLinked(character.sheet.id);
}

/** Asks the server to copy a D&D Beyond portrait into the campaign's art; the new asset's id, or null. */
export async function copySheetPortrait(url: string): Promise<string | null> {
  const { token, session } = useSessionStore.getState();
  if (!token || !session) return null;
  try {
    const res = await fetch(`${endpoints.httpBase}/api/campaigns/${encodeURIComponent(session.campaignId)}/assets/from-sheet`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: unknown };
    return res.ok && typeof body.id === 'string' ? body.id : null;
  } catch {
    return null;
  }
}

/** How long after a link the character may take to appear before the picture is given up on. */
const LINK_WAIT_MS = 15_000;

/**
 * Once the character follows this sheet, and only if it has no picture of its own, copy the
 * sheet's portrait once and set it as the token's picture. A player's own art always wins, and
 * a copy that fails leaves the initials as they were: nothing is retried.
 */
let stopWaiting = (): void => {};

function copyPortraitWhenLinked(sheetId: string): void {
  // One wait at a time: a second link replaces the first, so a portrait is never copied twice.
  stopWaiting();
  let done = false;
  let stop = () => {};
  const timer = setTimeout(() => stop(), LINK_WAIT_MS);
  const check = (): void => {
    const def = myDef();
    if (done || def?.sheet?.id !== sheetId) return;
    stop();
    const avatar = def.sheet.avatar;
    if (def.imageAssetId || !avatar) return;
    void copySheetPortrait(avatar).then((id) => {
      // The copy took a while: art the player set meanwhile still wins.
      const now = myDef();
      if (id && now && !now.imageAssetId) send('pc-update', { imageAssetId: id });
    });
  };
  const unsubscribe = useSessionStore.subscribe(check);
  stopWaiting = () => stop();
  stop = () => {
    done = true;
    clearTimeout(timer);
    unsubscribe();
  };
  check();
}
