import { useState } from 'react';
import type { Handout } from '@dnd/mechanics/story';
import { useReplaying } from '../../replay/replaying';

export const hasWords = (h: Handout): boolean => !!(h.text || h.from);

/** Under a picture the words are as wide as it is, without ever making it wider. */
export const WORDS_UNDER = 'w-0 min-w-full shrink-0';

/** Which side of a handout is up. A replay sits on a DM seat but offers only what players saw. */
export function useSides(handout: Handout, startTurned = false) {
  const replaying = useReplaying();
  const [turned, setTurned] = useState(startTurned);
  const back = handout.back && !(replaying && handout.back.gmOnly) ? handout.back : undefined;
  const onBack = turned && back !== undefined;
  return {
    assetId: onBack ? back.assetId : handout.assetId,
    onBack,
    gmOnly: handout.gmOnly === true || (onBack && back.gmOnly === true),
    turn: back ? () => setTurned(!turned) : undefined,
  };
}
