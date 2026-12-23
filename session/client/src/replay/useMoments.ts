import { useMemo } from 'react';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { momentsOf, type Moment } from './chapters';
import { usePlayer } from './player';

/** The evening's moments, for the eyes the replay is watched through. */
export function useMoments(): Moment[] {
  const timeline = usePlayer((s) => s.timeline);
  const beats = usePlayer((s) => s.beats);
  const asPlayers = useAsPlayers((s) => s.on);
  return useMemo(() => (timeline ? momentsOf(timeline, beats, asPlayers) : []), [timeline, beats, asPlayers]);
}
