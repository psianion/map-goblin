// The card beside a token on the map (plan 5), in the rail card's pill-and-body look. It opens
// only through the one opener (`opener.ts`), never from a drag. The DM's card for an NPC or a
// monster: hit points, conditions, Hide, Add to the fight, Token settings, Delete. Two or more
// (Shift+click): the group card. A player's own character: Edit my token, unfolded in place.

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Chip, IconKeyButton, Input, SecondaryButton, SwitchRow, cn } from '@dnd/ui';
import { notify } from '@dnd/ui/toast';
import { Eye, EyeOff, ImagePlus, Pencil, SlidersHorizontal, Swords, Trash2, Users, X } from '@dnd/ui/icons';
import { HP_MAX, type InitiativeState } from '@dnd/mechanics/initiative';
import { SIZE_CELLS, type Token, type TokensState } from '@dnd/mechanics/tokens';
import { worldToScreen } from '../../renderer/camera';
import { Tip } from '../../replay/Tip';
import { useModuleState, useSessionStore } from '../../session/store';
import { addToCombat, notInCombat } from '../initiative/combat';
import { lastMapPoint, useTokenInteraction } from './drag';
import { CATALOGUE, conditionLabel, conditionsOn, parseWhole, sceneTokens, sendTokens, wholeProblem } from './play';
import { countOf } from '../../shell/dock/count';
import { seatColour } from '../../shell/seatColour';
import { BADGE_ICON } from './badgeIcons';
import { CardAction, ConditionsSection, HeadText, HpSection, LightSection, Sec, SpeedSection } from './cardParts';
import { classLine } from './railData';
import { DEFAULT_LIGHT } from './sight';
import type { BadgeKey } from './tokenMarks';
import { TokenArtEditor } from './TokenArtEditor';
import { TokenPortrait } from './TokenPortrait';
import { DISPOSITION_COLOR } from './TokenRenderer';
import { openTokensTab } from './tokensTabState';
import { useEnter } from './useEnter';

/** Keeps the card beside a world point as the camera moves; written straight to the node. */
function useBeside(x: number, y: number, r: number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let raf = 0;
    const step = () => {
      const el = ref.current;
      const anchor = worldToScreen(x + r, y);
      const map = document.querySelector<HTMLElement>('[data-testid="game-canvas"]')?.getBoundingClientRect();
      if (el && anchor && map) {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const left = Math.min(Math.max(8, anchor.x + 16), map.width - w - 8);
        const top = Math.min(Math.max(56, anchor.y - h / 2), map.height - h - 8);
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.style.visibility = 'visible';
      }
      raf = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(raf);
  }, [x, y, r]);
  return ref;
}

/**
 * Damage and heal for one token or many: an amount, the two buttons, and Half on save. `zone`: in a
 * dock zone, where the rows are as wide as it and the zone spaces them.
 */
export function HpControls({ targets, testId, zone }: { targets: Token[]; testId: string; zone?: boolean }) {
  const [amount, setAmount] = useState('');
  const [half, setHalf] = useState(false);
  const n = parseWhole(amount, 1, HP_MAX);
  const withPool = targets.filter((t) => t.hp);
  const none = targets.length > 0 && withPool.length === 0;
  const why = none ? (targets.length === 1 ? `${targets[0].name} has no hit points set.` : 'None of them has hit points set.') : wholeProblem(amount, 1, HP_MAX);
  const apply = (action: 'damage' | 'heal') => {
    if (n === undefined || withPool.length === 0) return;
    sendTokens(action, { targets: withPool.map((t) => t.id), amount: n, ...(action === 'damage' && half ? { half: true } : {}) });
    setAmount('');
    // Half is for the save just made: the next hit is a whole one.
    if (action === 'damage') setHalf(false);
    const skipped = targets.length - withPool.length;
    if (skipped > 0) notify.info(`Skipped ${countOf(skipped, 'token')} with no hit points.`);
  };
  return (
    <div className={zone ? 'contents' : 'flex flex-col gap-1'}>
      <div className="flex items-center gap-1.5">
        <Input
          className={cn('font-mono', zone ? 'w-[3.25rem] min-w-0' : 'w-16')}
          inputMode="numeric"
          placeholder="0"
          aria-label="Amount"
          data-testid={`${testId}-amount`}
          value={amount}
          aria-invalid={!none && !!why}
          onChange={(e) => setAmount(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') apply('damage');
          }}
        />
        <SecondaryButton data-testid={`${testId}-damage`} disabled={n === undefined || withPool.length === 0} onClick={() => apply('damage')}>
          Damage
        </SecondaryButton>
        <SecondaryButton data-testid={`${testId}-heal`} disabled={n === undefined || withPool.length === 0} onClick={() => apply('heal')}>
          Heal
        </SecondaryButton>
      </div>
      {why && (
        <p className={cn(zone ? 'text-[0.6875rem] leading-[0.875rem]' : 'text-xs', none ? 'text-text-3' : 'text-danger')} data-testid={`${testId}-hp-why`}>
          {why}
        </p>
      )}
      <SwitchRow label="Half on save" className={zone ? 'min-h-6 w-full' : undefined} checked={half} onCheckedChange={setHalf} />
    </div>
  );
}

