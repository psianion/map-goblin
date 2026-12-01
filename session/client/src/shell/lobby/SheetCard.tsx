// The D&D Beyond link in the lobby (Beyond20 sheet link, mock section L): whether Beyond20 is
// here, the sheet it just heard as a card with "Play as ...", the offer to link a character the
// DM already gave, and the linked state. The table only reads the sheet; nothing here asks it
// for anything, so with Beyond20 absent the panel says how to bring it and gets out of the way.

import { useState } from 'react';
import { Button, PrimaryButton, SecondaryButton, cn } from '@dnd/ui';
import { Copy, Link, Puzzle, Unlink } from '@dnd/ui/icons';
import { dndBeyondAddress, type TokenDef } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { initials } from '../../modules/tokens/TokenRenderer';
import { LinkMark } from '../../modules/tokens/SheetMarks';
import { classLevel } from '../../modules/tokens/tokenMarks';
import { linkSheet, unlinkSheet, type LinkableSheet } from '../../modules/rolls/sheetLink';
import type { SheetCharacter } from '../../modules/rolls/sheetCharacter';

/** The picture the sheet carries, straight from D&D Beyond (never one of another host), else its initials. */
function SheetPortrait({ name, avatar, className }: { name: string; avatar?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const src = avatar && dndBeyondAddress(avatar, 300) ? avatar : undefined;
  return (
    <span
      aria-hidden
      className={cn('flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-pill border border-line bg-panel-3 text-sm font-medium text-text-2', className)}
    >
      {src && !failed ? <img src={src} alt="" referrerPolicy="no-referrer" className="size-full object-cover" onError={() => setFailed(true)} /> : initials(name)}
    </span>
  );
}

/** "Halfling Rogue 3". */
const summaryOf = (sheet: Pick<SheetCharacter['sheet'], 'race' | 'classes' | 'level'>): string => [sheet.race, classLevel(sheet)].filter(Boolean).join(' ');

/** The one quiet chip in the panel's header: Beyond20 is here, or it is not. */
export function BeyondStatus() {
  const connected = useDetectedSheet((s) => s.connected);
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-text-3" data-testid="lobby-beyond20" data-connected={connected || undefined}>
      <span aria-hidden className={cn('size-2 rounded-pill border border-line-strong', connected && 'border-text-2 bg-text-2')} />
      {connected ? 'Beyond20 connected' : 'Beyond20 not found'}
    </span>
  );
}

/** The line a player adds to Beyond20's "List of custom domains": this table's address, then `/*`. */
function CopyLine({ line }: { line: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-1 flex items-center gap-2">
      <code className="min-w-0 truncate rounded-control border border-line bg-panel px-2 py-1 font-mono text-xs text-text" data-testid="lobby-beyond20-line">
        {line}
      </code>
      <Button
        variant="outline"
        size="sm"
        data-testid="lobby-beyond20-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(line).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            },
            () => setCopied(false),
          );
        }}
      >
        <Copy aria-hidden strokeWidth={1.75} className="size-3.5" />
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** Beyond20 is not here: the two things a player does, and the way on without it (said only to a seat with no character yet). */
export function SetupSteps({ pickNote = true }: { pickNote?: boolean }) {
  return (
    <div className="flex flex-col gap-3" data-testid="lobby-beyond20-setup">
      <div className="flex flex-col gap-3 rounded-float border border-line bg-panel-2 p-3.5">
        <div className="flex items-start gap-2.5">
          <Puzzle aria-hidden strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-text-2" />
          <div className="flex flex-col gap-0.5">
            <span className="text-[13px] font-medium text-text">Bring your D&amp;D Beyond sheet</span>
            <span className="text-xs text-text-2">Your hit points, conditions and rolls reach the table on their own.</span>
          </div>
        </div>
        <ol className="flex flex-col gap-2 pl-1 text-[13px] text-text">
          <li className="flex flex-col">
            Install Beyond20
            <span className="text-xs text-text-3">The free extension for Chrome or Firefox.</span>
          </li>
          <li className="flex flex-col">
            Allow it on this site
            <span className="text-xs text-text-3">
              Open Beyond20 Options from its toolbar icon. Add this line to the list of custom domains, press Apply and allow the permission your browser asks for. Then reload this page.
            </span>
            <CopyLine line={`${window.location.origin}/*`} />
          </li>
        </ol>
      </div>
      {pickNote && <p className="text-xs text-text-3">No extension? Pick a character below and roll here.</p>}
    </div>
  );
}

/**
 * Beyond20's line for a seat that already holds a character: not found (its steps one press
 * away), connected with no sheet heard yet, or, when asked for, linked to the sheet that is open.
 * The link and switch offers are `LinkOffer` and `SwitchOffer`.
 */
export function BeyondLine({ mine, showLinked }: { mine: TokenDef; showLinked: boolean }) {
  const connected = useDetectedSheet((s) => s.connected);
  const character = useDetectedSheet((s) => s.character);
  const [open, setOpen] = useState(false);
  if (!connected) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <BeyondStatus />
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px] text-text-2" aria-expanded={open} data-testid="lobby-beyond20-steps" onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide steps' : 'Set up'}
          </Button>
        </div>
        {open && <SetupSteps pickNote={false} />}
      </div>
    );
  }
  if (!character) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <BeyondStatus />
        <span className="text-[11px] text-text-3" data-testid="lobby-beyond20-open">
          Open or refresh your sheet
        </span>
      </div>
    );
  }
  if (showLinked && mine.sheet && character.sheet.id === mine.sheet.id) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-text-3" data-testid="lobby-beyond20-linked">
        <LinkMark sheet={mine.sheet} />
        Linked to {mine.sheet.name}&apos;s D&amp;D Beyond sheet
      </span>
    );
  }
  return null;
}

