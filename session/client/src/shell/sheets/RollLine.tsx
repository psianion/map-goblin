// One log line for a roll that came with a kind (the sheet link): the kind's mark at the start,
// then the character, what was rolled, the result and the damage by type. Shown cards (a spell,
// item, trait or portrait sent with "Display to VTT") carry their card under the line.

import { Fragment, useState, type ReactNode } from 'react';
import { Button, cn } from '@dnd/ui';
import { ChevronDown, Pin } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import type { RollCard } from '@dnd/mechanics/rolls';
import { pinCard } from '../../modules/rolls/pinHandout';
import { KIND_MARK, MODE_TAG, PRIVATE_MARK, SHOWN_VERB, damageWord, isTempHp, rollLabel, spellLevel, type SheetRoll } from '../../modules/rolls/rollKinds';
import { Mark } from '../../modules/tokens/SheetMarks';
import type { Entry } from '../logFeed';
import { jumpClass, jumpProps, type Jump } from './jumpLine';

/** The line's time; in a replay a button, so the keyboard can follow the line too. */
export function LineTime({ time, onJump }: { time: string; onJump: Jump }) {
  const words = <time className="w-10 shrink-0 font-mono text-text-3">{time}</time>;
  if (!onJump) return words;
  return (
    <button
      type="button"
      data-jump
      aria-label={`Go to ${time}`}
      className="flex shrink-0 self-start rounded-key outline-none focus-visible:outline-2 focus-visible:outline-focus"
    >
      {words}
    </button>
  );
}

const Num = ({ children }: { children: ReactNode }) => <span className="font-mono font-semibold text-text">{children}</span>;

/** A total, with the ring a natural 20 or a natural 1 earns it and the same words as its tooltip. */
export function Total({ value, nat }: { value: number | string; nat: SheetRoll['nat'] }) {
  if (!nat) return <Num>{value}</Num>;
  const words = nat === 20 ? 'Natural 20' : 'Natural 1';
  return (
    <>
      <span className="sr-only">{value}</span>
      <Mark words={words} className={cn('rounded-pill px-1 ring-1', nat === 20 ? 'ring-ink' : 'ring-danger')}>
        <Num>{value}</Num>
      </Mark>
      <span className="ml-1 text-text-3">{words.toLowerCase()}</span>
    </>
  );
}

/**
 * A3, B2: a roll's formula and dice as the log prints them, the d20 advantage dropped struck
 * through before the one it kept. Shared with the log's plain lines.
 */
export function RolledDice({ formula, breakdown, dropped }: { formula?: string; breakdown?: string; dropped?: number }) {
  if (!formula && !breakdown) return null;
  return (
    <span className="ml-1 font-mono text-text-3" data-testid="log-dice">
      {formula}
      {formula && breakdown && <>&nbsp; </>}
      {dropped !== undefined && (
        <>
          <s aria-label={`dropped ${dropped}`}>{dropped}</s>{' '}
        </>
      )}
      {breakdown}
    </span>
  );
}

/** The words of what was rolled, with the spell's level and concentration after it. */
function Subject({ e, r, casts }: { e: Entry; r: SheetRoll; casts: boolean }) {
  // An answer to a request is named as the request was, with its DC.
  const label = (r.asked && e.title) || (rollLabel(r) ?? e.title);
  const level = r.kind === 'spell' ? spellLevel(r.spell) : undefined;
  const bits = [label, level, r.kind === 'spell' && r.spell?.concentration ? 'concentration' : undefined].filter(Boolean);
  return (
    <>
      {casts && 'casts '}
      {bits.join(' · ')}
    </>
  );
}

/** "16 to hit · 7 piercing · 8 cold": the attack roll, then each damage entry in its own words. */
function Outcome({ e, r }: { e: Entry; r: SheetRoll }) {
  const rolled = r.kind === 'attack' || r.kind === 'spell' || r.kind === 'item' || r.kind === 'trait';
  const parts: ReactNode[] = [];
  if (rolled && r.toHit !== undefined) {
    parts.push(
      <Fragment key="hit">
        <Total value={r.toHit} nat={r.nat} /> to hit
      </Fragment>,
    );
  }
  r.damage.forEach((d, i) =>
    parts.push(
      <Fragment key={`d${i}`}>
        <Num>{d.amount}</Num> {damageWord(d)}
      </Fragment>,
    ),
  );
  if (parts.length > 0) {
    return (
      <>
        {' '}
        {parts.map((p, i) => (
          <Fragment key={i}>
            {i > 0 && ' · '}
            {p}
          </Fragment>
        ))}
      </>
    );
  }
  return e.total !== undefined ? (
    <>
      {' '}
      <Total value={e.total} nat={r.nat} />
    </>
  ) : null;
}