/** One condition as a chip: on is on for every target, a click sets it on all or off all. */
export function ConditionChip({ condition: c, targets, testId, className }: { condition: string; targets: Token[]; testId: string; className?: string }) {
  const on = targets.length > 0 && targets.every((t) => t.conditions?.includes(c));
  // One token's exhaustion carries the level its sheet gave.
  const level = targets.length === 1 ? targets[0].sheet?.exhaustion : undefined;
  const Icon = BADGE_ICON[c as BadgeKey];
  return (
    <Chip
      className={className}
      pressed={on}
      data-testid={`${testId}-condition-${c}`}
      onPressedChange={() => sendTokens('set-condition', { targets: targets.map((t) => t.id), name: c, on: !on })}
    >
      <Icon aria-hidden strokeWidth={1.75} className="size-3" />
      {conditionLabel(c)}
      {c === 'exhaustion' && level ? ` ${level}` : ''}
    </Chip>
  );
}

/** The targets' conditions as chips; Add shows the whole catalogue. */
export function ConditionChips({ targets, testId }: { targets: Token[]; testId: string }) {
  const [adding, setAdding] = useState(false);
  const anyOn = conditionsOn(targets);
  const shown = adding ? CATALOGUE : anyOn;
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid={`${testId}-conditions`}>
      {shown.map((c) => (
        <ConditionChip key={c} condition={c} targets={targets} testId={testId} />
      ))}
      <Chip pressed={adding} data-testid={`${testId}-condition-add`} onPressedChange={() => setAdding((v) => !v)}>
        {adding ? 'Done' : anyOn.length ? 'Add' : 'Add condition'}
      </Chip>
    </div>
  );
}

/** The card's frame beside its token: the pill, then the body, positioned by `useBeside`. */
function CardFrame({
  token,
  width,
  testId,
  children,
}: {
  token: Token;
  width: string;
  testId: string;
  children: ReactNode;
}) {
  const ref = useBeside(token.x, token.y, (SIZE_CELLS[token.size] ?? 1) / 2);
  const enter = useRef<HTMLDivElement>(null);
  useEnter(enter, token.id);
  return (
    <div
      ref={ref}
      className={cn('absolute z-30 max-w-[calc(100vw-1rem)] transition-[width] duration-200 ease-out motion-reduce:transition-none', width)}
      style={{ visibility: 'hidden' }}
      data-testid={testId}
      data-chrome
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div ref={enter} className="flex flex-col gap-1.5">
        {children}
      </div>
    </div>
  );
}

/** The pill at the top of a card: portrait, the head text, a close button. */
function Pill({ portrait, children, onClose }: { portrait: ReactNode; children: ReactNode; onClose?: () => void }) {
  return (
    <div className="flex h-14 items-center gap-2.5 rounded-pill border border-line bg-panel pr-1.5 pl-2 shadow">
      {portrait}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</div>
      {onClose && (
        <Tip words="Close (Esc)">
          <IconKeyButton size={26} icon={X} label="Close" data-testid="token-card-close" onClick={onClose} />
        </Tip>
      )}
    </div>
  );
}

const Body = ({ children }: { children: ReactNode }) => (
  <div className="overflow-hidden rounded-float border border-line bg-panel shadow-[var(--shadow-lg)]">{children}</div>
);

const shut = () => useTokenInteraction.getState().setCardOpen(false);

