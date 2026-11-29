// "Pin as handout" on a card the sheet showed: an ordinary handout in the Story tab, made from
// the card's words (and its picture, copied once, when the card is a portrait), shown to
// everyone. It uses the story module's own commands; the DM can show it again from there.

import type { RollCard } from '@dnd/mechanics/rolls';
import { useSessionStore } from '../../session/store';
import { copySheetPortrait } from './sheetLink';

const CAPTION_MAX = 80;
const FROM_MAX = 60;
const TEXT_MAX = 2000;

const sendStory = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('story', action, payload);

/** The handout's words: the card's facts as sentences, then the description under them. */
export function handoutText(card: Pick<RollCard, 'facts'>, description: string | undefined): string {
  const facts = card.facts.length > 0 ? `${card.facts.join('. ')}.` : '';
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

/**
 * Makes the handout and shows it to everyone. A portrait copies its picture first; when the
 * copy fails nothing is made and the answer is `false`, so the DM can be told and decide.
 */
export async function pinCard(card: RollCard, description: string | undefined, character: string | undefined): Promise<boolean> {
  const handout = handoutOf(card, description, character);
  let assetId: string | null = null;
  if (card.what === 'portrait' && card.image) {
    assetId = await copySheetPortrait(card.image);
    if (!assetId) return false;
  }
  // A portrait without a picture still needs words, or the story module refuses it.
  const text = handout.text ?? (assetId ? undefined : card.name);
  const id = `hs${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  sendStory('handout-upsert', { id, ...handout, ...(text ? { text } : {}), ...(assetId ? { assetId } : {}) });
  sendStory('show', { handoutId: id, audience: 'all', mode: 'card' });
  return true;
}
