import { useMemo } from 'react';
import { momentsOf, type Moment } from './chapters';
import { usePlayer } from './player';

/** The evening's moments, as told to the eyes the replay is watched through. */
export function useMoments(): Moment[] {
  const timeline = usePlayer((s) => s.timeline);
  return useMemo(() => (timeline ? momentsOf(timeline) : []), [timeline]);
}