/** The card a shown spell, item, trait or portrait lands as; Pin as handout is the DM's. */
function ShownCard({ e, card, character, canPin }: { e: Entry; card: RollCard; character: string | undefined; canPin: boolean }) {
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);
  const pin = async () => {
    setBusy(true);
    try {
      const result = await pinCard(card, e.description, character);
      if (result === 'pinned') setPinned(true);
      else notify.error(result === 'picture' ? 'That picture could not be copied from D&D Beyond.' : 'That handout could not be made.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1 flex items-start gap-2.5 rounded-control border border-line p-2" data-testid="shown-card" data-what={card.what}>
      {card.image && (
        // Shown from D&D Beyond's own address and never copied here (only a pin copies a portrait).
        <img src={card.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-[72px] shrink-0 rounded-control object-cover" data-testid="shown-card-image" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm font-medium text-text" data-testid="shown-card-name">
          {card.name}
        </span>
        {card.facts.length > 0 && <span className="text-[11px] text-text-2">{card.facts.join(' · ')}</span>}
        {e.description && card.what !== 'portrait' && (
          <details className="group text-[11px] text-text-2">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-text-2">
              Description
              <ChevronDown aria-hidden strokeWidth={1.75} className="size-3 group-open:rotate-180" />
            </summary>
            <p className="mt-1 whitespace-pre-wrap text-text-3">{e.description}</p>
          </details>
        )}
        {canPin && (
          <Button variant="outline" size="xs" className="self-start" disabled={pinned || busy} data-testid="shown-card-pin" onClick={() => void pin()}>
            <Pin aria-hidden strokeWidth={1.75} className="size-3" />
            {pinned ? 'Pinned' : 'Pin as handout'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The line itself. `onApply` is the DM's: it opens the damage panel for this roll. */
export function RollLine({
  e,
  time,
  canApply,
  onApply,
  canPin,
  onJump,
}: {
  e: Entry;
  time: string;
  canApply: boolean;
  onApply: (e: Entry) => void;
  canPin: boolean;
  /** A replay's: go to the line's moment. */
  onJump: Jump;
}) {
  const r = e.sheet as SheetRoll;
  const mark = e.whisper && r.kind !== 'sheet-hp' ? PRIVATE_MARK : KIND_MARK[r.kind];
  const Icon = mark.icon;
  const who = r.character ?? r.player;
  // What was rolled ("d20 15 +4"); the formula only when the roll told nothing of its dice.
  const detail = e.breakdown || e.formula;
  const carries = r.damage.length > 0;
  const casts = r.kind === 'spell' && r.toHit === undefined && !carries && e.total === undefined;
  const dice = (() => {
    switch (r.kind) {
      case 'hit-dice': {
        const regained = r.damage.filter((d) => d.healing && !isTempHp(d)).reduce((sum, d) => sum + d.amount, 0);
        return regained > 0 ? (
          <>
            , regains <Num>{regained}</Num>
          </>
        ) : null;
      }
      case 'death-save':
        return e.total === undefined ? null : (
          <>
            {' '}
            <Total value={e.total} nat={r.nat} /> {r.nat === 20 ? 'back up at 1 HP' : r.nat === 1 ? 'failed twice' : Number(e.total) >= 10 ? 'passed' : 'failed'}
          </>
        );
      default:
        return null;
    }
  })();
  let body: ReactNode;
  switch (r.kind) {
    case 'sheet-hp':
      body = e.text;
      break;
    case 'chat':
      body = (
        <>
          <b className="font-medium text-text">{who}</b> {e.text ?? e.title}
        </>
      );
      break;
    case 'shown':
      body = (
        <>
          <b className="font-medium text-text">{who}</b> {r.card ? SHOWN_VERB[r.card.what] : (e.title ?? 'shows a card')}
        </>
      );
      break;
    default:
      body = (
        <>
          <b className="font-medium text-text">{who}</b> <Subject e={e} r={r} casts={casts} />
          {dice ?? <Outcome e={e} r={r} />}
        </>
      );
  }
  return (
    <li
      className={cn('flex gap-2 text-xs text-text-2', r.kind === 'sheet-hp' && 'rounded-control bg-panel-2', jumpClass(onJump))}
      data-kind={r.kind}
      data-whisper={e.whisper || undefined}
      {...jumpProps(e.at, onJump)}
    >
      <LineTime time={time} onJump={onJump} />
      <Mark words={mark.words} className="size-4">
        <Icon aria-hidden strokeWidth={1.75} className="size-3.5" />
      </Mark>
      <span className="min-w-0 flex-1 break-words">
        {body}
        {r.server ? (
          <RolledDice formula={e.formula} breakdown={e.breakdown} dropped={r.dropped} />
        ) : (
          detail && r.kind !== 'sheet-hp' && <span className="ml-1 font-mono text-text-3">{detail}</span>
        )}
        {r.character && r.character !== r.player && <span className="ml-1 text-text-3">{r.player}</span>}
        {e.whisper && r.kind !== 'sheet-hp' && MODE_TAG[r.mode] && <span className="ml-1 text-text-3">{MODE_TAG[r.mode]}</span>}
        {r.kind === 'shown' && r.card && <ShownCard e={e} card={r.card} character={r.character} canPin={canPin} />}
        {canApply && carries && (
          <span className="mt-1 block">
            <Button variant="outline" size="xs" data-testid="apply-to" onClick={() => onApply(e)}>
              Apply to…
            </Button>
          </span>
        )}
      </span>
    </li>
  );
}