/**
 * The DM's card for an NPC or a monster (plan 5.2): play actions only; settings are the Tokens tab's.
 * A token with no type in the library has no type editor to take its picture from: the card's body
 * turns into the picture editor for it.
 */
export function TokenCard({ token }: { token: Token }) {
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const initiative = useModuleState<InitiativeState>('initiative');
  const select = useTokenInteraction((s) => s.select);
  const inFight = notInCombat([token], initiative).length === 0;
  const typed = !!useModuleState<TokensState>('tokens')?.library?.[token.defId ?? ''];
  const [picturing, setPicturing] = useState(false);
  const plainRing = `#${DISPOSITION_COLOR[token.disposition].toString(16).padStart(6, '0')}`;

  if (picturing) {
    return (
      <CardFrame token={token} width="w-[360px]" testId="token-card">
        <Pill portrait={<TokenPortrait name={token.name} assetId={token.imageAssetId} ring={token.ring} className="size-10" />} onClose={shut}>
          <HeadText token={token} kindTestId="token-card-kind" />
        </Pill>
        <Body>
          <Sec>
            <div className="[&_[data-testid=token-art-editor]]:max-w-none">
              <TokenArtEditor
                name={token.name}
                imageAssetId={token.imageAssetId}
                ring={token.ring}
                defaultRing={plainRing}
                onCancel={() => setPicturing(false)}
                onSave={({ imageAssetId, ring }) => {
                  // A ring nobody touched stays absent, so it follows the disposition.
                  const kept = token.ring === undefined && ring === plainRing;
                  sendTokens('update', { id: token.id, imageAssetId, ...(kept ? {} : { ring }) });
                  setPicturing(false);
                }}
              />
            </div>
          </Sec>
        </Body>
      </CardFrame>
    );
  }

  return (
    <CardFrame token={token} width="w-[308px]" testId="token-card">
      <Pill portrait={<TokenPortrait name={token.name} assetId={token.imageAssetId} ring={token.ring} className="size-10" />} onClose={shut}>
        <HeadText token={token} kindTestId="token-card-kind" />
      </Pill>
      <Body>
        <HpSection token={token} targets={[token]} testId="token-card" />
        <ConditionsSection token={token} targets={[token]} defId={token.defId} testId="token-card" />
        <SpeedSection token={token} testId="token-card" />
        <LightSection on={!!token.light} onChange={(on) => sendTokens('update', { id: token.id, light: on ? DEFAULT_LIGHT : null })} testId="token-card" />
        <Sec>
          <div className="grid grid-cols-2 gap-1.5">
            <CardAction icon={token.hidden ? Eye : EyeOff} data-testid="token-card-hide" onClick={() => sendTokens('hide', { id: token.id, hidden: !token.hidden })}>
              {token.hidden ? 'Show to players' : 'Hide from players'}
            </CardAction>
            <CardAction icon={Swords} disabled={inFight} data-testid="token-card-add-combat" onClick={() => addToCombat([token], initiative, sceneId)}>
              {inFight ? 'In the fight' : 'Add to the fight'}
            </CardAction>
            <CardAction icon={SlidersHorizontal} data-testid="token-card-settings" onClick={() => openTokensTab('map', { tokenId: token.id })}>
              Token settings
            </CardAction>
            {!typed && (
              <CardAction icon={ImagePlus} data-testid="token-card-picture" onClick={() => setPicturing(true)}>
                Change picture
              </CardAction>
            )}
            <CardAction
              icon={Trash2}
              danger
              data-testid="token-card-delete"
              onClick={() => {
                sendTokens('delete', { id: token.id });
                select(null);
              }}
            >
              Delete
            </CardAction>
          </div>
        </Sec>
      </Body>
    </CardFrame>
  );
}

