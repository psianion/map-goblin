// "Pin as handout" on a card the sheet showed: an ordinary handout in the Story tab, made from
// the card's words (and its picture, copied once, when the card is a portrait), shown to
// everyone. It uses the story module's own commands; the DM can show it again from there.

import type { RollCard } from '@dnd/mechanics/rolls';
import type { StoryState } from '@dnd/mechanics/story';
import { useSessionStore } from '../../session/store';
import { cleanFacts } from './rollKinds';
import { copySheetPortrait } from './sheetLink';

const CAPTION_MAX = 80;
const FROM_MAX = 60;
const TEXT_MAX = 2000;

const sendStory = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('story', action, payload);

/** The handout's words: the card's facts as sentences, then the description under them. */
export function handoutText(card: Pick<RollCard, 'facts'>, description: string | undefined): string {
  const said = cleanFacts(card.facts);
  const facts = said.length > 0 ? `${said.join('. ')}.` : '';
  return [facts, description?.trim()].filter(Boolean).join('\n\n').slice(0, TEXT_MAX);
}

/** What a handout from a card holds, before its picture is copied. */
export function handoutOf(card: RollCard, description: string | undefined, character: string | undefined) {
  const text = card.what === 'portrait' ? '' : handoutText(card, description);
  return {
    caption: card.name.slice(0, CAPTION_MAX),
    ...(text ? { text } : {}),
    from: (character ? `From ${character}'s sheet` : 'From a D&D Beyond sheet').slice(0, FROM_MAX),
  };
}

/** How long the table has to show the handout, or refuse it, before the pin is called failed. */
const CONFIRM_MS = 10_000;

/** Resolves once the table holds the handout and shows it, or false when a command is refused
 *  (the store records the refusal) or the table says nothing in time. Listening starts before
 *  the commands are sent, so a quick answer is never missed. */
function shownOnTable(id: string): Promise<boolean> {
  const seenError = useSessionStore.getState().lastError;
  return new Promise<boolean>((resolve) => {
    let finish = (_ok: boolean): void => {};
    const timer = setTimeout(() => finish(false), CONFIRM_MS);
    const unsubscribe = useSessionStore.subscribe((state) => {
      if (state.lastError !== seenError) return finish(false);
      const story = state.session?.modules?.story as StoryState | undefined;
      if (story?.shown?.handoutId === id && story.handouts.some((h) => h.id === id)) finish(true);
    });
    finish = (ok) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(ok);
    };
  });
}

/** `pinned`; `picture` when a portrait could not be copied (nothing was made, so the DM can
 *  decide); `refused` when the table did not make the handout. */
export type PinResult = 'pinned' | 'picture' | 'refused';

/**
 * Makes the handout and shows it to everyone, and answers only once the table says it did. A
 * portrait copies its picture first.
 */
export async function pinCard(card: RollCard, description: string | undefined, character: string | undefined): Promise<PinResult> {
  const handout = handoutOf(card, description, character);
  let assetId: string | null = null;
  if (card.what === 'portrait' && card.image) {
    assetId = await copySheetPortrait(card.image);
    if (!assetId) return 'picture';
  }
  // A portrait without a picture still needs words, or the story module refuses it.
  const text = handout.text ?? (assetId ? undefined : card.name);
  const id = `hs${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const answer = shownOnTable(id);
  sendStory('handout-upsert', { id, ...handout, ...(text ? { text } : {}), ...(assetId ? { assetId } : {}) });
  sendStory('show', { handoutId: id, audience: 'all', mode: 'card' });
  return (await answer) ? 'pinned' : 'refused';
}
