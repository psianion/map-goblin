// Moments for the replay's tests.
import type { Beat, BeatKind } from '@dnd/mechanics/record/beats';

const FACTS: Partial<Record<BeatKind, object>> = {
  door: { rooms: [] },
  reveal: { rooms: [] },
  roll: { seq: 0, who: 'Orla', total: 9, damage: [] },
  'roll-call': { subject: 'Perception', results: [] },
  'read-aloud': { title: '1A', body: 'A gate.', kicker: 'place' },
  handout: { title: 'The letter' },
  turn: { round: 1, name: 'Orla' },
};

/** A moment on one row, or on a stretch of them; `more` says the rest. */
export function beatAt(kind: BeatKind, seq: number | [number, number], weight: 1 | 2 | 3, more: Partial<Record<keyof Beat, unknown>> = {}): Beat {
  const rows: [number, number] = typeof seq === 'number' ? [seq, seq] : seq;
  return { id: String(rows[0]), kind, seq: rows, at: [0, 0], sceneId: 's1', tokens: [], weight, text: `${kind} ${rows[0]}`, ...more, facts: { ...FACTS[kind], ...(more.facts as object) } } as Beat;
}