export function GroupCard({ tokens }: { tokens: Token[] }) {
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const initiative = useModuleState<InitiativeState>('initiative');
  const last = tokens[tokens.length - 1];
  const anyHidden = tokens.some((t) => t.hidden);
  const joining = notInCombat(tokens, initiative);
  const ids = tokens.map((t) => t.id);

  return (
    <CardFrame token={last} width="w-[308px]" testId="group-card">
      <Pill portrait={<TokenPortrait name={tokens[0].name} assetId={tokens[0].imageAssetId} ring={tokens[0].ring} className="size-10" />} onClose={shut}>
        <b className="truncate text-[13px] font-medium text-text">{tokens.length} selected</b>
        <span className="truncate text-[11.5px] text-text-2">{tokens.map((t) => t.name).join(', ')}</span>
      </Pill>
      <Body>
        <Sec title="Hit points, each">
          <HpControls targets={tokens} testId="group-card" />
        </Sec>
        <Sec title="Conditions">
          <ConditionChips targets={tokens} testId="group-card" />
        </Sec>
        <Sec>
          <div className="grid grid-cols-2 gap-1.5">
            <CardAction icon={anyHidden ? Eye : EyeOff} data-testid="group-card-hide" onClick={() => ids.forEach((id) => sendTokens('hide', { id, hidden: !anyHidden }))}>
              {anyHidden ? 'Show all' : 'Hide all'}
            </CardAction>
            <CardAction
              icon={Users}
              data-testid="group-card-gather"
              onClick={() => {
                const at = lastMapPoint() ?? last;
                sendTokens('gather', { targets: ids, x: at.x, y: at.y });
              }}
            >
              Gather
            </CardAction>
            <CardAction icon={Swords} disabled={joining.length === 0} data-testid="group-card-add-combat" onClick={() => addToCombat(tokens, initiative, sceneId)}>
              {joining.length === 0 ? 'In the fight' : 'Add to the fight'}
            </CardAction>
          </div>
        </Sec>
      </Body>
    </CardFrame>
  );
}

/** A player's own character on the map (plan 5.4): slim, and "Edit my token" unfolds the art editor in place. */
function OwnTokenCard({ token, identityId }: { token: Token; identityId: string }) {
  const [editing, setEditing] = useState(false);
  return (
    <CardFrame token={token} width={editing ? 'w-[360px]' : 'w-[236px]'} testId="token-card">
      <Pill portrait={<TokenPortrait name={token.name} assetId={token.imageAssetId} ring={token.ring} className="size-10" />} onClose={shut}>
        <b className="truncate text-[13px] font-medium text-text">{token.name}</b>
        <span className="truncate text-[11.5px] text-text-2">{classLine(token)}</span>
      </Pill>
      <Body>
        <Sec>
          {!editing && (
            <SecondaryButton icon={Pencil} data-testid="token-card-edit-mine" onClick={() => setEditing(true)}>
              Edit my token
            </SecondaryButton>
          )}
          <div
            className={cn(
              'grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none',
              editing ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
            )}
          >
            {/* The card is 330 wide inside: the editor may use all of it, so its eleven ring swatches sit in one row. */}
            <div className="min-h-0 overflow-hidden [&_[data-testid=token-art-editor]]:max-w-none" inert={!editing}>
              {editing && (
                <TokenArtEditor
                  name={token.name}
                  imageAssetId={token.imageAssetId}
                  ring={token.ring}
                  defaultRing={seatColour(identityId)}
                  onCancel={() => setEditing(false)}
                  onSave={(art) => {
                    sendTokens('pc-update', art);
                    setEditing(false);
                  }}
                />
              )}
            </div>
          </div>
        </Sec>
      </Body>
    </CardFrame>
  );
}

/** Whichever card the opener opened: none, one token's, or the group's. Never during a drag. */
export function TokenCards() {
  const state = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const role = useSessionStore((s) => s.you?.role);
  const identityId = useSessionStore((s) => s.you?.identityId);
  const selectedIds = useTokenInteraction((s) => s.selectedIds);
  const cardOpen = useTokenInteraction((s) => s.cardOpen);
  const draggingId = useTokenInteraction((s) => s.draggingId);
  const picked = useMemo(() => {
    const byId = new Map(sceneTokens(state, sceneId).map((t) => [t.id, t]));
    return selectedIds.flatMap((id) => {
      const t = byId.get(id);
      return t ? [t] : [];
    });
  }, [state, sceneId, selectedIds]);

  if (!cardOpen || draggingId !== null || picked.length === 0) return null;
  if (role !== 'dm') {
    if (picked.length !== 1) return null;
    const [one] = picked;
    if (identityId && one.ownerId === identityId && one.kind === 'pc') return <OwnTokenCard key={one.id} token={one} identityId={identityId} />;
    return null;
  }
  if (picked.length > 1) return <GroupCard tokens={picked} />;
  return <TokenCard key={picked[0].id} token={picked[0]} />;
}
