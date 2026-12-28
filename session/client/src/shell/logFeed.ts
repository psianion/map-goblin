// The table log's merged feed: rolls, presence, door/fog lines, trigger narration and
// initiative sentences, one timestamp-sorted timeline. Owned here so `GameLog` (the old
// popover body) and `LogDrawer` (M1's bottom drawer) render the same data through the same
// hook — no drift between the two while both exist.

import { useCallback, useMemo } from 'react';
import { create } from 'zustand';
import type { DoorsState } from '@dnd/mechanics/doors';
import type { FogState } from '@dnd/mechanics/fog';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import type { RollEvent } from '@dnd/mechanics/rolls';
import type { TriggersState } from '@dnd/mechanics/triggers';
import { isHeldLine, sceneTriggersOf } from '@dnd/mechanics/triggers';
import { readSheetRoll, rollLabel, type SheetRoll } from '../modules/rolls/rollKinds';
import { useReplaySince } from '../replay/replaying';
import { captureFromRoll } from '../session/initiativeView';
import { useModuleState, useSessionStore } from '../session/store';
import { tableLogLines } from '../session/tableLog';
import type { Repeat } from './foldRepeats';

export interface Entry {
  key: string;
  at: number;
  /** Bold lead-in: who rolled, or who came and went. */
  who: string;
  title?: string;
  formula?: string;
  breakdown?: string;
  description?: string;
  total?: string;
  /** A3: the server's mark of a natural 20 or 1. */
  nat?: 20 | 1;
  /** B2: the d20 advantage or disadvantage did not keep. */
  dropped?: number;
  text?: string;
  /** What a roll with a kind carries; absent on every row saved before kinds, which read as they always did. */
  sheet?: SheetRoll;
  whisper: boolean;
  presence: boolean;
  /** What kind of line this is — the drawer's filter chips key off it. */
  kind: 'roll' | 'presence' | 'table' | 'trigger' | 'combat';
  /** A line the players get only when the DM sends it: where to send it (`share-line`), and whether it is sent. */
  held?: { module: 'doors' | 'fog' | 'triggers'; sceneId: string; sent: boolean };
  /** On a roll: whose it is and what was rolled, for folding repeats. */
  repeat?: Repeat;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** The row's kind fields, as one optional key, so a row without a kind keeps the shape it always had. */
const sheetOf = (row: unknown): { sheet: SheetRoll } | Record<string, never> => {
  const sheet = readSheetRoll(row);
  return sheet ? { sheet } : {};
};

/** Rows with a kind that are notes or cards, not rolls. */
const NOTES: ReadonlySet<unknown> = new Set(['sheet-hp', 'shown', 'chat']);

/**
 * What a roll's repeats are told by; nothing on a line that is not a roll. An answer to a request
 * and a blind roll never fold.
 */
function repeatOf(e: RollEvent): { repeat: Repeat } | Record<string, never> {
  if (NOTES.has(e?.kind)) return {};
  const rolled = typeof e?.total === 'number' || typeof e?.toHit === 'number' || (Array.isArray(e?.damage) && e.damage.length > 0);
  if (!rolled && e?.blind !== true) return {};
  const name = (e.kind && rollLabel({ kind: e.kind, subject: str(e.subject) })) ?? str(e.title) ?? str(e.formula);
  const folds = rolled && name !== undefined && !e.requestId;
  return {
    repeat: {
      // The bot posts every Discord member's roll from its own seat, so the name counts too.
      by: `${e.identityId}/${e.playerName}`,
      what: folds ? JSON.stringify([e.characterName, e.kind, name, e.mode ?? e.visibility]) : null,
      at: e.at,
    },
  };
}

const withCharacter = (player: string, character: string | undefined): string =>
  character && character !== player ? `${player} (${character})` : player;

/** The merged, sorted feed every log surface renders. */
export function useLogEntries(): Entry[] {
  // `log?` deliberately loosens `RollsState`: the slice is absent before the join snapshot
  // and is untrusted wire data after it. Nothing below does arithmetic on a roll — the
  // server already capped every string (§2.2) and this hook only shapes them for print.
  const rolls = useModuleState<{ log?: RollEvent[] }>('rolls');
  const presence = useSessionStore((s) => s.presence);
  // The doors and fog lines (§2.4.3). They ride their modules' state, so this seat only
  // ever holds the ones it is allowed to read — there is nothing to filter here.
  const doors = useModuleState<DoorsState>('doors');
  const fog = useModuleState<FogState>('fog');
  // Already redacted for this viewer server-side (players: `toPlayers` lines plus their own
  // outcomes; the DM: everything) — nothing to filter again here, unlike doors/fog above.
  const triggers = useModuleState<TriggersState>('triggers');
  // Composed server-side, printed verbatim — the table and the bot's thread word the fight
  // identically because neither of them writes the sentence.
  const initiative = useModuleState<InitiativeState>('initiative');
  const mapData = useSessionStore((s) => s.mapData);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  // A replay keeps only what happened in the recording, not the campaign's whole past.
  const since = useReplaySince();

  return useMemo<Entry[]>(() => {
    const rollEntries: Entry[] = (Array.isArray(rolls?.log) ? rolls.log : []).map((e, i) => ({
      key: str(e?.id) ?? `roll-${i}`,
      at: typeof e?.at === 'number' ? e.at : 0,
      // D7: attribution is the server-stamped sender, never client-supplied. The DDB
      // character name is flavour riding along, so a forged one can't impersonate a seat.
      who: withCharacter(str(e?.playerName) ?? 'Someone', str(e?.characterName)),
      title: str(e?.title),
      formula: str(e?.formula),
      breakdown: str(e?.breakdown),
      description: str(e?.description),
      total: Number.isFinite(e?.total) ? String(e.total) : undefined,
      ...(e?.nat === 20 || e?.nat === 1 ? { nat: e.nat } : {}),
      ...(typeof e?.dropped === 'number' ? { dropped: e.dropped } : {}),
      text: str(e?.text),
      ...sheetOf(e),
      ...repeatOf(e),
      whisper: e?.visibility === 'private',
      presence: false,
      kind: 'roll',
    }));
    const presenceEntries: Entry[] = presence.map((p) => ({
      key: p.id,
      at: p.at,
      who: p.name,
      text: p.kind === 'joined' ? 'joined the table' : 'left the table',
      whisper: false,
      presence: true,
      kind: 'presence',
    }));
    // Same quiet register as a join line: what the table did, not what it rolled.
    const tableEntries: Entry[] = tableLogLines(doors, fog, mapData, sceneId).map(({ module, sent, ...line }) => ({
      ...line,
      whisper: false,
      presence: true,
      kind: 'table',
      held: { module, sceneId: sceneId!, sent },
    }));
    // Room narration and trap/check outcomes read the same quiet register as a door or fog
    // line — what the table did, not a roll anyone made.
    // A sound cue rides the log so every seat hears it, but has no words: it is not a line.
    const triggerEntries: Entry[] = (
      sceneId && triggers ? sceneTriggersOf(triggers, sceneId).log : []
    ).filter((e) => e.text !== '').map((e) => ({
      key: e.id,
      at: e.at,
      who: '',
      text: e.text,
      whisper: false,
      presence: true,
      kind: 'trigger',
      ...(isHeldLine(e) ? { held: { module: 'triggers', sceneId: sceneId!, sent: e.sharedAt !== undefined } } : {}),
    }));
    const initiativeEntries: Entry[] = (Array.isArray(initiative?.log) ? initiative.log : []).map(
      (e) => ({
        key: e.id,
        at: e.at,
        who: '',
        text: e.text,
        whisper: false,
        presence: true,
        kind: 'combat',
      }),
    );
    const entries = [
      ...rollEntries,
      ...presenceEntries,
      ...tableEntries,
      ...triggerEntries,
      ...initiativeEntries,
    ].sort((a, b) => a.at - b.at);
    return since === null ? entries : entries.filter((e) => e.at >= since);
  }, [rolls, presence, doors, fog, triggers, initiative, mapData, sceneId, since]);
}

/**
 * The shared submit path for a typed line: `GameLog`'s composer and the drawer's each keep
 * their own draft string (they are separate inputs), but posting — and the auto-capture into
 * a running initiative — is one rule, made here once (D7: no dice engine, a manual entry is a
 * string someone typed, posted as-is).
 *
 * `visibility` defaults to `'public'` — every existing caller posts to the table. The rolls
 * module accepts `'private'` from any role (M4 — a player's own whisper reaches them and the
 * DM, same as a whispered Beyond20 roll); `RollBar` is the first caller to pass it.
 */
export function usePostRoll(): (text: string, visibility?: 'public' | 'private') => void {
  const initiative = useModuleState<InitiativeState>('initiative');
  const identityId = useSessionStore((s) => s.you?.identityId);
  return useCallback(
    (text: string, visibility: 'public' | 'private' = 'public') => {
      const trimmed = text.trim();
      if (!trimmed) return;
      useSessionStore
        .getState()
        .sendCommand('rolls', 'post', { source: 'manual', text: trimmed, visibility });
      // Auto-track: "initiative 17" typed here is also this seat's initiative, so it lands in
      // the tracker without anyone typing the number twice. Same rule the Beyond20 bridge uses.
      const set = captureFromRoll(initiative, identityId, { text: trimmed });
      if (set) useSessionStore.getState().sendCommand('initiative', 'set', set);
    },
    [initiative, identityId],
  );
}

// ── Unread count ────────────────────────────────────────────────────────────
// ponytail: a one-field zustand store, not sessionStorage — the count only has to survive
// this tab's lifetime, same as `presence` above.
const useLogSeen = create<{ lastSeenAt: number; markSeen: () => void }>()((set) => ({
  lastSeenAt: 0,
  markSeen: () => set({ lastSeenAt: Date.now() }),
}));

/** Call while the drawer is open (and on every new entry) so the badge clears. */
export function markLogSeen(): void {
  useLogSeen.getState().markSeen();
}

/** Entries newer than the last time the drawer was open — the rail's badge count. */
export function useUnreadCount(): number {
  const entries = useLogEntries();
  const lastSeenAt = useLogSeen((s) => s.lastSeenAt);
  return entries.filter((e) => e.at > lastSeenAt).length;
}