/** Beyond20 is here but no sheet has loaded yet; takes the place of the sheet card so the panel does not jump. */
export function WaitingForSheet() {
  return (
    <div className="flex items-center gap-3 rounded-float border border-dashed border-line-strong p-3.5" data-testid="lobby-sheet-waiting">
      <span aria-hidden className="size-14 shrink-0 rounded-pill border border-dashed border-line-strong" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-text">Open or refresh your D&amp;D Beyond sheet</span>
        <span className="text-xs text-text-3">Beyond20 is connected. Your character shows here once the sheet loads.</span>
      </div>
    </div>
  );
}

/** The sheet that just loaded, as a card: "Play as ..." makes the character from it and links it. */
export function SheetCard({ character, canMake }: { character: LinkableSheet; canMake: boolean }) {
  const { sheet, hp, ac, speed } = character;
  return (
    <div className="flex flex-col gap-3 rounded-float border border-line bg-panel-2 p-3.5" data-testid="lobby-sheet-card">
      <div className="flex items-center gap-3">
        <SheetPortrait name={sheet.name} avatar={sheet.avatar} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="inline-flex items-center gap-1 text-[11px] text-text-3">
            <Link aria-hidden strokeWidth={1.75} className="size-3" />
            From D&amp;D Beyond
          </span>
          <span className="truncate text-base font-medium text-text" data-testid="lobby-sheet-name">
            {sheet.name}
          </span>
          {summaryOf(sheet) && <span className="truncate text-xs text-text-2">{summaryOf(sheet)}</span>}
        </div>
      </div>
      <div className="flex gap-1.5">
        {[
          ['HP', hp ? `${hp.current} / ${hp.max}` : '—'],
          ['AC', ac !== undefined ? String(ac) : '—'],
          ['Speed', speed !== undefined ? `${speed} ft` : '—'],
        ].map(([label, value]) => (
          <div key={label} className="flex flex-1 flex-col items-center rounded-control border border-line py-1.5">
            <span className="font-mono text-sm text-text tabular-nums">{value}</span>
            <span className="text-xs text-text-3">{label}</span>
          </div>
        ))}
      </div>
      {canMake ? (
        <PrimaryButton className="w-full" data-testid="lobby-play-as" onClick={() => linkSheet(character)}>
          Play as {sheet.name}
        </PrimaryButton>
      ) : (
        <p className="text-xs text-text-2" data-testid="lobby-sheet-closed">
          The DM has turned off making your own character. Pick one they made, then link your sheet to it.
        </p>
      )}
      <p className="text-xs text-text-3">The table reads your sheet and never changes it.</p>
    </div>
  );
}

/** A character the seat already holds, and the sheet that just loaded: offered, never linked on its own. */
export function LinkOffer({ mine, character }: { mine: TokenDef; character: SheetCharacter }) {
  const { sheet } = character;
  return (
    <div className="flex flex-col gap-3 rounded-float border border-line bg-panel-2 p-3.5" data-testid="lobby-link-offer">
      <span className="inline-flex items-center gap-1 text-[11px] text-text-3">
        <Link aria-hidden strokeWidth={1.75} className="size-3" />
        Your D&amp;D Beyond sheet is open
      </span>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <div className="flex min-w-0 flex-col items-center gap-1 text-center text-xs text-text-3">
          <SheetPortrait name={mine.name} className="size-10 text-xs" />
          <b className="max-w-full truncate text-[13px] font-medium text-text">{mine.name}</b>
          Your token
        </div>
        <Link aria-hidden strokeWidth={1.75} className="size-4 text-text-3" />
        <div className="flex min-w-0 flex-col items-center gap-1 text-center text-xs text-text-3">
          <SheetPortrait name={sheet.name} avatar={sheet.avatar} className="size-10 text-xs" />
          <b className="max-w-full truncate text-[13px] font-medium text-text">{sheet.name}</b>
          {summaryOf(sheet) || 'Your sheet'}
        </div>
      </div>
      <p className="text-xs text-text-2">Hit points, armour class, speed and conditions will follow the sheet.</p>
      <PrimaryButton className="w-full" data-testid="lobby-link-sheet" onClick={() => linkSheet(character)}>
        Link this sheet to {mine.name}
      </PrimaryButton>
    </div>
  );
}

/** The character follows a sheet; a different sheet is open now, which is offered, never taken. */
export function SwitchOffer({ character }: { character: SheetCharacter }) {
  return (
    <div className="flex items-center gap-2 rounded-control border border-line px-2.5 py-2" data-testid="lobby-switch-offer">
      <span className="min-w-0 flex-1 truncate text-xs text-text-2">{character.sheet.name} is open on D&amp;D Beyond.</span>
      <SecondaryButton data-testid="lobby-switch-sheet" onClick={() => linkSheet(character, true)}>
        Switch to this sheet
      </SecondaryButton>
    </div>
  );
}

/** What the left of the panel says about a linked character: its class, the link, and the way out of it. */
export function LinkedLine({ mine }: { mine: TokenDef }) {
  if (!mine.sheet) return null;
  return (
    <>
      {summaryOf(mine.sheet) && <span className="text-xs text-text-2">{summaryOf(mine.sheet)}</span>}
      <span className="mt-1 inline-flex items-center gap-1 text-xs text-text-3" data-testid="lobby-linked">
        <Link aria-hidden strokeWidth={1.75} className="size-3" />
        Linked to D&amp;D Beyond
      </span>
      <SecondaryButton className="-ml-2 self-start border-transparent" data-testid="lobby-unlink" icon={Unlink} onClick={unlinkSheet}>
        Unlink
      </SecondaryButton>
    </>
  );
}
