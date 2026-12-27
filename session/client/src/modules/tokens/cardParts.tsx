// The pill-and-body look the party rail's card and the card beside a token share (the mock's
// `headText`, `hpSec`, `condSec`): the pill's name and short numbers, the hit points section,
// the conditions section, and the frame each body section sits in.

import { useId, type ReactNode } from 'react';
import { Button, Caption, SettingRow, Switch, cn } from '@dnd/ui';
import { EyeOff, Lightbulb, type LucideIcon } from '@dnd/ui/icons';
import type { Token, TokenDef } from '@dnd/mechanics/tokens';
import { clearConcentration } from '../rolls/sheetLink';
import { classLine } from './railData';
import { hpDanger, hpFraction } from './play';
import { ConcentrationRow, ConditionMarks, DeathDots, LinkMark, Mark } from './SheetMarks';
import { deathSavesOf, isDown } from './tokenMarks';
import { ConditionChips, HpControls } from './TokenCard';

type Shown = TokenDef & Partial<Pick<Token, 'hidden'>>;

/** "31/41 +6", "Down", danger at a third or less; nothing when this seat is not sent the pool. */
export function HpShort({ token, testId }: { token: Pick<TokenDef, 'hp'>; testId?: string }) {
  if (!token.hp) return null;
  return (
    <span className={cn('font-mono text-[11.5px] tabular-nums', hpDanger(token) ? 'text-danger' : 'text-text-2')} data-testid={testId}>
      {isDown(token) ? 'Down' : `${token.hp.current}/${token.hp.max}`}
      {token.hp.temp ? <span className="text-text-3">{` +${token.hp.temp}`}</span> : null}
    </span>
  );
}

/** A short number with its label before it: "AC 16". */
export function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="whitespace-nowrap">
      <span className="mr-[3px] text-[10.5px] text-text-3">{label}</span>
      <span className="font-mono text-[11.5px] tabular-nums">{value}</span>
    </span>
  );
}

/** The pill's two lines: name, link mark, class or kind; hit points, AC, Passive and the marks. */
export function HeadText({ token, kindTestId, hpTestId }: { token: Shown; kindTestId?: string; hpTestId?: string }) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <b className="max-w-[62%] shrink-0 truncate text-[13px] font-medium text-text">{token.name}</b>
        {token.sheet && <LinkMark sheet={token.sheet} className="text-text-3" />}
        <span className="min-w-0 truncate text-[11px] text-text-3" data-testid={kindTestId}>
          {classLine(token)}
        </span>
      </div>
      <div className="flex items-center gap-2.5 text-text-2">
        <HpShort token={token} testId={hpTestId} />
        {token.ac !== undefined && <Stat label="AC" value={token.ac} />}
        {token.passive !== undefined && <Stat label="Passive" value={token.passive} />}
        <ConditionMarks token={token} />
        {token.hidden && (
          <Mark words="Hidden from players" className="size-4">
            <EyeOff aria-hidden strokeWidth={1.75} className="size-3.5" />
          </Mark>
        )}
      </div>
    </>
  );
}

/** One body section: an optional caption, then its content, a hairline above every one but the first. */
export function Sec({ title, children, testId }: { title?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="border-t border-line px-3.5 py-2.5 first:border-t-0" data-testid={testId}>
      {title && <Caption className="mb-1.5 block">{title}</Caption>}
      {children}
    </section>
  );
}

/**
 * The hit points section: the number, the bar, temporary, Damage and Heal, then the death saves.
 * `targets` are the tokens Damage and Heal act on: none for a character not on the map.
 */
export function HpSection({ token, targets, testId }: { token: TokenDef; targets: Token[]; testId: string }) {
  const f = hpFraction(token);
  const danger = hpDanger(token);
  const saves = deathSavesOf(token);
  return (
    <Sec title="Hit points">
      {token.hp ? (
        <>
          <div className="flex items-baseline gap-1.5" data-testid={`${testId}-hp`}>
            <span className={cn('font-mono text-2xl leading-none font-medium tracking-tight tabular-nums', danger && 'text-danger')}>{token.hp.current}</span>
            <span className="font-mono text-[13px] leading-none text-text-3">{` / ${token.hp.max}`}</span>
            {token.hp.temp ? (
              <span className="ml-auto font-mono text-xs leading-none text-text-2" data-testid={`${testId}-temp`}>
                +{token.hp.temp} temporary
              </span>
            ) : null}
          </div>
          <div className="mt-2 mb-2.5 h-1 overflow-hidden rounded-pill bg-panel-3">
            <span
              className={cn('block h-full rounded-pill transition-[width] duration-500 ease-out motion-reduce:transition-none', danger ? 'bg-danger' : 'bg-text-2')}
              style={{ width: `${(f ?? 0) * 100}%` }}
            />
          </div>
          <HpControls targets={targets} testId={testId} />
        </>
      ) : (
        <p className="text-xs text-text-3">No hit points set.</p>
      )}
      {saves && (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-text-2">
          Death saves
          <DeathDots token={token} />
        </div>
      )}
    </Sec>
  );
}

/**
 * The conditions section: the chips the token card has always had (read-only marks for a
 * character not on the map), then concentration with End, ended through the character (`defId`).
 */
export function ConditionsSection({
  token,
  targets,
  defId,
  testId,
}: {
  token: TokenDef;
  targets: Token[];
  defId: string | null | undefined;
  testId: string;
}) {
  return (
    <Sec title="Conditions">
      {targets.length > 0 ? (
        <ConditionChips targets={targets} testId={testId} />
      ) : (token.conditions ?? []).length > 0 ? (
        <ConditionMarks token={{ ...token, concentration: undefined }} />
      ) : (
        <p className="text-xs text-text-3">None.</p>
      )}
      {token.concentration && defId && (
        <div className="mt-2">
          <ConcentrationRow testId={`${testId}-concentration`} concentration={token.concentration} endLabel="End" onEnd={() => clearConcentration(defId)} />
        </div>
      )}
    </Sec>
  );
}

/** "Carries a light" (the DM's): the default torch on or off; its radius and colour are the type editor's. */
export function LightSection({ on, onChange, testId }: { on: boolean; onChange: (on: boolean) => void; testId: string }) {
  const id = useId();
  return (
    <Sec>
      <SettingRow
        className="w-full"
        labelId={id}
        label={
          <span className="inline-flex items-center gap-1.5">
            <Lightbulb aria-hidden strokeWidth={1.75} className="size-3.5" />
            Carries a light
          </span>
        }
      >
        <Switch aria-labelledby={id} data-testid={`${testId}-light`} checked={on} onCheckedChange={(next: boolean) => onChange(next)} />
      </SettingRow>
    </Sec>
  );
}

/** One action of a card body: a 28 tall hairline button with its icon. */
export function CardAction({
  icon: Icon,
  danger,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'variant' | 'size'> & { icon: LucideIcon; danger?: boolean }) {
  return (
    <Button variant={danger ? 'destructive' : 'outline'} size="default" {...props}>
      <Icon aria-hidden strokeWidth={1.75} className="size-3.5" />
      {children}
    </Button>
  );
}

