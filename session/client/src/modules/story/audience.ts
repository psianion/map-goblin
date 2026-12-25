import { useEffect } from 'react';
import { create } from 'zustand';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { Audience, Dismissal, StoryState } from '@dnd/mechanics/story';
import { readRemembered, remember } from '../../session/remembered';
import { useSessionStore } from '../../session/store';

interface AudienceChoice {
  mode: 'all' | 'chosen';
  chosen: string[];
}

const EVERYONE: AudienceChoice = { mode: 'all', chosen: [] };

/** Who the DM's next Show goes to: everyone, or the players picked. Kept on this browser, by table. */
export const useStoryAudience = create<AudienceChoice & { table: string | null }>()(() => ({ ...EVERYONE, table: null }));

export const audienceKey = (campaignId: string): string => `gg-story-audience:${campaignId}`;

function readAudience(campaignId: string): AudienceChoice | null {
  try {
    const kept = JSON.parse(readRemembered(audienceKey(campaignId)) ?? 'null') as Partial<AudienceChoice> | null;
    if (!kept || (kept.mode !== 'all' && kept.mode !== 'chosen')) return null;
    return { mode: kept.mode, chosen: Array.isArray(kept.chosen) ? kept.chosen.filter((id) => typeof id === 'string') : [] };
  } catch {
    return null;
  }
}

/** The picker's own change, remembered for this table. */
export function setAudience(next: Partial<AudienceChoice>): void {
  useStoryAudience.setState(next);
  const { mode, chosen } = useStoryAudience.getState();
  const campaignId = useSessionStore.getState().session?.campaignId;
  if (campaignId) remember(audienceKey(campaignId), JSON.stringify({ mode, chosen }));
}

/** Brings this table's choice back, and lets go of chosen players who are no longer at it. */
export function useKeptAudience(players: readonly PlayerInfo[]): void {
  const campaignId = useSessionStore((s) => s.session?.campaignId ?? null);
  useEffect(() => {
    const { table } = useStoryAudience.getState();
    if (!campaignId || table === campaignId) return;
    // The first table keeps what is picked when nothing was kept; another table starts from everyone.
    const kept = readAudience(campaignId) ?? (table === null ? {} : EVERYONE);
    useStoryAudience.setState({ ...kept, table: campaignId });
  }, [campaignId]);
  const here = players.map((p) => p.identityId).join(' ');
  useEffect(() => {
    if (!campaignId) return;
    const ids = new Set(here.split(' '));
    const { chosen } = useStoryAudience.getState();
    if (chosen.some((id) => !ids.has(id))) useStoryAudience.setState({ chosen: chosen.filter((id) => ids.has(id)) });
  }, [campaignId, here]);
}

/** The players the next Show reaches, or null while Chosen has nobody ticked: then it reaches nobody. */
export function currentAudience(): Audience | null {
  const { mode, chosen } = useStoryAudience.getState();
  if (mode === 'all') return 'all';
  return chosen.length > 0 ? [...chosen] : null;
}

export const useNobodyChosen = (): boolean => useStoryAudience((s) => s.mode === 'chosen' && s.chosen.length === 0);

/** The dock row's context text while the Story tab is open: "Showing 1 handout". */
export function storyContext(): string | null {
  const story = useSessionStore.getState().session?.modules.story as StoryState | undefined;
  return story?.shown ? 'Showing 1 handout' : null;
}

/** What the title card and the read-aloud say for themselves: the picker does not govern them. */
export const EVERYONE_SEES = 'Everyone sees this';

/**
 * The DM's "showing" line: of the player seats a showing went to, how many still have it up,
 * the rest having hidden it for themselves. `players` is the roster without superseded seats.
 */
export function stillUp(
  showing: { audience?: Audience; dismissed?: Dismissal[] },
  players: readonly PlayerInfo[],
): { up: number; of: number } {
  const audience = showing.audience ?? 'all';
  const seats = players.filter((p) => p.role === 'player' && (audience === 'all' || audience.includes(p.identityId)));
  const gone = new Set((showing.dismissed ?? []).map((d) => d.id));
  return { up: seats.filter((p) => !gone.has(p.identityId)).length, of: seats.length };
}

export const stillUpText = ({ up, of }: { up: number; of: number }): string =>
  of === 0 ? 'No players at the table' : `Still up for ${up} of ${of}`;
